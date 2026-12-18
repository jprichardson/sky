import * as path from 'node:path'
import { browserMessageLink, isEnterpriseSlackWorkspace } from '#commands/all/slack/land/lib/links.ts'
import { parseSlackPermalink } from '#commands/all/slack/lib/parseMessageLink.ts'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { hash } from '#lib/outbox/files.ts'
import { Instant, instantNow, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { responseActivity, replyInfo, type ReplyStats, type ReplyReceipt } from './activity.ts'
import { scanCapturedConversations } from './captures.ts'
import { nextDropAt, pointsAt } from './clock.ts'
import {
  creditListed,
  creditQuickReply,
  type EarnedEntry,
  type EarnedFile,
  pruneEarned,
  recentPoints,
  recordExpired,
  removeChecked,
  type ResponseScore,
  summarizeEarned,
} from './earned.ts'
import { type GmailInboxClient, scanGmailInbox } from './gmailInbox.ts'
import {
  answeredSince,
  countDays,
  countsFrom,
  emptyMoons,
  firstMonth,
  fullDays,
  type Moon,
  monthlyMoons,
  type MoonsFile,
  type NotebookDays,
} from './moons.ts'
import { calendarDayOf, type DayOf } from './notebookDay.ts'
import type { ReplyQueue, ReplyService } from './replies.ts'
import { pendingRequests, type RequestCandidate, separateRequests } from './requests.ts'
import {
  isNeedsResponseExpired,
  NEEDS_RESPONSE_EXPIRY_DAYS,
  passesNeedsResponseScreen,
  sortNeedsResponseItems,
} from './score.ts'
import { isSenderEligible, type ResolvedSender, resolveSender, type SenderLookup } from './sender.ts'
import type {
  AnsweredExchange,
  NeedsResponseCandidate,
  NeedsResponseItem,
  NeedsResponseScanReport,
  NeedsResponseScreen,
  NeedsResponseScreenVerdict,
  NeedsResponseStateFile,
  NeedsResponseTarget,
  StoredNeedsResponseEntry,
} from './types.ts'

const STATE_VERSION = 1
const CACHE_RETENTION_DAYS = 14
const STALE_SCAN_MS = 5 * 60_000

export interface NeedsResponseHostOptions {
  stateDir: string
  markdownBaseDir: string
  timeDir: string
  slackDmsDir?: string
  slackFollowActiveDir?: string
  getOwnerNames: () => Promise<string[]>
  getOwnerAddresses?: () => Promise<string[]>
  getSenderLookup: () => SenderLookup
  getTimezone: () => string
  /**
   * Which day an instant counts for. Asked for once per operation, so a notebook host can read each day file once.
   * Without it, days are calendar days in the timezone.
   */
  getDayOf?: () => DayOf
  /** When each day began and when the owner left it. Without it no day is counted and there are no moons. */
  getDays?: () => Promise<NotebookDays>
  now?: () => Instant
  today?: () => PlainDate
  /** Optional live Gmail Inbox scanner (read-only across authorized accounts). */
  gmail?: GmailInboxClient | null
  /** Resolve the exact message link through the connected Slack workspace. */
  resolveSlackPermalink?: (workspace: string, channelId: string, messageTs: string) => Promise<string | undefined>
  /** Jev screening adapter; when absent, scans cannot classify uncached candidates. */
  createScreen?: () => Promise<NeedsResponseScreen | null>
  /** Open a Beeper Desktop chat when the user clicks a Beeper row. */
  openBeeper?: (chatId: string) => Promise<void>
  expiryDays?: number
  createReplies?: (queue: ReplyQueue) => ReplyService
}

/** How the owner cleared a message: the tick says it was answered, the X says it needs no reply. */
export type NeedsResponseClear = 'responded' | 'dismissed'

/** How tonight's moon stands. The messages it still waits on are the list's items marked `today`. */
export interface Tonight {
  /** The notebook's open day, `YYYY-MM-DD`. */
  day: string
  /** Messages that came in today and already have an answer. */
  answered: number
  /** Each month's moon won so far, oldest first. */
  moons: Moon[]
  /** `YYYY-MM`, the first month Sky counted. */
  since: string
}

/** A day when everyone got an answer, for its summary. */
export interface DayMoon {
  answered: number
  /** The full days before it, oldest first. */
  earlier: string[]
}

export interface NeedsResponseList {
  items: NeedsResponseItem[]
  hasMissed?: boolean
  lastScanAt: string | null
  /** Points earned so far on the current calendar day. */
  todayPoints: number
  /** Points earned over the last 7 calendar days, today included. Above zero, Today keeps its link to the score. */
  weekPoints: number
  /** Absent on a notebook with no started day. */
  tonight?: Tonight
  stats?: ReplyStats
}

export interface NeedsResponseHost {
  replies?: ReplyService
  list: () => Promise<NeedsResponseList>
  missed: () => Promise<NeedsResponseItem[]>
  addMissed: (id: string, version: string) => Promise<NeedsResponseList | null>
  scan: () => Promise<NeedsResponseScanReport>
  /** A tick (`responded`) earns what the message is worth now; the X (`dismissed`, the default) earns nothing. */
  dismiss: (id: string, version: string, how?: NeedsResponseClear) => Promise<NeedsResponseList>
  /** Undo: the message returns to the list and a tick's points are taken back. */
  undismiss: (id: string) => Promise<NeedsResponseList>
  /** Points earned per day, with no cap, and how long people waited. */
  score: () => Promise<ResponseScore>
  /** The day's moon, or null when someone was left waiting, nobody wrote, or Sky did not count that day. */
  moon: (day: string) => Promise<DayMoon | null>
  openInApp: (id: string) => Promise<void>
  /** Trigger a non-blocking refresh when no scan has happened within the 5-minute freshness window. */
  refreshIfStale: () => void
}

function emptyState(): NeedsResponseStateFile {
  return {
    version: STATE_VERSION,
    lastScanAt: null,
    items: {},
    skipped: {},
    corrections: [],
    dismissed: {},
    screens: {},
    gmailThreads: {},
  }
}

async function readStateSafely(file: string): Promise<NeedsResponseStateFile> {
  try {
    const raw = await readJson<NeedsResponseStateFile>(file)
    if (!raw || raw.version !== STATE_VERSION || typeof raw.items !== 'object') return emptyState()
    return {
      version: STATE_VERSION,
      lastScanAt: typeof raw.lastScanAt === 'string' ? raw.lastScanAt : null,
      items: raw.items ?? {},
      skipped: raw.skipped ?? {},
      corrections: raw.corrections ?? [],
      dismissed: raw.dismissed ?? {},
      screens: raw.screens ?? {},
      groupings: raw.groupings ?? {},
      gmailThreads: raw.gmailThreads ?? {},
    }
  } catch {
    return emptyState()
  }
}

async function readEarned(file: string): Promise<EarnedEntry[]> {
  try {
    const raw = await readJson<EarnedFile>(file)
    return raw?.version === 1 && Array.isArray(raw.entries) ? raw.entries : []
  } catch {
    return []
  }
}

async function readMoons(file: string): Promise<MoonsFile> {
  try {
    const raw = await readJson<MoonsFile>(file)
    return raw?.version === 1 && raw.days && typeof raw.days === 'object' ? raw : emptyMoons()
  } catch {
    return emptyMoons()
  }
}

/** When an item's wait began. State written before the response score has only the latest message's time. */
function waitingSinceOf(entry: StoredNeedsResponseEntry): string {
  return entry.waitingSince ?? entry.receivedAt
}

function screenCacheKey(candidate: RequestCandidate, screenVersion: string): string {
  // An earlier message can arrive late, or disappear when the owner clears it during a scan.
  // The version used for dismissal still belongs to the latest message.
  const exchange = candidate.unanswered.map(({ version, body }) => [version, body])
  return hash(JSON.stringify([candidate.conversationId, candidate.version, screenVersion, exchange])).slice(0, 24)
}

function slackHref(link: string): string {
  const message = parseSlackPermalink(link)
  return message && isEnterpriseSlackWorkspace(message.origin)
    ? browserMessageLink(message.origin, message.channelId, message.messageTs, message.rootTs)
    : link
}

function toPublicItem(
  entry: StoredNeedsResponseEntry,
  nowMs: number,
  resolved: ResolvedSender,
  timezone: string,
  todayFrom: number | null,
): NeedsResponseItem {
  const sinceMs = Instant.from(waitingSinceOf(entry)).epochMilliseconds
  const ageHours = Math.max(0, (nowMs - sinceMs) / 3_600_000)
  const points = pointsAt(sinceMs, nowMs, timezone)
  const dropsAt = nextDropAt(sinceMs, nowMs, timezone)
  const target = entry.target
  const href =
    target?.medium === 'Slack'
      ? slackHref(target.permalink ?? target.link)
      : target?.medium === 'Email'
        ? target.link
        : null
  return {
    id: entry.id,
    version: entry.version,
    source: entry.source,
    kind: entry.kind,
    sender: resolved.displayName,
    ...(entry.contextLabel ? { contextLabel: entry.contextLabel } : {}),
    summary: entry.summary,
    urgency: entry.screen?.urgency ?? 'normal',
    receivedAt: entry.receivedAt,
    receivedLocal: entry.receivedLocal,
    requestLocal: entry.requestLocal,
    ...(todayFrom !== null && sinceMs > todayFrom ? { today: true } : {}),
    waitingSince: waitingSinceOf(entry),
    ageHours: Math.round(ageHours * 10) / 10,
    points,
    dropsInMinutes: dropsAt === null ? null : Math.max(0, Math.round((dropsAt - nowMs) / 60_000)),
    personScore: resolved.personScore,
    ...(resolved.inMacContacts ? { inMacContacts: true } : {}),
    priority: points,
    href,
    ...(entry.target?.medium === 'Beeper' ? { openInApp: 'beeper' as const } : {}),
    ...(entry.savedPath ? { savedPath: entry.savedPath } : {}),
  }
}

export function createNeedsResponseHost(options: NeedsResponseHostOptions): NeedsResponseHost {
  const statePath = path.join(options.stateDir, 'state.json')
  // Kept beside the list's own state so a version of Sky without the response score leaves it alone.
  const earnedPath = path.join(options.stateDir, 'earned.json')
  const moonsPath = path.join(options.stateDir, 'moons.json')
  const lockPath = path.join(options.stateDir, 'state.lock')
  const writeEarned = (entries: EarnedEntry[]) => writeJson(earnedPath, { version: 1, entries } satisfies EarnedFile, 2)
  const dayResolver = (): DayOf => options.getDayOf?.() ?? calendarDayOf(options.getTimezone())
  const expiryDays = options.expiryDays ?? NEEDS_RESPONSE_EXPIRY_DAYS
  const nowFn = options.now ?? (() => Instant.from(instantNow()))
  const todayFn = options.today ?? (() => PlainDate.today())

  let activeScan: Promise<NeedsResponseScanReport> | null = null
  let lastScanMs = 0

  const eligible = (entry: StoredNeedsResponseEntry, resolved: ResolvedSender) =>
    isSenderEligible({
      registered: resolved.registered,
      ownerParticipated: entry.ownerParticipated,
      hasPriorHistory: entry.hasPriorHistory,
      resolvedBeeperName: entry.resolvedBeeperName,
    })
  const senderOf = (entry: StoredNeedsResponseEntry, lookup: SenderLookup) =>
    resolveSender({ name: entry.senderName, email: entry.senderEmail, phone: entry.senderPhone }, lookup)

  const projectItems = (
    state: NeedsResponseStateFile,
    entries = state.items,
    todayFrom: number | null = null,
  ): NeedsResponseItem[] => {
    const nowMs = nowFn().epochMilliseconds
    const lookup = options.getSenderLookup()
    const timezone = options.getTimezone()
    const visible: NeedsResponseItem[] = []

    for (const entry of Object.values(entries)) {
      const dismissed = state.dismissed[entry.id]
      if (dismissed && dismissed.version === entry.version) continue

      let receivedMs: number
      try {
        receivedMs = Instant.from(entry.receivedAt).epochMilliseconds
      } catch {
        continue
      }
      const ageHours = Math.max(0, (nowMs - receivedMs) / 3_600_000)
      if (isNeedsResponseExpired(ageHours, expiryDays)) continue

      const resolved = senderOf(entry, lookup)
      if (!eligible(entry, resolved)) continue

      visible.push(toPublicItem(entry, nowMs, resolved, timezone, todayFrom))
    }

    return sortNeedsResponseItems(visible)
  }

  const viewOf = async (state: NeedsResponseStateFile) => {
    const day = todayFn().ymd
    const [earned, moons, days, delegating] = await Promise.all([
      readEarned(earnedPath),
      readMoons(moonsPath),
      options.getDays?.() ?? null,
      replies?.delegating().catch(() => false),
    ])
    const points = recentPoints(earned, day)
    const from = days && countsFrom(moons, days, day, options.getTimezone())
    const since =
      from ?? new ZonedDateTime({ date: day, time: '00:00', timezone: options.getTimezone() }).epochMilliseconds - 1
    const items = projectItems(state, state.items, since)
    const { stats, records } = responseActivity(earned, items, since)
    if (delegating) stats.delegating = true
    const list: NeedsResponseList = {
      items,
      stats,
      hasMissed: Object.values(state.skipped).some((entry) => state.dismissed[entry.id]?.version !== entry.version),
      lastScanAt: state.lastScanAt,
      todayPoints: points.today,
      weekPoints: points.week,
      ...(from === null
        ? {}
        : {
            tonight: {
              day,
              answered: answeredSince(earned, from),
              moons: monthlyMoons(moons),
              since: firstMonth(moons, day),
            },
          }),
    }
    return { list, records }
  }

  const listOf = async (state: NeedsResponseStateFile) => (await viewOf(state)).list
  const list = async () => {
    const state = await readStateSafely(statePath)
    if (state.lastScanAt) {
      try {
        lastScanMs = Math.max(lastScanMs, Instant.from(state.lastScanAt).epochMilliseconds)
      } catch {
        // Ignore bad timestamp
      }
    }
    return listOf(state)
  }

  const missed = async () => {
    const state = await readStateSafely(statePath)
    return projectItems(state, state.skipped).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
  }

  const addMissed = async (id: string, version: string) => {
    const state = await withProcessLock(lockPath, async () => {
      const current = await readStateSafely(statePath)
      if (current.dismissed[id]?.version === version) return null
      const entry = current.items[id] ?? current.skipped[id]
      if (entry?.version !== version || !projectItems(current, { [id]: entry }).length) return null
      if (current.items[id]) return current
      current.corrections.unshift({
        id,
        version,
        kind: entry.kind,
        summary: entry.summary,
        addedAt: nowFn().toString(),
      })
      current.items[id] = { ...entry, listedAt: nowFn().toString() }
      delete current.skipped[id]
      await writeJson(statePath, current, 2)
      return current
    })
    return state && listOf(state)
  }

  const resolveTarget = async (
    target: NeedsResponseTarget | null,
    previous: NeedsResponseTarget | null | undefined,
  ): Promise<NeedsResponseTarget | null> => {
    if (target?.medium !== 'Slack' || target.permalink !== null || !options.resolveSlackPermalink) return target
    if (previous?.medium === 'Slack' && previous.link === target.link && previous.permalink) return previous
    const message = parseSlackPermalink(target.link)
    if (!message) return target
    const result = await options
      .resolveSlackPermalink(message.origin, message.channelId, message.messageTs)
      .catch(() => undefined)
    const permalink = result ? parseSlackPermalink(result) : undefined
    if (permalink?.channelId !== message.channelId || permalink.messageTs !== message.messageTs) return target
    return { ...target, permalink: permalink.link }
  }

  const performScan = async (): Promise<NeedsResponseScanReport> => {
    const now = nowFn()
    const today = todayFn()
    const timezone = options.getTimezone()
    const [ownerNames, ownerAddresses] = await Promise.all([
      options.getOwnerNames().catch(() => [] as string[]),
      options.getOwnerAddresses?.().catch(() => [] as string[]) ?? Promise.resolve([] as string[]),
    ])
    const senderLookup = options.getSenderLookup()
    const initialState = await readStateSafely(statePath)
    const screen = options.createScreen ? await options.createScreen() : null
    const pending =
      screen?.group || Object.keys(initialState.groupings ?? {}).length ? pendingRequests(initialState) : undefined
    const errors: string[] = []

    // 1. Scan captured Slack & Beeper conversations in actions/messages/.
    let captureCandidates: NeedsResponseCandidate[] = []
    // Stretches the owner has answered, from every source, with each reply's own time.
    const exchanges: AnsweredExchange[] = []
    try {
      const captured = await scanCapturedConversations({
        markdownBaseDir: options.markdownBaseDir,
        timeDir: options.timeDir,
        slackDmsDir: options.slackDmsDir,
        slackFollowActiveDir: options.slackFollowActiveDir,
        pending,
        today,
        now,
        timezone,
        ownerNames,
        ownerAddresses,
        lookbackDays: expiryDays,
      })
      captureCandidates = captured.candidates
      exchanges.push(...captured.exchanges)
    } catch (error) {
      errors.push(`Captures: ${error instanceof Error ? error.message : String(error)}`)
    }

    // 2. Scan live Gmail Inbox directly (read-only, no sky/follow label needed).
    let gmailCandidates: NeedsResponseCandidate[] = []
    let nextGmailCache = initialState.gmailThreads
    let gmailThreadsChecked = 0
    if (options.gmail) {
      const gmailResult = await scanGmailInbox({
        client: options.gmail,
        previousCache: initialState.gmailThreads,
        pending,
        now,
        timezone,
        ownerNames,
        ownerAddresses,
        senderLookup,
        lookbackDays: expiryDays,
      })
      gmailCandidates = gmailResult.candidates
      exchanges.push(...gmailResult.exchanges)
      nextGmailCache = gmailResult.nextCache
      gmailThreadsChecked = gmailResult.threadsChecked
      errors.push(...gmailResult.errors)
    }

    // 3. Combine candidates (deduped by canonical id) and apply the sender registration gate.
    const candidateById = new Map<string, NeedsResponseCandidate>()
    for (const candidate of [...captureCandidates, ...gmailCandidates]) {
      const resolved = resolveSender(
        { name: candidate.senderName, email: candidate.senderEmail, phone: candidate.senderPhone },
        senderLookup,
      )
      if (
        !isSenderEligible({
          registered: resolved.registered,
          ownerParticipated: candidate.ownerParticipated,
          hasPriorHistory: candidate.hasPriorHistory,
          resolvedBeeperName: candidate.resolvedBeeperName,
        })
      ) {
        continue
      }
      candidateById.set(candidate.id, candidate)
    }

    // 4. Screen candidates with Jev, reusing cached verdicts for unchanged versions.
    const ownerName = ownerNames[0] ?? 'Owner'
    const nowStr = now.toString()
    const pruneBeforeMs = now.epochMilliseconds - CACHE_RETENTION_DAYS * 24 * 3_600_000
    const recent = (timestamp: string) => {
      try {
        return Instant.from(timestamp).epochMilliseconds >= pruneBeforeMs
      } catch {
        return false
      }
    }
    const examplesFor = (kind: NeedsResponseCandidate['kind']) =>
      initialState.corrections
        .filter((example) => {
          const clear = initialState.dismissed[example.id]
          if (clear?.version === example.version && clear.how === 'dismissed') return false
          return example.kind === kind && example.summary && recent(example.addedAt)
        })
        .slice(0, 2)
        .map((example) => example.summary)
    const nextScreens: NeedsResponseStateFile['screens'] = {}
    for (const [key, receipt] of Object.entries(initialState.screens)) {
      if (recent(receipt.checkedAt)) nextScreens[key] = receipt
    }

    const groupings: NonNullable<NeedsResponseStateFile['groupings']> = {}
    const matchedReplies = new Map<string, string | null>()
    const nextItems: Record<string, StoredNeedsResponseEntry> = {}
    const skipped: Record<string, StoredNeedsResponseEntry> = {}
    const requests: RequestCandidate[] = []
    for (const conversation of candidateById.values()) {
      const result = await separateRequests(conversation, initialState, screen, ownerName)
      if (!result) {
        // A failed grouping must never collapse existing requests or count a partial reply for all of them.
        const previous = initialState.groupings?.[conversation.id]
        if (previous) groupings[conversation.id] = previous
        for (const id of previous?.ids ?? [conversation.id]) {
          if (initialState.items[id]) nextItems[id] = initialState.items[id]
          if (initialState.skipped[id]) skipped[id] = initialState.skipped[id]
          matchedReplies.set(id, null)
        }
        continue
      }
      if (result.grouping) groupings[conversation.id] = result.grouping
      for (const [id, at] of result.answered) matchedReplies.set(id, at)
      requests.push(...result.open)
    }

    // A reply to one of several requests ends only that wait. Single requests keep the usual automatic clear.
    const replyTo = (entry: StoredNeedsResponseEntry, since: string): string | undefined => {
      if (matchedReplies.has(entry.id)) return matchedReplies.get(entry.id) ?? undefined
      const sinceMs = Instant.from(since).epochMilliseconds
      let first: AnsweredExchange | undefined
      for (const exchange of exchanges) {
        if (exchange.id !== (entry.conversationId ?? entry.id)) continue
        if (Instant.from(exchange.lastInboundAt).epochMilliseconds < sinceMs) continue
        if (!first || Instant.compare(Instant.from(exchange.repliedAt), Instant.from(first.repliedAt)) < 0) {
          first = exchange
        }
      }
      return first?.repliedAt
    }

    let screenedCount = 0

    for (const candidate of requests) {
      // Preserve an existing screened item if Jev is temporarily unreachable and the version didn't change.
      const priorItem = initialState.items[candidate.id]
      let verdict: NeedsResponseScreenVerdict | null = null

      if (screen) {
        const key = screenCacheKey(candidate, screen.version(candidate))
        const cached = nextScreens[key]
        if (cached) {
          verdict = cached
        } else {
          screenedCount++
          const fresh = await screen.assess({
            candidate,
            ownerName,
            today: today.ymd,
            examples: examplesFor(candidate.kind),
          })
          if (fresh) {
            verdict = fresh
            nextScreens[key] = { ...fresh, checkedAt: nowStr }
          }
        }
      }
      const retained = !verdict && priorItem?.version === candidate.version
      const requestedVersion = retained ? priorItem.screen?.requestVersion : verdict?.requestVersion
      const selected = candidate.unanswered.find((message) => message.version === requestedVersion)
      const request = selected ?? candidate
      const messageId = (selected ?? candidate.unanswered.at(-1)!).version
      const admitted = verdict && passesNeedsResponseScreen(verdict)
      const original = candidateById.get(candidate.conversationId)!
      const context = {
        prior: candidate.transcript,
        messageId,
        latestId: original.latestMessageId ?? original.unanswered.at(-1)!.version,
        messages: original.unanswered.flatMap((message) => [
          {
            from: message.senderName,
            time: message.receivedLocal,
            body: message.body,
            requested: message.version === messageId,
          },
          ...(original.replies ?? [])
            .filter((r) => r.afterVersion === message.version)
            .map((r) => ({
              from: 'You',
              time: Instant.from(r.repliedAt)
                .toZonedDateTimeISO(timezone)
                .toPlainDateTime()
                .toString()
                .slice(0, 16)
                .replace('T', ' '),
              body: r.body,
            })),
        ]),
      }

      if (retained) {
        nextItems[candidate.id] = { ...priorItem, context }
        continue
      }

      // The wait runs from the message Sky first flagged. A follow-up keeps it running;
      // a reply, or a clear followed by a new message, starts it over.
      const priorSince = priorItem ? waitingSinceOf(priorItem) : null
      const clearedSince =
        priorItem !== undefined &&
        initialState.dismissed[candidate.id]?.version === priorItem.version &&
        candidate.version !== priorItem.version
      // A legacy conversation row may have inherited the clock of a different request in this exchange.
      const previousClockBelongsElsewhere =
        priorSince &&
        !priorItem?.conversationId &&
        initialState.dismissed[candidate.id]?.version !== priorItem?.version &&
        !candidate.unanswered.some((m) => m.receivedAt === priorSince) &&
        candidateById.get(candidate.conversationId)?.unanswered.some((m) => m.receivedAt === priorSince)
      const waitingSince =
        priorItem && priorSince && !clearedSince && !previousClockBelongsElsewhere && !replyTo(priorItem, priorSince)
          ? priorSince
          : request.receivedAt

      const entry: StoredNeedsResponseEntry = {
        id: candidate.id,
        conversationId: candidate.conversationId,
        version: candidate.version,
        source: candidate.source,
        medium: candidate.medium,
        kind: candidate.kind,
        senderName: request.senderName,
        senderEmail: request.senderEmail,
        senderPhone: request.senderPhone,
        ...(candidate.contextLabel ? { contextLabel: candidate.contextLabel } : {}),
        summary: request.summary || candidate.summary,
        context,
        receivedAt: candidate.receivedAt,
        receivedLocal: candidate.receivedLocal,
        requestLocal: request.receivedLocal !== candidate.receivedLocal ? request.receivedLocal : undefined,
        ownerParticipated: candidate.ownerParticipated,
        ...(candidate.hasPriorHistory ? { hasPriorHistory: true } : {}),
        ...(candidate.resolvedBeeperName ? { resolvedBeeperName: true } : {}),
        target:
          admitted || priorItem?.version === candidate.version
            ? await resolveTarget(request.target, priorItem?.target)
            : request.target,
        savedPath: request.savedPath,
        waitingSince,
        screen: verdict ?? undefined,
      }
      const listedAt = priorItem && waitingSinceOf(priorItem) === waitingSince ? priorItem.listedAt : nowStr
      if (admitted) nextItems[candidate.id] = { ...entry, listedAt }
      else skipped[candidate.id] = entry
    }

    // 5. Commit updated state atomically while preserving any concurrent dismissals made during the scan.
    await withProcessLock(lockPath, async () => {
      const latest = await readStateSafely(statePath)
      const dismissed: NeedsResponseStateFile['dismissed'] = {}
      for (const [id, entry] of Object.entries(latest.dismissed)) {
        if (!recent(entry.dismissedAt)) continue
        const email = nextGmailCache[latest.items[id]?.conversationId ?? id]?.candidate
        if (email?.version === entry.version && email.unanswered?.at(-1)?.version !== entry.version) {
          entry.through = email.unanswered?.at(-1)?.version
        }
        dismissed[id] = entry
      }
      // A correction made while the model was answering wins for this exact version, even after a restart.
      const corrections = latest.corrections.filter((entry) => recent(entry.addedAt))
      for (const correction of corrections) {
        const entry = skipped[correction.id]
        if (entry?.version !== correction.version) continue
        nextItems[entry.id] = { ...entry, listedAt: latest.items[entry.id]?.listedAt ?? nowStr }
        delete skipped[entry.id]
      }
      // What this scan learned about waits that ended.
      const timezone = options.getTimezone()
      const dayOf = dayResolver()
      const earnedBefore = await readEarned(earnedPath)
      let earned = earnedBefore
      for (const prior of Object.values(initialState.items)) {
        const since = waitingSinceOf(prior)
        const reply = replyTo(prior, since)
        if (reply) {
          earned = creditListed(earned, {
            id: prior.id,
            conversationId: prior.conversationId,
            waitingSince: since,
            closedAt: reply,
            info: replyInfo(prior),
            how: 'replied',
            timezone,
            dayOf,
          })
          continue
        }
        const clearedByOwner = latest.dismissed[prior.id]?.version === prior.version
        const waitedMs = now.epochMilliseconds - Instant.from(since).epochMilliseconds
        if (!nextItems[prior.id] && !clearedByOwner && waitedMs >= expiryDays * 24 * 3_600_000) {
          earned = recordExpired(earned, { id: prior.id, waitingSince: since, expiredAt: nowStr, dayOf })
        }
      }
      for (const exchange of exchanges) {
        if (!exchange.direct) continue
        earned = creditQuickReply(earned, {
          id: exchange.id,
          lastInboundAt: exchange.lastInboundAt,
          repliedAt: exchange.repliedAt,
          timezone,
          dayOf,
        })
      }
      // A new inbound message ends the watch on the previous outgoing reply.
      earned = earned.map((entry) => {
        if (!entry.receipt?.waitingFor) return entry
        const incoming = candidateById.get(entry.conversationId ?? entry.id)
        if (
          !incoming ||
          Instant.from(incoming.receivedAt).epochMilliseconds <= Instant.from(entry.closedAt).epochMilliseconds
        )
          return entry
        return { ...entry, receipt: { ...entry.receipt, waitingFor: undefined } }
      })
      const days = await options.getDays?.()
      if (days) {
        const moonsBefore = await readMoons(moonsPath)
        const moons = countDays(moonsBefore, {
          today: todayFn().ymd,
          days,
          timezone,
          nowMs: now.epochMilliseconds,
          listed: Object.values(initialState.items).filter((entry) => eligible(entry, senderOf(entry, senderLookup))),
          dismissed: latest.dismissed,
          earned,
        })
        if (JSON.stringify(moons) !== JSON.stringify(moonsBefore)) await writeJson(moonsPath, moons, 2)
      }
      earned = pruneEarned(earned, now.epochMilliseconds)
      if (JSON.stringify(earned) !== JSON.stringify(earnedBefore)) await writeEarned(earned)

      await writeJson(
        statePath,
        {
          version: STATE_VERSION,
          lastScanAt: nowStr,
          items: nextItems,
          skipped,
          corrections,
          dismissed,
          screens: nextScreens,
          groupings,
          gmailThreads: nextGmailCache,
        } satisfies NeedsResponseStateFile,
        2,
      )
    })

    lastScanMs = now.epochMilliseconds
    if (replies && !errors.length)
      await replies
        .afterScan()
        .catch(() => errors.push('Automatic replies paused. Review the waiting requests in Today.'))
    return {
      scannedAt: nowStr,
      capturesFound: captureCandidates.length,
      gmailThreadsChecked,
      screened: screenedCount,
      active: Object.keys(nextItems).length,
      errors,
    }
  }

  const scan = async (): Promise<NeedsResponseScanReport> => {
    if (!activeScan) {
      activeScan = performScan().finally(() => {
        activeScan = null
      })
    }
    return activeScan
  }

  const clear = async (
    id: string,
    version: string,
    how: NeedsResponseClear,
    delivered?: { entry: StoredNeedsResponseEntry; receipt: ReplyReceipt },
  ) => {
    const state = await withProcessLock(lockPath, async () => {
      const current = await readStateSafely(statePath)
      const clearedAt = nowFn().toString()
      const entry = delivered?.entry ?? current.items[id]
      if (entry?.version !== version) return current
      if (!delivered && current.dismissed[id]?.version === version) return current
      const email = current.gmailThreads[entry.conversationId ?? id]?.candidate
      const through = email?.version === version ? email.unanswered?.at(-1)?.version : undefined
      if (current.items[id]?.version === version) {
        current.dismissed[id] = { version, dismissedAt: clearedAt, how, through, ...(delivered && { sent: true }) }
        await writeJson(statePath, current, 2)
      }
      if (how === 'responded') {
        await writeEarned(
          creditListed(await readEarned(earnedPath), {
            id,
            conversationId: entry.conversationId,
            waitingSince: waitingSinceOf(entry),
            closedAt: clearedAt,
            how: delivered ? 'replied' : 'checked',
            info: replyInfo(entry),
            receipt: delivered?.receipt,
            timezone: options.getTimezone(),
            dayOf: dayResolver(),
          }),
        )
      }
      return current
    })
    return listOf(state)
  }

  const dismiss = (id: string, version: string, how: NeedsResponseClear = 'dismissed') => clear(id, version, how)
  const undismiss = async (id: string) => {
    const state = await withProcessLock(lockPath, async () => {
      const current = await readStateSafely(statePath)
      if (current.dismissed[id]?.sent) return current
      delete current.dismissed[id]
      await writeJson(statePath, current, 2)
      const earned = await readEarned(earnedPath)
      const withoutTick = removeChecked(earned, id)
      if (withoutTick.length !== earned.length) await writeEarned(withoutTick)
      return current
    })
    return listOf(state)
  }

  const score = async () => summarizeEarned(await readEarned(earnedPath), { today: todayFn().ymd })

  const moon = async (day: string): Promise<DayMoon | null> => {
    const full = fullDays(await readMoons(moonsPath))
    const own = full.find((record) => record.day === day)
    if (!own) return null
    return { answered: own.answered, earlier: full.filter((record) => record.day < day).map((record) => record.day) }
  }

  const openInApp = async (id: string) => {
    const state = await readStateSafely(statePath)
    const entry = state.items[id]
    if (!entry || entry.target?.medium !== 'Beeper') {
      throw new Error('This conversation cannot be opened directly in Beeper.')
    }
    if (!options.openBeeper) {
      throw new Error('Beeper is not connected.')
    }
    await options.openBeeper(entry.target.chat)
  }

  const refreshIfStale = () => {
    if (activeScan) return
    if (nowFn().epochMilliseconds - lastScanMs < STALE_SCAN_MS) return
    void scan().catch(() => {})
  }

  const replies = options.createReplies?.({
    now: nowFn,
    activity: async () => (await viewOf(await readStateSafely(statePath))).records,
    pending: async () => {
      const state = await readStateSafely(statePath)
      // Search the notebook by the same resolved name shown on Today. Delivery stays pinned to the source IDs.
      return projectItems(state).map((item) => ({
        ...state.items[item.id],
        senderName: item.sender || state.items[item.id].senderName,
      }))
    },
    refresh: scan,
    delivered: async (entry, receipt) => {
      await clear(entry.id, entry.version, 'responded', { entry, receipt })
    },
  })
  return { list, missed, addMissed, scan, dismiss, undismiss, score, moon, openInApp, refreshIfStale, replies }
}
