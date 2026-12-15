import { unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import ms from 'ms'
import { captureMessages, captureText, type SlackCaptureMessage } from '#commands/all/slack/lib/captureMessages.ts'
import { SLACK_ENRICH } from '#commands/all/slack/lib/enrich.ts'
import { resolveRecipient } from '#commands/all/slack/lib/mod.ts'
import parseMessageLink from '#commands/all/slack/lib/parseMessageLink.ts'
import { followAnchors, pollSlackFollow, type SlackFollowPoll } from '#commands/all/slack/lib/pollFollow.ts'
import { summarizeSlackMessage } from '#commands/all/slack/lib/summarize.ts'
import {
  clearSavedVoiceTranscripts,
  prepareSlackVoiceTranscripts,
} from '#commands/all/slack/lib/transcribeVoiceMemo.ts'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { Arg, Command, CommandResult, Flag, whenNBTime } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, CommandService, InferParams } from '#commands/mod.ts'
import { DIR_BASE, DIR_STATE_FOLLOW_SLACK_ACTIVE, DIR_STATE_FOLLOW_SLACK_ARCHIVE } from '#config'
import { DayDirFileWriter } from '#lib/nbfs/mod.ts'
import { autoRelMessage } from '#lib/notebook/enrich/autoRel.ts'
import { autoTagMessage } from '#lib/notebook/enrich/autoTag.ts'
import { atomicWrite } from '#lib/outbox/files.ts'
import { openEditor } from '#lib/shell/openEditor.ts'
import slugify from '#lib/string/slugify.ts'
import { outputFile, readTextFile, writeTextFile } from '#shared/fs/mod.ts'
import Follow from '#shared/models/Follow/mod.ts'
import SlackFollowRegistry from '#shared/models/Follow/SlackFollowRegistry.ts'
import MessageDocument from '#shared/models/Message/mod.ts'
import { computePreviousRef, fetchNowSync, notebookTimeAt, resolveTimeRef, toTimeRef } from '#shared/nbfs/mod.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'

const params = {
  link: Arg.string('Slack message link (workspace URL, app URL, or slack:// deeplink)'),
  interval: Flag.string('Check interval (e.g. 10m, 4h, 1d)', { short: 'i', default: () => '10m' }),
  expires: Flag.string(
    `Auto-expire deadline: duration from now (e.g. 7d, 2w) or datetime (YYYY-MM-DD [HH:mm]). Without it, the follow expires after ${Follow.DEFAULT_MAX_INACTIVE} of inactivity`,
    { short: 'e' },
  ),
  when: whenNBTime(),
  force: Flag.bool(
    'Capture the whole thread as a new copy even when it is already captured, or inactive past the expiry window',
    {
      default: false,
    },
  ),
  check: Flag.bool(
    'Report whether the link is already in the follow registry (active or archive) and stop — no Slack fetch, no capture',
    {
      default: false,
    },
  ),
  noEditor: Flag.bool('Skip opening editors for created files', { hidden: true, default: false }),
  landing: Flag.bool('The automatic landing: no day log line, and the follow remembers it was landed', {
    hidden: true,
    default: false,
  }),
  noFollow: Flag.bool(
    'Capture without following: the ledger record is born closed, and a closed record stays closed. For a conversation the Slack landing keeps, whose replies land in its day file',
    { hidden: true, default: false },
  ),
}

type Params = InferParams<typeof params>
type Result = {
  /** Follow YAML path — active for live threads, a born-closed archive record for quiet ones, the matching record on --check or when an earlier capture was brought up to date */
  file?: string
  followed: boolean
  /** --check only: whether the link is already in the follow registry (active or archive) */
  inRegistry?: boolean
  /** Notebook-relative paths (time/...) of the slack files written */
  slackFiles: string[]
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'slack:follow:message': {
      params: Params
      result: Result
    }
  }
}

export default class SlackFollowMessageTask extends Command {
  static override description: CommandDescription = {
    name: 'slack:follow:message',
    description: 'Create a new follow from a Slack message link.',
    descriptionLong: [
      'Resolves channel name, message details, and thread info from a Slack link',
      'via slack:cli:export, then writes a Follow YAML file to the follow directory.',
      '',
      'A link into an already-captured thread — identified by channel + root ts',
      'across the active and archive follow ledgers — fetches only what is new',
      'since that capture: each new reply is saved on its own day, linked back',
      'to the earlier file. An archived thread that has come back to life is',
      'followed again (--expires sets a new deadline); one still quiet past the',
      'expiry window stays archived. With nothing new, the link is declined as',
      'already captured. --force captures the whole thread again as a new copy.',
      '',
      '--check reports whether the link is already in those ledgers and stops —',
      'no Slack fetch, no capture. Identity comes from the link alone, so a',
      'reply link without a thread_ts param only matches by exact link string.',
    ],
    usage: [
      'sky slack:follow:message "https://workspace.slack.com/archives/C01234ABC/p1234567890123456"',
      'sky slack:follow:message "https://..." --interval 4h',
      'sky slack:follow:message "https://..." --expires 7d',
      'sky slack:follow:message "https://..." --expires "2026-07-20 09:00"',
      'sky slack:follow:message "https://..." --check',
    ],
    params,
  }

  async run({ args, context, tasks, rawArgs }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output } = context
    const baseDir = context.config?.DIR_BASE ?? DIR_BASE
    const timeDir = context.config?.DIR_TIME
    const activeDir = context.config?.DIR_STATE_FOLLOW_SLACK_ACTIVE ?? DIR_STATE_FOLLOW_SLACK_ACTIVE
    const archiveDir = context.config?.DIR_STATE_FOLLOW_SLACK_ARCHIVE ?? DIR_STATE_FOLLOW_SLACK_ARCHIVE
    const ledgerDirs = { active: activeDir, archive: archiveDir }
    const runOptions = context.config?.DIR_STATE
      ? {
          dir: path.join(context.config.DIR_STATE, 'transcript', 'runs'),
          now: () => fetchNowSync({ timeDir }).plainDateTime.toString(),
        }
      : undefined
    const { link, interval } = args

    // --check: answer "is this link already in the follow ledgers?" from the
    // registry alone — no Slack fetch, no capture, no follow.
    if (args.check) {
      const parsed = parseMessageLink(link)
      const match = await findCapturedThread(link, parsed, ledgerDirs)
      if (match) {
        output.log(`In registry (${match.ledger}): ${match.summary} (${match.fileName})`)
        return CommandResult.success({ file: match.path, followed: false, inRegistry: true, slackFiles: [] })
      }
      output.log('Not in registry.')
      if (!parsed) output.log('  (link form not parseable locally — only exact link strings were compared)')
      return CommandResult.success({ followed: false, inRegistry: false, slackFiles: [] })
    }

    // Validate --expires up front, before any Slack work
    let expires: PlainDateTime | undefined
    if (args.expires) {
      expires = parseExpires(args.expires, fetchNowSync({ timeDir }).plainDateTime)
      if (!expires) {
        return CommandResult.fail(
          `Invalid --expires: "${args.expires}" (use a duration like 7d, or a datetime like 2026-07-20 09:00)`,
        )
      }
    }

    const refresh = { tasks, output, signal: context.signal, expires, noFollow: args.noFollow, activeDir }

    // 0. A thread captured before is brought up to date, never copied again.
    //    Identity is channel + root ts — never link strings, one thread wears
    //    many URL spellings — and a root p-link names the thread key directly.
    //    A bare reply p-link only names its own ts, so it can pass here; the
    //    post-export check below catches it once Slack reveals the true root.
    if (!args.force) {
      const dupe = await findCapturedThread(link, parseMessageLink(link), ledgerDirs)
      if (dupe) return refreshCapturedThread(dupe, refresh)
    }

    // 1. Resolve Slack message details (this is the initial follow/check)
    const exportResult = await tasks.run('slack:cli:export', { link })
    if (!exportResult.ok || !exportResult.data) {
      return CommandResult.fail(`Failed to export Slack message: ${exportResult.message}`)
    }

    const data = exportResult.data

    // A link into an already-captured thread must not create a second copy —
    // the earlier capture holds the whole thread. The pre-export check misses
    // only when the link alone can't name the thread root (a bare reply
    // p-link, an unparseable form); the export just resolved the real
    // identity, so check the ledgers once more. Thread roots carry
    // thread_ts === ts, and bare messages fall back to their own ts, which
    // findByThreadRoot matches out of a stored ref.link.
    if (!args.force) {
      const rootTs = data.threadTs ?? data.messageTs
      const owner = await findCapturedThread(link, { channelId: data.channelId, rootTs }, ledgerDirs)
      if (owner) return refreshCapturedThread(owner, refresh)
    }

    // Default --when to the message's notebook time: past midnight it stays on the day still open
    const when = rawArgs.when
      ? args.when
      : data.message.timeLabel
        ? await notebookTimeAt(data.message.timeLabel, { timeDir })
        : args.when

    // Speech must inform the summary before it becomes the follow and attachment folder name.
    const transcriptRuns = new Set<string>()
    const messages = await prepareSlackVoiceTranscripts(captureMessages(data), {
      output,
      signal: context.signal,
      runs: transcriptRuns,
      runOptions,
    })
    const summary = (await summarizeSlackMessage(messages[0], messages.slice(1))) ?? 'Follow'

    // 3. Derive from/to/channel
    const from = data.message.userName
    const channel = data.channelName || data.channelId
    const to = resolveRecipient(data, from)

    // 3b. Generate follow filename (needed before slack:new to pass as follow: reference)
    const channelSlug = slugify(channel, { preserveCase: true })
    const summarySlug = slugify(summary, { preserveCase: true, suggestedLength: 40 })
    const datePrefix = when.plainDate.toString()
    const fileName = `${datePrefix}_slack_${channelSlug}_${summarySlug}.yaml`
    const fileNameNoExt = fileName.replace(/\.yaml$/, '')

    // 3c. Smart split: if no --when AND root message is before today AND thread has replies,
    //     split messages across their actual days instead of lumping everything on one day.
    //     Today is the notebook's, so a thread from just before midnight stays whole on the open day.
    const today = fetchNowSync({ timeDir }).plainDateTime.plainDate
    const hasThread = data.thread && data.thread.replies.length > 0
    const shouldSmartSplit = !rawArgs.when && when.plainDate.toString() < today.toString() && hasThread

    let initialMessages: { date: string; path: string }[] = []

    // lastActivity is the thread's real last message time, not now — a follow
    // created on a quiet thread must not look freshly active, or backoff and
    // expiry anchor on a fiction.
    const lastReplyLabel = messages.at(-1)?.timeLabel
    const lastActivity = lastReplyLabel ? await notebookTimeAt(lastReplyLabel, { timeDir }) : when
    const now = fetchNowSync({ timeDir }).plainDateTime

    // A follow that would be born expired is declined: a thread already quiet
    // past the inactivity window is an archive, not something to watch.
    const candidate = Follow.create({
      source: 'Slack',
      ref: {
        channel: data.channelId,
        ...(data.threadTs ? { thread_ts: data.threadTs } : {}),
        link: data.link,
      },
      summary,
      checkInterval: interval,
      followSince: now,
      expires,
      lastChecked: now,
      lastActivity,
      messages: [],
      status: 'active',
      landed: args.landing,
    })
    if (args.noFollow || (!args.force && candidate.isExpired(now))) {
      output.log(
        args.noFollow
          ? '  Captured without a follow — new replies land with the conversation.'
          : `  Thread inactive since ${lastActivity.date} (over ${Follow.DEFAULT_MAX_INACTIVE}) — archiving without a follow (--force to follow anyway).`,
      )
      const slackResult = await tasks.run('slack:new', {
        from,
        to,
        summary,
        when,
        slackMessages: JSON.stringify(messages),
        follow: fileNameNoExt,
        link: data.message.permalink ?? link,
        ...(args.noEditor ? { noEditor: true } : {}),
        ...(args.landing ? { noDayLog: true } : {}),
      })
      const relPath = slackResult.ok ? slackResult.data?.filePath : undefined
      if (!relPath) {
        return CommandResult.fail(`Failed to archive thread: ${slackResult.ok ? 'no file path' : slackResult.message}`)
      }
      const ddfw = new DayDirFileWriter(when.plainDate, timeDir)
      const timePath = `time/${ddfw.dayDir}/${relPath}`
      // Born-closed ledger record: every captured thread leaves a follow YAML,
      // so the already-captured check never needs to search the notebook itself
      const archived = candidate.addMessage(when.plainDate.toString(), toTimeRef(timePath)).updateStatus('closed')
      const archivedPath = path.join(archiveDir, fileName)
      await outputFile(archivedPath, archived.toYaml())
      await clearSavedVoiceTranscripts(transcriptRuns, output, runOptions)
      return CommandResult.success({ file: archivedPath, followed: false, slackFiles: [timePath] })
    }

    if (shouldSmartSplit) {
      // Collect all messages (root + replies) with their notebook-timezone times
      type DayMsg = SlackCaptureMessage & { when: PlainDateTime }
      const allMessages: DayMsg[] = []
      for (const message of messages) {
        allMessages.push({ ...message, when: await notebookTimeAt(message.timeLabel, { timeDir }) })
      }

      // Group by notebook date
      const byDay = new Map<string, DayMsg[]>()
      for (const msg of allMessages) {
        const dateStr = msg.when.plainDate.toString()
        if (!byDay.has(dateStr)) byDay.set(dateStr, [])
        byDay.get(dateStr)!.push(msg)
      }

      const sortedDays = [...byDay.keys()].sort()
      output.log(`  Smart split: ${allMessages.length} messages across ${sortedDays.length} days`)

      // One thread-level classification over the full transcript; every split
      // day gets the same tags. Per-day auto-tag stays off either way — day
      // bodies are fragments (day 1 is often just the root header) and would
      // classify inconsistently.
      const enrichInput = { to, from, summary, body: captureText(messages) }
      const [threadTags, threadRel] = await Promise.all([
        autoTagMessage(enrichInput, SLACK_ENRICH),
        autoRelMessage(enrichInput, SLACK_ENRICH),
      ])
      if (threadTags) output.log(`  Auto-tags: ${threadTags}`)
      if (threadRel) output.log(`  Auto-rel: ${threadRel.join('; ')}`)

      for (let i = 0; i < sortedDays.length; i++) {
        const dayStr = sortedDays[i]
        const dayMessages = byDay.get(dayStr)!
        const dayWhen = dayMessages[0].when

        // Compute previous ref from prior day's entry
        let previous: string | undefined
        if (i > 0 && initialMessages.length > 0) {
          const lastEntry = initialMessages[initialMessages.length - 1]
          previous = computePreviousRef(lastEntry.path, dayWhen.plainDate)
        }

        const slackResult = await tasks.run('slack:new', {
          from,
          to,
          summary,
          when: dayWhen,
          slackMessages: JSON.stringify(dayMessages),
          follow: fileNameNoExt,
          link: data.message.permalink ?? link,
          ...(threadTags ? { tags: threadTags } : { noAutoTag: true }),
          noAutoRel: true,
          ...(previous ? { previous } : {}),
          noEditor: true,
          ...(args.landing ? { noDayLog: true } : {}),
        })

        const relPath = slackResult.ok ? slackResult.data?.filePath : undefined
        if (!relPath) return CommandResult.fail(`Failed to capture ${dayStr}: ${slackResult.message ?? 'no file path'}`)
        if (relPath) {
          const ddfw = new DayDirFileWriter(dayWhen.plainDate, timeDir)
          const fullTimePath = `time/${ddfw.dayDir}/${relPath}`
          initialMessages.push({ date: dayStr, path: fullTimePath })
          output.log(`  ${dayStr}: ${relPath} (${dayMessages.length} message${dayMessages.length > 1 ? 's' : ''})`)

          // rel is an array, which the slack:new string param can't carry —
          // patch it onto the written file (same trick as follow:check)
          if (threadRel) {
            try {
              const absPath = path.join(baseDir, fullTimePath)
              const doc = MessageDocument.fromMarkdown(await readTextFile(absPath))
              await writeTextFile(
                absPath,
                new MessageDocument({ ...doc.yaml, rel: threadRel }, doc.markdown).toMarkdown(),
              )
            } catch {
              // day file unreadable — leave rel absent
            }
          }
        }
      }

      // The per-day writes ran with noEditor — open everything created for review
      if (initialMessages.length > 0 && !args.noEditor) {
        openEditor(initialMessages.map((m) => ({ file: path.join(baseDir, m.path) })))
        await delay(500)
      }
    } else {
      // Standard path: single file with all messages on one day
      const slackResult = await tasks.run('slack:new', {
        from,
        to,
        summary,
        when,
        slackMessages: JSON.stringify(messages),
        follow: fileNameNoExt,
        link: data.message.permalink ?? link,
        ...(args.noEditor ? { noEditor: true } : {}),
        ...(args.landing ? { noDayLog: true } : {}),
      })

      const slackFilePath = slackResult.ok ? slackResult.data?.filePath : undefined
      if (!slackFilePath)
        return CommandResult.fail(`Failed to capture thread: ${slackResult.message ?? 'no file path'}`)
      if (slackFilePath) {
        const ddfw = new DayDirFileWriter(when.plainDate, timeDir)
        initialMessages = [{ date: when.plainDate.toString(), path: `time/${ddfw.dayDir}/${slackFilePath}` }]
      }
    }

    // 4. Build follow with lastChecked set (initial check just happened)
    const follow = Follow.create({
      source: 'Slack',
      ref: {
        channel: data.channelId,
        ...(data.threadTs ? { thread_ts: data.threadTs } : {}),
        link: data.link,
      },
      summary,
      checkInterval: interval,
      followSince: now,
      expires,
      lastChecked: now,
      lastActivity,
      // Stored as time refs — initialMessages keeps real paths for the editor.
      messages: initialMessages.map((m) => ({ date: m.date, path: toTimeRef(m.path) })),
      status: 'active',
      landed: args.landing,
    })

    // 5. Write follow YAML
    const filePath = path.join(activeDir, fileName)

    await outputFile(filePath, follow.toYaml())
    await clearSavedVoiceTranscripts(transcriptRuns, output, runOptions)

    // 6. Log success
    output.log('')
    output.log(`Created follow: ${fileName}`)
    output.log(`  Source:   Slack`)
    output.log(`  Channel:  ${to}`)
    output.log(`  Summary:  ${summary}`)
    output.log(`  Interval: ${interval}`)
    if (expires) output.log(`  Expires:  ${expires.date} ${expires.time}`)
    output.log(`  Messages: ${initialMessages.length} day${initialMessages.length !== 1 ? 's' : ''}`)
    output.log(`  Follow:   ${filePath}`)
    output.log('')

    return CommandResult.success({ file: filePath, followed: true, slackFiles: initialMessages.map((m) => m.path) })
  }
}

type CapturedThread = { fileName: string; path: string; summary: string; ledger: 'active' | 'archive' }

/**
 * Find the ledger record already holding a message's thread, across the
 * active and archive follow dirs. Identity is channel + root ts first — one
 * thread wears many URL spellings (workspace vs enterprise hosts, thread_ts
 * params) — with exact link equality as the fallback for links that don't
 * parse. Archive counts: every capture leaves a record there even when
 * nothing is actively followed.
 */
export async function findCapturedThread(
  link: string,
  parsed: { channelId: string; rootTs: string } | undefined,
  dirs = { active: DIR_STATE_FOLLOW_SLACK_ACTIVE, archive: DIR_STATE_FOLLOW_SLACK_ARCHIVE },
): Promise<CapturedThread | undefined> {
  const ledgers = [
    { dir: dirs.active, ledger: 'active' as const },
    { dir: dirs.archive, ledger: 'archive' as const },
  ]
  for (const { dir, ledger } of ledgers) {
    const registry = await SlackFollowRegistry.build(dir)
    const match =
      (parsed ? registry.findByThreadRoot(parsed.channelId, parsed.rootTs) : undefined) ??
      registry
        .getAll()
        .find((e) => e.follow.ref.link === link || e.follow.merged.some((anchor) => anchor.link === link))
    if (match) return { fileName: match.fileName, path: match.path, summary: match.follow.summary, ledger }
  }
  return undefined
}

/**
 * Bring a thread captured before up to date instead of copying it again:
 * poll its follow where the record lives, then settle the record. With
 * nothing new it declines exactly as before, so callers that treat a
 * decline as "already in the notebook" (the Later queue, channel watches)
 * keep working — and a thread with news now lands its replies for them too.
 */
export async function refreshCapturedThread(
  hit: CapturedThread,
  deps: {
    tasks: CommandService
    output: OutputHandler
    signal?: AbortSignal
    expires?: PlainDateTime
    /** A closed record stays closed even when the thread has come back to life */
    noFollow?: boolean
    // Test seams: the clock, the Slack poll, and where active records live
    now?: PlainDateTime
    poll?: typeof pollSlackFollow
    activeDir?: string
  },
): Promise<CommandResult<Result>> {
  const { tasks, output, signal, expires } = deps
  const decline = () =>
    CommandResult.fail<Result>(`${hit.ledger === 'active' ? 'Duplicate follow' : 'Already captured'}: ${hit.fileName}`)

  output.log(`Thread already captured: ${hit.summary} (${hit.fileName})`)
  const follow = Follow.fromYaml(await readTextFile(hit.path))
  if (followAnchors(follow).length === 0) return decline()

  const now = deps.now ?? fetchNowSync().plainDateTime
  let poll: SlackFollowPoll
  try {
    poll = await (deps.poll ?? pollSlackFollow)(
      { follow, path: hit.path, fileName: hit.fileName },
      { tasks, output, signal, now },
    )
  } catch (error) {
    // A failed save is this thread's problem, not the batch's — the Later
    // queue and channel watches record it and move on to the next link
    return CommandResult.fail(
      `Failed to update ${hit.fileName}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!poll.ok) {
    return CommandResult.fail(`Failed to export Slack message: ${poll.failures.map((f) => f.message).join('; ')}`)
  }
  if (poll.newReplies === 0) {
    output.log(`  Nothing new since ${poll.follow.messages.at(-1)?.date ?? 'the capture'}`)
    return decline()
  }

  const settled = await settleRefreshedFollow(hit, poll.follow, {
    now,
    expires,
    noFollow: deps.noFollow,
    activeDir: deps.activeDir,
  })
  output.log(`  Saved ${poll.newReplies} new ${poll.newReplies === 1 ? 'reply' : 'replies'}`)
  if (hit.ledger === 'archive') {
    output.log(
      settled.followed
        ? '  Following again — the thread is live'
        : deps.noFollow
          ? '  Kept in the archive — new replies land with the conversation'
          : `  Still quiet past ${Follow.DEFAULT_MAX_INACTIVE} — kept in the archive`,
    )
  }
  return CommandResult.success({
    file: settled.path,
    followed: settled.followed,
    slackFiles: poll.written.map((ref) => resolveTimeRef(ref)),
  })
}

/**
 * Where a refreshed follow's record belongs. An archived thread that has come
 * back to life returns to the active ledger; its lapsed deadline no longer
 * applies, so only a new --expires carries over. The move happens only after
 * the poll saved the news: the heartbeat's check expires an active follow
 * whose last saved message is past the inactivity window before polling it,
 * so a record moved first could be archived again before its replies landed.
 */
async function settleRefreshedFollow(
  hit: CapturedThread,
  follow: Follow,
  opts: { now: PlainDateTime; expires?: PlainDateTime; noFollow?: boolean; activeDir?: string },
): Promise<{ path: string; followed: boolean }> {
  if (hit.ledger === 'active') return { path: hit.path, followed: true }
  if (opts.noFollow) return { path: hit.path, followed: false }
  const reopened = follow.withExpires(opts.expires).updateStatus('active')
  if (reopened.isExpired(opts.now)) return { path: hit.path, followed: false }
  const activePath = path.join(opts.activeDir ?? DIR_STATE_FOLLOW_SLACK_ACTIVE, `${hit.fileName}.yaml`)
  await atomicWrite(activePath, reopened.toYaml())
  await unlink(hit.path)
  return { path: activePath, followed: true }
}

/**
 * Parse an --expires value: a bare date means end of that day; durations
 * require a unit (a bare number would be milliseconds — reject it).
 */
function parseExpires(value: string, now: PlainDateTime): PlainDateTime | undefined {
  const trimmed = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return PlainDateTime.fromString(`${trimmed} 23:59`)
  if (/^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$/.test(trimmed)) return PlainDateTime.fromString(trimmed)
  if (/[a-z]/i.test(trimmed)) {
    const durationMs = ms(trimmed as ms.StringValue)
    if (durationMs !== undefined && durationMs > 0) {
      return now.addHours(durationMs / 3_600_000).normalize()
    }
  }
  return undefined
}
