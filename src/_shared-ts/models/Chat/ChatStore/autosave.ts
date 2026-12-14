/**
 * Crash insurance for a live chat session: after every completed turn the
 * host snapshots the whole session here, and every clean exit deletes the
 * snapshot again. A file that outlives its process is therefore a session
 * that died mid-conversation — a crash, a kill, a power cut — holding
 * everything up to the last completed turn.
 *
 * A snapshot is one file: a ChatDocument body with the context log as a
 * trailing comment, the shape a saved transcript had before its log got a
 * file of its own (logFile.ts). loadResumeSession reads it whole, so a lost
 * session can be continued instead of retyped. One difference from a saved
 * branch: a snapshot holds the WHOLE thread, parent turns included, with
 * the parent key beside them — a parent may not have a file yet when the
 * snapshot is written, and insurance must not depend on it. What a
 * snapshot never does is enrich: no titling, no tag/rel choosers, no
 * memory ops. Those are save-time decisions (save.ts); this is a dumb
 * serialization of state the session already holds, cheap enough to run
 * on every turn.
 *
 * Host-neutral like the rest of the store: hosts pass their state
 * directory in (the CLI passes DIR_STATE_AI_CHATS), and writes go through
 * a temp-file rename so a crash mid-write can't leave a truncated
 * snapshot where a whole one used to be.
 */

import { mkdir, rename, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { mergeRel } from '#lib/notebook/enrich/autoRel.ts'
import { exists, readDir, readTextFile, writeTextFile } from '#shared/fs/mod.ts'
import { type Attachment, mergeAttachments } from '#shared/models/Markdown/Document/attachment.ts'
import { relWithReasons } from '#shared/models/Markdown/Document/relationships.ts'
import { type PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { artifactRelEntries } from '../artifactRel.ts'
import { type ContextTurnLog, serializeContextLog } from '../document/ContextLog/mod.ts'
import ChatDocument, { type ChatParent, firstWordsSummary } from '../document/mod.ts'
import { chatStatistics } from '../document/statistics.ts'
import type { ConversationMessage } from '../type.d.ts'
import type { ResumeSession } from './mod.ts'
import type { ChatRecovery } from './recovery.ts'

/** Snapshots older than this are nobody's lost session anymore. */
const MAX_AGE_DAYS = 30

/**
 * Leading date + start time + a per-session discriminator, lexically
 * chronological. The terminal passes its pid — one process, one session;
 * a service hosting many threads passes the thread id.
 */
export function chatAutosaveFilename(startTime: PlainDateTime, session: number | string): string {
  return `${startTime.plainDate.ymd}_${startTime.time.replace(':', '-')}_${session}.md`
}

/** A snapshot on disk: where it is, when its session started, and whose it is. */
export interface ChatAutosaveRef {
  path: string
  startTime: PlainDateTime
  /** The discriminator the host passed: a pid for the terminal, a thread id for the service */
  session: string
}

const SNAPSHOT_NAME = /^(\d{4}-\d{2}-\d{2})_(\d{1,3})-(\d{2})_(.+)\.md$/

/** The name's three parts, or null for a file that is not a snapshot of ours. Extended hours read back as written. */
export function parseChatAutosaveFilename(name: string): { startTime: PlainDateTime; session: string } | null {
  const m = name.match(SNAPSHOT_NAME)
  if (!m) return null
  try {
    return { startTime: new PlainDateTime(`${m[1]} ${m[2]}:${m[3]}`), session: m[4] }
  } catch {
    return null
  }
}

/**
 * The snapshots in `dir`, oldest start first — the sessions that were live
 * when their host last ran. A service reads its own back at start so a
 * restart never loses a thread; the terminal's (a pid) are another host's.
 * A missing directory is an empty one.
 */
export async function listChatAutosaves(dir: string): Promise<ChatAutosaveRef[]> {
  if (!(await exists(dir))) return []
  const refs: ChatAutosaveRef[] = []
  for await (const entry of readDir(dir)) {
    if (!entry.isFile || entry.name.startsWith('.')) continue
    const parsed = parseChatAutosaveFilename(entry.name)
    if (parsed) refs.push({ path: path.join(dir, entry.name), ...parsed })
  }
  // `YYYY-MM-DD HH:MM` sorts as text, late hours included.
  return refs.sort((a, b) => a.startTime.toString().localeCompare(b.startTime.toString()))
}

/** Whether a snapshot's discriminator is a thread id rather than a terminal's pid. */
export function isThreadSnapshot(ref: ChatAutosaveRef): boolean {
  return !/^\d+$/.test(ref.session)
}

export interface ChatAutosaveInput {
  /** The full conversation so far, oldest first */
  turns: ConversationMessage[]
  /** Per-turn context log, including entries a resume carried forward */
  contextLog: ContextTurnLog[]
  /** The session being continued, or null for a chat that has no file yet */
  resume: ResumeSession | null
  /** Session start: stamps created: for a chat that has no file yet */
  startTime: PlainDateTime
  /** url → title for external artifacts the session's tools touched */
  externalFiles?: ReadonlyMap<string, string>
  /** Files the session's tools copied into the day's attachments */
  attachments?: readonly Attachment[]
  /** Durable approval keys the session holds (already seeded from any resume) */
  approvals?: readonly string[]
  /** The chat this one branched from, recorded so the snapshot reads back as a branch */
  parent?: ChatParent | null
  /** Runtime state needed to continue an active session after a restart. */
  recovery?: ChatRecovery
}

/**
 * Snapshot the session to `filePath`, replacing the previous snapshot.
 * The identity fields mirror what a save would write — a resumed session
 * keeps its file's summary, tags, rel, and created date — but nothing is
 * chosen here: fields the session doesn't already hold stay empty until a
 * real save fills them.
 */
export async function writeChatAutosave(filePath: string, input: ChatAutosaveInput): Promise<void> {
  const priorRel = input.resume && input.resume.rel.length > 0 ? input.resume.rel : undefined
  const priorTags = input.resume && input.resume.tags.length > 0 ? input.resume.tags : undefined

  const doc = ChatDocument.create({
    summary: input.resume?.summary || firstWordsSummary(input.turns),
    messages: input.turns,
    created: input.resume?.created ?? input.startTime.plainDate.ymd,
    // Turn stamps are notebook datetimes (`YYYY-MM-DD HH:MM`), so the
    // latest one's date is the last day this chat moved.
    updated: input.turns.at(-1)?.when?.slice(0, 10) ?? input.startTime.plainDate.ymd,
    rel: relWithReasons(
      mergeRel(priorRel, artifactRelEntries(input.externalFiles ?? new Map(), priorRel)),
      input.resume?.relationships,
    ),
    tags: priorTags,
    attachments: mergeAttachments(input.resume?.attachments, input.attachments),
    // Union with the file's own keys so a host that never wires approvals
    // snapshots a resumed session without erasing what the file recorded.
    approvals: [...new Set([...(input.resume?.approvals ?? []), ...(input.approvals ?? [])])],
    parent: input.parent ?? input.resume?.parent ?? null,
    summarySection: input.resume?.summarySection ?? null,
  })
  const parent = input.parent ?? input.resume?.parent
  const inherited = parent ? parent.turn * 2 : 0
  const ownLog = parent ? input.contextLog.filter((entry) => entry.turn > parent.turn) : input.contextLog
  const markdown =
    doc.toMarkdown() +
    serializeContextLog(input.contextLog, {
      statistics: chatStatistics(ownLog, Math.max(0, input.turns.length - inherited)),
      session: input.recovery,
    })

  // Atomic replace: a crash mid-write must never leave a truncated snapshot.
  await mkdir(path.dirname(filePath), { recursive: true })
  const tmpPath = tmpPathFor(filePath)
  await writeTextFile(tmpPath, markdown)
  await rename(tmpPath, filePath)
}

/**
 * What a chat sends ahead of its conversation: its rendered base prompt, its context prompt (the
 * day's calendar, prices and health, and its notebook documents), and the token ratio its notebook
 * budget was counted with. Kept beside the snapshot and written only when it changes, so a thread
 * brought back after a restart sends exactly what it sent before, and every provider's cache still
 * holds it. Rendering them again would change the clock, the day's figures and the documents' text.
 */
export interface ChatPrompt {
  system: string
  context: string
  tokenRatio: number
}

/** The prompt file beside a snapshot: `…_<thread>.prompt.json`, which the snapshot listing skips and the sweep reaps. */
export function chatPromptPath(snapshotPath: string): string {
  return snapshotPath.replace(/\.md$/, '') + '.prompt.json'
}

export async function writeChatPrompt(snapshotPath: string, prompt: ChatPrompt): Promise<void> {
  const filePath = chatPromptPath(snapshotPath)
  await mkdir(path.dirname(filePath), { recursive: true })
  const tmpPath = tmpPathFor(filePath)
  await writeTextFile(tmpPath, JSON.stringify({ version: 1, ...prompt }))
  await rename(tmpPath, filePath)
}

/** The prompt a thread sent before, or undefined when there is none or it cannot be read. */
export async function readChatPrompt(snapshotPath: string): Promise<ChatPrompt | undefined> {
  try {
    const raw = JSON.parse(await readTextFile(chatPromptPath(snapshotPath))) as Record<string, unknown>
    if (raw.version !== 1 || typeof raw.system !== 'string' || typeof raw.context !== 'string') return undefined
    if (typeof raw.tokenRatio !== 'number' || !(raw.tokenRatio > 0)) return undefined
    return { system: raw.system, context: raw.context, tokenRatio: raw.tokenRatio }
  } catch {
    return undefined
  }
}

/**
 * Drop the snapshot (and any temp file beside it) on a clean exit.
 * Best-effort by design: a clear that fails leaves a stale file for the
 * sweep to reap, and must never turn a finished session into an error.
 */
export async function clearChatAutosave(filePath: string): Promise<void> {
  try {
    await rm(tmpPathFor(filePath), { force: true })
    await rm(filePath, { force: true })
    await rm(tmpPathFor(chatPromptPath(filePath)), { force: true })
    await rm(chatPromptPath(filePath), { force: true })
  } catch {
    // Reaped by sweepChatAutosaves eventually.
  }
}

/**
 * Reap snapshots (and orphaned temp files) whose leading date is more
 * than `maxAgeDays` before `today` — leftovers of crashed sessions nobody
 * came back for. Files without a leading date aren't ours to touch.
 * Returns how many were removed; a missing directory is an empty one.
 */
export async function sweepChatAutosaves(dir: string, today: PlainDate, maxAgeDays = MAX_AGE_DAYS): Promise<number> {
  if (!(await exists(dir))) return 0
  const cutoff = today.addDays(-maxAgeDays).ymd

  let removed = 0
  for await (const entry of readDir(dir)) {
    if (!entry.isFile) continue
    const dated = entry.name.match(/^\.?(\d{4}-\d{2}-\d{2})_/)
    if (!dated || dated[1] >= cutoff) continue
    await rm(path.join(dir, entry.name), { force: true })
    removed++
  }
  return removed
}

/** The deterministic temp name a write renames from (`.name.md.tmp`, same dir). */
function tmpPathFor(filePath: string): string {
  return path.join(path.dirname(filePath), `.${path.basename(filePath)}.tmp`)
}
