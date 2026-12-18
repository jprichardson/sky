/**
 * Chat over HTTP — the browser's host for ChatSession.
 *
 * One session per thread id, kept in memory for the life of the service;
 * the session's own per-turn autosave is the crash insurance, exactly as
 * in the terminal. A message is a POST whose response is the turn's event
 * stream as server-sent events — the same ChatSessionEvent the terminal
 * renders, one per frame, named by its type — closed by a `turn` frame
 * carrying the turn report. Nothing here decides what a chat is; the
 * session does, and this host renders nothing.
 */

import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import { calendarDraftRefusal } from '#commands/lib/chat/calendarScheduling.ts'
import { type TrashReviewRow, validTrashSelection } from '#commands/lib/chat/gmailTrashBatch.ts'
import type { LiveChatAccess } from '#commands/lib/chat/liveChats.ts'
import type { CalendarSchedulerClient } from '#lib/calendarScheduler/client.ts'
import type { CalendarPreparedDraft } from '#lib/calendarScheduler/types.ts'
import type { LegalReviewStore } from '#lib/legalReview/store.ts'
import type { MadeObserver } from '#lib/made/observe.ts'
import type { MessageHost } from '#lib/messaging/send.ts'
import type { WritingDraftStore } from '#lib/writingVoice/drafts.ts'
import { WriterModelSchema, type WriterModel } from '#lib/writingVoice/types.ts'
import type { ModelProfile as ModelConfig, ResolvedModel } from '#shared/ai/models.ts'
import type { TokenUsage } from '#shared/ai/usage.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import type { RebuildReport } from '#shared/models/Chat/ChatContext/mod.ts'
import type { ApprovalDecision } from '#shared/models/Chat/ChatEngine/mod.ts'
import type ChatSession from '#shared/models/Chat/ChatSession/mod.ts'
import type {
  ChatMessageFiles,
  ChatSessionEvent,
  EndOptions,
  ModelProfile,
  TurnReport,
} from '#shared/models/Chat/ChatSession/mod.ts'
import { chatActivityDays, type ChatDayCount } from '#shared/models/Chat/ChatStore/dayActivity.ts'
import { listDayChats, type ResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import { branchDir } from '#shared/models/Chat/document/lineage.ts'
import type { ChatParent } from '#shared/models/Chat/document/mod.ts'
import type { ResumeState } from '#shared/models/Chat/document/resume.ts'
import { adjustmentInModelTokens } from '#shared/models/Chat/modelTokens.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import type { Attachment } from '#shared/models/Markdown/Document/attachment.ts'
import { thrownOutcome, TimingSpan } from '#shared/timing/mod.ts'
import { timingLine } from '#shared/timing/summary.ts'
import { chatFileError, MAX_CHAT_FILE_BYTES, MAX_CHAT_FILES, splitChatFiles } from '#universal/ai/chatFiles.ts'
import type { ChatPlan, QueuedChatInstruction } from '#universal/ai/chatPlan.ts'
import {
  effectiveEffort,
  effortLevels,
  isEffortOverride,
  type Effort,
  type EffortOverride,
} from '#universal/ai/effort.ts'
import { prettyModel } from '#universal/ai/modelName.ts'
import { epochMillisecondsNow, type PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../activity.ts'
import { explorerHref } from '../explorer/mod.ts'
import { profileLabel, PROVIDER_LABEL } from '../settings/mod.ts'
import type { BackgroundResultFiler, VoiceChatAccess, VoiceChatOpener } from '../voice/chatTools.ts'
import { branchPoints } from './branchPoint.ts'
import { recoverCalendarApprovals, restoreAnsweredApprovals, type ReviseCalendarApproval } from './calendarApproval.ts'
import { callSubject } from './callSubject.ts'
import { registerWritingDraftRoutes } from './drafts.ts'
import { createChatFileRoutes, readChatFiles, readUploadMarkups } from './files.ts'
import type { InterruptedTurn } from './interrupted.ts'
import { registerLegalReviewRoutes } from './legalReview.ts'
import { restoredModelPrefs } from './modelSettings.ts'
import { ChatPlanController } from './plan.ts'
import { registerReplyThreads, type ReplyThreadHost } from './replyThreads.ts'
import { registerSelectionStarts, type SelectionStartOptions } from './selection.ts'
import { sourceChatHref, type ChatSourceLinks } from './sourceLinks.ts'
import { timelineOf } from './timeline.ts'
import { toolFilePath } from './toolFilePath.ts'
import {
  chipSubject,
  inspectablePayload,
  recordToolExecution,
  restoreToolRuns,
  toolRunsFromMessages,
} from './toolRuns.ts'
import { fixedMessages, registerUnwind } from './unwind.ts'
import { isSpokenTurns, voiceConversation } from './voiceTranscript.ts'

/** What a thread is tuned with before its first message builds it. */
export interface ThreadPrefs {
  /** Model profile name */
  profile?: string
  effort?: EffortOverride
  /** Whether ending files the thread. Active threads always keep a temporary recovery snapshot. */
  saves?: boolean
  /** Once a message is accepted, inherited conversations keep the same model settings. */
  modelSettingsLocked?: boolean
  modelConfig?: ModelConfig
}

/** A tool call awaiting the person's go, as the page shows it. */
export interface ApprovalCard {
  toolName: string
  /** The call as the tool describes it — its own formatter's lines, or the input's fields */
  lines: string[]
  calendar?: CalendarPreparedDraft[]
  trash?: TrashReviewRow[]
  revision?: number
}

export interface PendingApproval extends ApprovalCard {
  id: string
}

/** A call the person answered — kept with the thread so the page can show what was allowed, and where. */
export interface AnsweredApproval extends PendingApproval {
  approved: boolean
  selected?: number[]
  /** The thread's turn count when answered — the card sits before the reply at that index */
  at: number
}

/**
 * Puts a tool call to the person and resolves with their answer — the
 * routes' half of the session's approval handler. The turn waits on it.
 */
type CardDecision = ApprovalDecision & { selected?: number[] }
export type AskApproval = (card: ApprovalCard, reviseCalendar?: ReviseCalendarApproval) => Promise<CardDecision>

/**
 * A tool's own words as it works, as the host hears them from the
 * command's output: where a run starts, each line it prints, how it ends —
 * and, once it has ended, one line on what it did.
 */
export type ToolOutputEvent =
  | { type: 'tool-started'; tool: string }
  | { type: 'tool-model'; tool: string; callId: string; model: WriterModel }
  | { type: 'tool-line'; tool: string; text: string; level: 'log' | 'error' }
  | { type: 'tool-finished'; tool: string; status: 'success' | 'fail' | 'error' }
  | { type: 'tool-summary'; tool: string; text: string }

/** One tool call at work, kept with the thread like the cards — the page shows it under the reply it belongs to. */
export interface ToolRun {
  callId?: string
  /** While Ghostwriter is running. Completed drafts carry the same identity in their result. */
  writerModel?: WriterModel
  /** An explicit retry applied the outstanding draft edit, including when the text already matched. */
  editRetried?: true
  input?: unknown
  output?: unknown
  error?: string
  phase?: 'preparing' | 'waiting' | 'running'
  /** The tool as the model calls it (`google_agent`) */
  tool: string
  /** The reply's turn index — the run sits with that reply */
  at: number
  /** Epoch milliseconds when the run started — the page counts the wait from it */
  started: number
  /** What the command printed, oldest first, colors stripped; the newest stay when the cap is hit */
  lines: string[]
  /** How it ended; null while it runs */
  status: 'success' | 'fail' | 'error' | null
  /** Epoch milliseconds when it ended — with `started`, how long it took, kept for a reload */
  finished?: number
  /** One line on what it did, from a small model once it ended — the label its output folds under. Absent until then, or when none came */
  summary?: string
  /** What the call was about — the query, the page, the mission — from the model's record of the call, once its step ends */
  subject?: string
  /** The Google account the call's result says it used — one address, or "2 accounts" for a listing over several */
  account?: string
}

/**
 * What a thread starts from when it does not start empty: a crash snapshot
 * read back, a saved chat opened to continue, or the turns a branch
 * inherits from the thread it left.
 */
export interface ThreadRestore {
  id: string
  plan?: unknown
  queued?: unknown
  deliveredInstructions?: unknown
  runs?: ToolRun[]
  answered?: AnsweredApproval[]
  prefs?: ThreadPrefs
  title?: string | null
  /** When the thread started; absent, it starts now — a fresh branch does */
  startTime?: PlainDateTime
  /** The conversation and context the thread begins with */
  state: ResumeState
  /** Files recorded by the active thread before a restart. */
  attachments?: Attachment[]
  /** A saved chat being continued: the session writes back to its file */
  resume?: ResumeSession
  /** A branch: the chat it left, and the turn it left after */
  parent?: ChatParent | null
  /** The live thread a branch left, when it is one */
  parentId?: string | null
  /** The message the thread was answering when the service went down — shown with the way to send it again, never given to the model */
  interrupted?: InterruptedTurn | null
}

/** Where a branch came from, as a thread carries it: the parent's file, the turn, the live thread when there is one, and its name. */
/** A branch filed beside a thread's file. */
export interface SavedBranch {
  /** The branch's file, relative to the notebook root */
  chat: string
  /** The turn it left after */
  turn: number
  title: string | null
  /** `HH:MM`, from its filename */
  time: string
}

export interface ThreadParent extends ChatParent {
  id: string | null
  /** The parent's name as the page shows it; null when nothing knows it */
  title: string | null
}

/**
 * Builds a session for a thread; the host's wiring of producers, tools,
 * prompt, and model. With `restore`, the session picks up that state and
 * starts where it did.
 */
export type ChatSessionFactory = (
  id: string,
  onEvent: (event: ChatSessionEvent | ToolOutputEvent) => void,
  prefs: ThreadPrefs,
  ask: AskApproval,
  restore?: ThreadRestore,
  /** The thread's recorded tool runs, read when a turn builds its tools: drafts nobody has saved yet live there. */
  runs?: () => readonly ToolRun[],
  plan?: ChatPlanController,
  liveChats?: LiveChatAccess,
) => Promise<ChatSession>

/** One model a thread may think with, as the picker lists it. */
export interface ModelChoice {
  /** Profile name — what a thread is set to */
  name: string
  /** `Claude Opus 5.5` */
  label: string
  /** `Anthropic` — the picker groups by it */
  provider: string
  /** The roles this profile holds — `Thinking`, `Quick`, … */
  roles: string[]
  /** Tokens the host serves in one request; absent when the model takes any budget */
  contextWindow?: number
  effort?: { default: Effort | null; levels: readonly Effort[] }
  /** Same model and non-effort options: built-in effort variants share one picker entry. */
  group?: string
  builtin?: boolean
}

/** How a thread is tuned: the model it thinks with, and what that model leaves for the notebook. */
export interface ThreadSettings {
  model: { current: string; default: string; choices: ModelChoice[] }
  /** Null means new chats inherit the preset. Older services omit this and edit shared effort. */
  defaultEffort: Effort | null
  effort?: EffortOverride
  modelSettingsLocked: boolean
  /** What the thread's model leaves for the notebook, in its tokens; zero when it reads none. Not a choice. */
  contextTokens: number
  /** How many documents the model sees as the context stands; null before any turn */
  kept: number | null
  /** Documents in the universe, shipped and cut alike; null before any turn */
  documents: number | null
  /** Whether ending files the thread; false keeps nothing of it */
  saves: boolean
}

/** The host's catalog and defaults behind the settings routes. */
export interface ChatSettingsHost {
  defaultModel: string
  defaultEffort?: Effort
  /** The reading budget a model gets, in its tokens: what its window leaves for the notebook. */
  readingBudget(contextWindow: number | undefined): number
  choices(): ModelChoice[]
  /** A choice as a session takes it; throws on a name it doesn't know */
  resolve(
    name: string,
    effort?: EffortOverride,
    config?: ModelConfig,
  ): {
    model: ResolvedModel
    profile: ModelProfile
    config?: ModelConfig
    contextWindow?: number
    /** The model's tokens per estimated one, learned from its calls — the session converts its budget by it */
    tokenRatio?: number
  }
  /**
   * The profile a model id answers to, for a turn read back from a log —
   * the thread's current profile when it is that model, else the first
   * profile on it; undefined when no profile has it.
   */
  profileFor?(model: string, current: string): string | undefined
  /** The model's tokens per estimated one for a profile, or a thread's own configuration — a session reads by it, and a saved budget's estimate converts back by it */
  tokenRatio?(profile: string, config?: ModelConfig): number
}

export interface ChatRoutesOptions {
  calendarClient?: Pick<CalendarSchedulerClient, 'approval'>
  sourceLinks?: ChatSourceLinks
  selectionStarts?: SelectionStartOptions
  writingDrafts?: WritingDraftStore
  sending?: MessageHost
  legalReviews?: LegalReviewStore
  createSession: ChatSessionFactory
  /** The console reader's attachment directory; uploads and their permanent download links use it too. */
  attachmentsRoot?: string
  /**
   * Where a thread's temporary recovery snapshot lives.
   */
  snapshotPath?: (id: string, startTime: PlainDateTime) => string
  /**
   * Names a thread from its first message, alongside the reply. A failed
   * attempt can retry with the first exchange; saved titles stay fixed.
   */
  title?: (turns: ConversationMessage[]) => Promise<string | undefined>
  /**
   * How often a turn's stream carries a heartbeat frame while nothing else
   * is said — the page reads silence past it as a lost connection. Ten
   * seconds unless set.
   */
  heartbeatMs?: number
  /**
   * The threads that were live when the service last ran, from their crash
   * snapshots, oldest start first. Read once at start so a restart never
   * loses a thread: every snapshot becomes a thread again, its conversation
   * on the page at once and its context restored at its next message.
   */
  snapshots?: () => Promise<ThreadRestore[]>
  /**
   * A saved chat, by its path relative to the notebook root, as a thread to
   * continue: the session that writes back to it, and when it started.
   * Null for a path that is not a saved chat. Absent, saved chats cannot be
   * opened as threads.
   */
  openSaved?: (chat: string) => Promise<{ resume: ResumeSession; startTime: PlainDateTime } | null>
  /** The models to choose from and the budget's default — absent, a thread cannot be tuned */
  settings?: ChatSettingsHost
  /** Hears each message before the turn runs — a pasted file reference is a go for that file */
  onMessage?: (id: string, message: string) => void
  /** Hears each tool run as it starts and ends — Sky Made keeps what a run made, with the words that asked for it */
  made?: MadeObserver
  /** How a thread files when the client ends it — the host's saving policy */
  endDefaults?: Omit<EndOptions, 'save'>
  /** Notebook time root — the day view lists the day's saved chats from it */
  timeDir: string
  /**
   * Where saved chats keep their logs, under Sky's state. A saved reply
   * thread's statistics are read from there; absent, only a log the
   * transcript itself carries is read.
   */
  chatLogDir?: string
  /** me/about.md — the day view tells the owner's threads from archival ones by it */
  aboutMePath?: string
}

/**
 * What a thread is doing, as the day view shows it. `reading` covers the
 * whole gather; `thinking` is the gap before the first token, which is the
 * longest silence a turn has; `waiting` is a tool call held for the
 * person's go; `done` and `failed` describe the last turn.
 */
export type ThreadState = 'new' | 'reading' | 'thinking' | 'streaming' | 'waiting' | 'done' | 'failed' | 'saving'

/** A thread as the day lists it: enough to show a row, never the transcript. */
export interface ThreadSummary {
  id: string
  /** The generated subject, else the full first message; null before any */
  title: string | null
  state: ThreadState
  /** The reply so far while streaming, the last reply when done, the error when failed */
  line: string | null
  /** Notebook time of the last message, `HH:MM`; null before any */
  when: string | null
  /** The day the thread started, `YYYY-MM-DD` — the day it belongs to and files under */
  day: string
  activity: Record<string, ChatDayCount>
  turns: number
  busy: boolean
  /** False for a thread that will not be kept — the list says so */
  saves: boolean
  /** The chat this thread branched from; null for one that began on its own */
  parent: ThreadParent | null
  /** Messages at the head of the thread that are its parent's */
  inherited: number
  /** The saved chat this thread continues, relative to the notebook root; null for one with no file yet */
  saved: string | null
}

/** What travels the turn's stream: the session's events, and what the routes add around them — approvals and tool runs. */
type WireEvent =
  | ChatSessionEvent
  | { type: 'plan'; plan: ChatPlan | null; queued: QueuedChatInstruction[] }
  | { type: 'tool-updated'; run: ToolRun }
  | { type: 'approval-request'; approval: PendingApproval }
  | { type: 'approval-answered'; id: string; approved: boolean; at: number; selected?: number[] }
  | { type: 'tool-call'; toolName: string; input: unknown; subject?: string }
  | { type: 'tool-started'; run: ToolRun }
  | { type: 'tool-line'; tool: string; at: number; text: string; level: 'log' | 'error' }
  | { type: 'tool-finished'; tool: string; at: number; status: 'success' | 'fail' | 'error'; finished: number }
  | { type: 'tool-summary'; tool: string; at: number; text: string }
  | { type: 'title'; title: string }

export interface Thread {
  session: ChatSession
  plan: ChatPlanController
  /** The generated subject; null until the thread has been named */
  title: string | null
  /** Prevent overlapping title requests while the reply or another message finishes. */
  naming: boolean
  /** The chat this thread branched from, with the live thread it left when there is one */
  parent: ThreadParent | null
  started: boolean
  /** One turn at a time; instructions for a live plan can wait for the next turn. */
  busy: boolean
  /** Where the running turn's events go; null between turns */
  sink: ((event: WireEvent) => void) | null
  /** Tool calls held for the person's go, by approval id */
  pending: Map<
    string,
    PendingApproval & {
      resolve: (decision: CardDecision) => void
      reviseCalendar?: ReviseCalendarApproval
      replacementInput?: Record<string, unknown>
      revising?: boolean
    }
  >
  /** The calls answered so far, oldest first */
  answered: AnsweredApproval[]
  /** Lazy legacy recovery avoids calling the service's calendar API while it is still starting. */
  recoverCalendar?: () => Promise<void>
  /** Every tool run so far, oldest first — the running one is the last without a status */
  runs: ToolRun[]
  /** The query set currently being gathered, before its context log entry exists. */
  liveQueries: { turn: number; queries: string[] } | null
  /** Whether ending files the thread; both choices retain recovery while active. */
  saves: boolean
  /** Each reply's token counts and the profile that answered, by the reply's turn index */
  usage: Map<number, TokenUsage & { model: string; modelLabel?: string; effort?: Effort }>
  timings: Map<number, string>
  /** The message the service was answering when it went down, until the person sends again */
  interrupted: InterruptedTurn | null
  state: ThreadState
  /** The reply as it streams, for the list's last line */
  partial: string
  /** A tick from a monotonic counter — ordering the list only, never a time */
  updatedAt: number
  /** The last rebuild's full report — the per-document records the wire leaves out */
  context: RebuildReport | null
  /** Model profile name the thread thinks with */
  profile: string
  effort?: EffortOverride
  modelSettingsLocked?: boolean
  modelConfig?: ModelConfig
}

const LINE_CHARS = 140
/** How long a branch waits for the titler to name the family before the first words stand in. */
const NAMING_PATIENCE_MS = 4000
/** Lines kept per tool run — a mission narrates for an hour; the newest lines are the ones that matter */
const RUN_LINES = 400
const MODEL_SETTINGS_LOCKED =
  'Model and effort are fixed after the first message, including in branches. Start a new chat to use different settings.'

/** A thread reads what its model holds: the budget follows the model, and is nobody's choice. */
function applyModel(
  session: ChatSession,
  chosen: ReturnType<ChatSettingsHost['resolve']>,
  host: ChatSettingsHost,
): void {
  session.setModel(chosen.model, chosen.profile, chosen.tokenRatio)
  const budget = host.readingBudget(chosen.contextWindow)
  if (session.contextTokens !== budget) session.setContextTokens(budget)
}

function head(text: string, chars = LINE_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > chars ? `${flat.slice(0, chars - 1)}…` : flat
}

/** Keep the full opening message as a fallback so a subject near its end survives. */
function threadTitle(turns: ConversationMessage[]): string | null {
  const first = turns.find((t) => t.role === 'user')
  if (!first) return null
  const { text, files } = splitChatFiles(first.content)
  const words = (text || files.map((file) => file.name).join(', ')).replace(/\s+/g, ' ').trim()
  return words || null
}

/** The state a session event puts its thread in, if any. */
function stateAfter(event: ChatSessionEvent): ThreadState | null {
  switch (event.type) {
    case 'context-gathering':
    case 'queries-changed':
      return 'reading'
    case 'model-start':
      return 'thinking'
    case 'text-delta':
      return 'streaming'
    case 'enriching':
      return 'saving'
    default:
      return null
  }
}

/** The tool run under way, if any. */
function runningOf(thread: Thread): ToolRun | undefined {
  return thread.runs.findLast((run) => run.status === null)
}

/**
 * Keep a tool's output with the thread and shape it for the wire. A line
 * from a tool nobody announced starts its run — a host without boundaries
 * still gets its lines shown.
 */
function recordToolOutput(thread: Thread, event: ToolOutputEvent): WireEvent | null {
  const at = thread.session.turns.length
  const open = thread.runs.findLast((run) => run.tool === event.tool && run.status === null)
  switch (event.type) {
    case 'tool-model': {
      const run = thread.runs.findLast(
        (entry) => entry.callId === event.callId && entry.tool === event.tool && entry.status === null,
      )
      if (!run) return null
      run.writerModel = event.model
      return { type: 'tool-updated', run }
    }
    case 'tool-started': {
      if (open) return null
      // A call that asked first was recorded before it ran: that record becomes the run.
      const record = thread.runs.findLast(
        (run) => !run.callId && run.tool === event.tool && run.at === at && run.lines.length === 0,
      )
      if (record) {
        record.status = null
        record.started = epochMillisecondsNow()
        return { type: 'tool-started', run: record }
      }
      const run: ToolRun = { tool: event.tool, at, started: epochMillisecondsNow(), lines: [], status: null }
      thread.runs.push(run)
      return { type: 'tool-started', run }
    }
    case 'tool-line': {
      let run = open
      if (!run) {
        run = { tool: event.tool, at, started: epochMillisecondsNow(), lines: [], status: null }
        thread.runs.push(run)
        thread.sink?.({ type: 'tool-started', run })
      }
      if (run.lines.length >= RUN_LINES) run.lines.shift()
      run.lines.push(event.text)
      return { type: 'tool-line', tool: run.tool, at: run.at, text: event.text, level: event.level }
    }
    case 'tool-finished': {
      if (!open) return null
      // Command activity can finish before its enclosing tool returns. The engine owns that lifecycle.
      if (open.callId) return null
      open.status = event.status
      open.finished = epochMillisecondsNow()
      return { type: 'tool-finished', tool: open.tool, at: open.at, status: event.status, finished: open.finished }
    }
    case 'tool-summary': {
      // The line comes after the run ended: it labels the newest ended run of that tool still without one.
      const ended = thread.runs.findLast(
        (run) => run.tool === event.tool && run.status !== null && run.summary === undefined,
      )
      if (!ended) return null
      ended.summary = event.text
      return { type: 'tool-summary', tool: ended.tool, at: ended.at, text: event.text }
    }
  }
}

/**
 * The model's record of a call, as its step ends — after the tool ran, or
 * before it when the call waits on a go. What the call was about lands on
 * the run that spoke for it; a tool that ran without a word (a web search)
 * gets a run for the record alone, so the page can name the call and a
 * reload still shows it. Returns the subject the run ends up with: a run
 * that already ended and named its account keeps the subject settled then.
 */
function recordToolCall(
  thread: Thread,
  tool: string,
  subject: string | undefined,
  input?: unknown,
  callId?: string,
): string | undefined {
  const at = thread.session.turns.length
  const run =
    (callId ? thread.runs.find((r) => r.callId === callId) : undefined) ??
    thread.runs.findLast((r) => !r.callId && r.tool === tool && r.at === at && r.subject === undefined)
  if (run) {
    run.input = inspectablePayload(input)
    if (run.account) run.subject = chipSubject(run.input, run.account)
    else if (subject) run.subject = subject
    run.callId = callId ?? run.callId
    return run.subject
  }
  thread.runs.push({
    tool,
    at,
    started: epochMillisecondsNow(),
    lines: [],
    status: 'success',
    subject,
    input: inspectablePayload(input),
    callId,
  })
  return subject
}

function summarize(id: string, thread: Thread, baseDir: string): ThreadSummary {
  const { session, state } = thread
  const lastReply = [...session.turns].reverse().find((t) => t.role === 'assistant')
  const running = thread.busy ? runningOf(thread) : undefined
  let line: string | null = null
  if (state === 'streaming') line = head(thread.partial)
  else if (state === 'waiting') line = 'needs your go'
  else if (running && running.lines.length > 0) line = head(running.lines.at(-1) ?? '')
  else if (state === 'done' && lastReply) line = head(lastReply.content)
  else if (state === 'failed') line = thread.partial || null
  return {
    id,
    // A branch goes by its own first words, never its parent's.
    title: titleOf(thread),
    state,
    line,
    when: (session.turns.at(-1)?.when ?? thread.interrupted?.when ?? undefined)?.slice(11) ?? null,
    day: session.startTime.plainDate.ymd,
    activity: chatActivityDays(session.turns.slice(session.inherited)),
    turns: session.turns.length,
    busy: thread.busy,
    saves: thread.saves,
    parent: thread.parent,
    inherited: session.inherited,
    saved: savedOf(thread, baseDir),
  }
}

/** The file a thread writes back to, relative to the notebook root; null before it has one. */
function savedOf(thread: Thread, baseDir: string): string | null {
  const file = thread.session.resume?.filePath
  return file ? path.relative(baseDir, file) : null
}

/**
 * The branches filed beside a thread's file, each with the turn it left
 * after, earliest turn first. A thread with no file has none: a branch
 * files its parent before it files itself.
 */
async function savedBranchesOf(saved: string | null, baseDir: string): Promise<SavedBranch[]> {
  if (!saved) return []
  const rows = await listDayChats(branchDir(path.join(baseDir, saved))).catch(() => [])
  return rows
    .filter((row) => row.parent?.chat === saved && row.parent.kind !== 'thread')
    .map((row) => ({
      chat: path.relative(baseDir, row.path),
      turn: row.parent!.turn,
      title: row.summary || null,
      time: row.time,
    }))
    .sort((a, b) => a.turn - b.turn || a.time.localeCompare(b.time))
}

function wireRun(run: ToolRun, baseDir: string, attachmentsRoot?: string) {
  if (run.tool === 'me_voice' && run.output && typeof run.output === 'object' && 'agentModel' in run.output) {
    return { ...run, writerModel: WriterModelSchema.safeParse(run.output.agentModel).data }
  }
  const filePath = toolFilePath(run.tool, run.input, run.output, baseDir, attachmentsRoot)
  return filePath ? { ...run, filePath } : run
}

/**
 * The wire form of an event. A context rebuild is the one event that is
 * not sent whole: its rendered markdown is the entire context (hundreds of
 * kilobytes), and its per-document records ran to 300 KB on a real first
 * turn — the counts are what a client shows, so the counts are what
 * travel. The records join the wire when a client renders a changelog.
 */
function wireEvent(event: WireEvent, baseDir: string, attachmentsRoot?: string): unknown {
  if (event.type === 'tool-updated' || event.type === 'tool-started')
    return { ...event, run: wireRun(event.run, baseDir, attachmentsRoot) }
  if (event.type === 'tool-call')
    return { ...event, filePath: toolFilePath(event.toolName, event.input, undefined, baseDir, attachmentsRoot) }
  if (event.type !== 'context-rebuilt') return event
  const { turn, recorded, collectionSize, stats } = event.report
  return { type: event.type, report: { turn, recorded, collectionSize, stats } }
}

/** The turn report without its context rebuild, which already went out as its own frame. */
function wireTurn(turn: TurnReport): unknown {
  const { context, ...rest } = turn
  return { ...rest, timingText: turn.timing ? timingLine(turn.timing) : undefined, context: { errors: context.errors } }
}

/** A turn's stream says something at least this often, so the page can tell a thinking model from a dead connection. */
const HEARTBEAT_MS = 10_000

/** What a restored thread says in the list when the service went down answering it */
const INTERRUPTED_LINE = 'sky restarted while replying — send it again'

/** The generated subject, else the first own message or the message a restart took. */
function titleOf(thread: Thread): string | null {
  return (
    thread.title ??
    threadTitle(thread.session.turns.slice(thread.session.inherited)) ??
    (thread.interrupted ? threadTitle([{ role: 'user', content: thread.interrupted.message }]) : null)
  )
}

export function createChatRoutes(
  options: ChatRoutesOptions,
): Hono & { openVoice: VoiceChatOpener; fileBackgroundResult: BackgroundResultFiler; liveChats: LiveChatAccess } {
  const threads = new Map<string, Thread>()
  const liveChats = (exclude?: string) =>
    [...threads.entries()]
      .filter(([id]) => id !== exclude)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .map(([id, thread]) => ({
        id,
        title: titleOf(thread),
        source: sourceChatHref(id),
        busy: thread.busy,
        inherited: thread.session.inherited,
        turns: thread.session.turns,
      }))
  // Parent keys are written relative to the notebook root, the time directory's parent.
  const baseDir = path.dirname(options.timeDir)
  const opening = new Map<string, Promise<Thread>>()
  // Reserve a turn before awaiting restoration or construction, including its settings.
  const accepting = new Set<string>()
  const voicePositions = new Map<string, number>()
  const draining = new Set<string>()
  const activeTurns = new Map<string, AbortController>()
  // Tuning chosen before a thread's first message — applied when it is built.
  const pending = new Map<string, ThreadPrefs>()
  const app = new Hono()
  registerSelectionStarts(app, options.selectionStarts)
  if (options.attachmentsRoot) app.route('/files', createChatFileRoutes(options.attachmentsRoot))
  app.use('/:id/messages', bodyLimit({ maxSize: MAX_CHAT_FILE_BYTES + 1024 * 1024 }))
  // Two threads can move within one millisecond; a counter keeps "newest
  // activity first" true where a clock would tie.
  let tick = 0

  // A thread exists from its first message — or from the snapshot it left
  // behind. Two first messages racing for the same id share one session
  // rather than each building their own.
  const open = (id: string, restore?: ThreadRestore): Promise<Thread> => {
    const existing = threads.get(id)
    if (existing) return Promise.resolve(existing)
    let building = opening.get(id)
    if (!building) {
      const prefs = restoredModelPrefs(pending.get(id) ?? restore?.prefs ?? {}, restore, options.settings)
      const plan = new ChatPlanController({
        // Fresh branches have a seed, not a resume. A saved reply thread resumes its own host record.
        plan: restore?.plan !== undefined ? restore.plan : restore?.resume?.recovery?.host?.plan,
        queue: restore?.queued ?? restore?.resume?.recovery?.host?.queued,
        delivered: restore?.deliveredInstructions ?? restore?.resume?.recovery?.host?.deliveredInstructions,
        runs: () => threads.get(id)?.runs ?? [],
        at: () => voicePositions.get(id) ?? threads.get(id)?.session.turns.length ?? 0,
        changed: async () => {
          const thread = threads.get(id)
          if (!thread) return
          if (plan.plan?.attention) thread.state = 'waiting'
          else if (thread.busy && !thread.pending.size && thread.state === 'waiting') thread.state = 'thinking'
          thread.updatedAt = ++tick
          await thread.session.snapshot()
          thread.sink?.({ type: 'plan', plan: plan.plan, queued: plan.queue })
        },
      })
      // A tool call held for the person: the card goes down the stream (and
      // waits on the thread for a page that opens later); the answer route
      // resolves it. The turn waits meanwhile.
      const ask: AskApproval = (card, reviseCalendar) =>
        new Promise((resolve) => {
          const thread = threads.get(id)
          if (!thread) {
            resolve({ approved: false, reason: 'The thread is gone. Do not request this tool again.' })
            return
          }
          if (!thread.busy || activeTurns.get(id)?.signal.aborted) {
            resolve({ approved: false, reason: 'The response was stopped.' })
            return
          }
          if (thread.session.research?.wrapping) {
            resolve({ approved: false, reason: 'The user asked Sky to wrap up without more tools.' })
            return
          }
          const refused =
            card.calendar &&
            calendarDraftRefusal(
              thread.runs,
              card.calendar.map((draft) => draft.id),
              thread.session.turns.length,
            )
          if (refused) {
            resolve({ approved: false, reason: refused })
            return
          }
          const approval: PendingApproval = { id: crypto.randomUUID(), ...card }
          thread.pending.set(approval.id, { ...approval, resolve, reviseCalendar })
          thread.state = 'waiting'
          thread.updatedAt = ++tick
          thread.sink?.({ type: 'approval-request', approval })
        })
      // The session this build makes: a session the chat has since replaced (a rewind) changes nothing here,
      // though work it started, like research a voice call left running, may still report.
      let owner: unknown
      building = options
        .createSession(
          id,
          (event) => {
            const thread = threads.get(id)
            if (!thread || (owner !== undefined && thread.session !== owner)) return
            if (event.type === 'tool-execution-start' || event.type === 'tool-execution-end') {
              const run = recordToolExecution(thread.runs, voicePositions.get(id) ?? thread.session.turns.length, event)
              void options.made?.(id, run, thread.session.turns)
              thread.updatedAt = ++tick
              thread.sink?.({ type: 'tool-updated', run })
              void thread.session.snapshot()
              return
            }
            if (
              event.type === 'tool-started' ||
              event.type === 'tool-model' ||
              event.type === 'tool-line' ||
              event.type === 'tool-finished' ||
              event.type === 'tool-summary'
            ) {
              const wire = recordToolOutput(thread, event)
              thread.updatedAt = ++tick
              if (wire) thread.sink?.(wire)
              return
            }
            if (event.type === 'tool-call') {
              const subject = recordToolCall(
                thread,
                event.toolName,
                callSubject(inspectablePayload(event.input)),
                event.input,
                event.toolCallId,
              )
              thread.updatedAt = ++tick
              thread.sink?.({ ...event, input: inspectablePayload(event.input), subject })
              return
            }
            const next = stateAfter(event)
            if (next) thread.state = next
            if (event.type === 'model-start') thread.partial = ''
            if (event.type === 'text-delta') thread.partial += event.text
            if (event.type === 'context-rebuilt') thread.context = event.report
            if (event.type === 'context-queries') thread.liveQueries = { turn: event.turn, queries: event.queries }
            thread.updatedAt = ++tick
            thread.sink?.(event)
          },
          prefs,
          ask,
          restore,
          () => threads.get(id)?.runs ?? [],
          plan,
          () => liveChats(id),
        )
        .then((session) => {
          owner = session
          const chosen = options.settings?.resolve(
            prefs.profile ?? options.settings.defaultModel,
            prefs.effort,
            prefs.modelConfig,
          )
          if (chosen) applyModel(session, chosen, options.settings!)
          if (restore?.title) session.pinTitle(restore.title)
          const thread: Thread = {
            session,
            plan,
            // A continued chat goes by its saved title from the start.
            title: restore?.title ?? (restore?.resume?.summary || null),
            naming: false,
            parent: restore?.parent
              ? {
                  ...restore.parent,
                  id: restore.parentId ?? null,
                  title: (restore.parentId ? threads.get(restore.parentId)?.title : null) ?? null,
                }
              : null,
            started: false,
            busy: false,
            sink: null,
            pending: new Map(),
            answered: restore?.answered ?? restoreAnsweredApprovals(restore?.resume?.recovery?.host?.answered) ?? [],
            runs:
              restore?.runs ??
              restoreToolRuns(restore?.resume?.recovery?.host?.runs) ??
              toolRunsFromMessages(restore?.state.modelMessages),
            liveQueries: null,
            usage: new Map(),
            timings: new Map(),
            interrupted: restore?.interrupted ?? null,
            // Kept unless told otherwise before the first message.
            saves: prefs.saves ?? true,
            // A restored thread's last turn is complete — unless the service went
            // down answering it, which the thread says until the person sends again.
            state: restore?.interrupted || session.turns.at(-1)?.error ? 'failed' : restore ? 'done' : 'new',
            partial: restore?.interrupted ? INTERRUPTED_LINE : (session.turns.at(-1)?.error ?? ''),
            updatedAt: ++tick,
            context: null,
            profile: prefs.profile ?? options.settings?.defaultModel ?? '',
            effort: prefs.effort ?? 'default',
            modelSettingsLocked:
              prefs.modelSettingsLocked === true || session.turns.length > 0 || !!restore?.interrupted,
            modelConfig: chosen?.config ? structuredClone(chosen.config) : prefs.modelConfig,
          }
          // A thread read back from a snapshot or a saved chat carries each
          // turn's token counts and timing in its context log; the reply they
          // belong to is the assistant message that closed that turn.
          if (restore) {
            // The state's own log: the session takes it up at its first message, so it is not on the session yet.
            for (const entry of restore.state.contextLog) {
              const at = entry.turn * 2 - 1
              if (at < 0 || at >= session.turns.length) continue
              if (entry.usage) {
                const ran = entry.settings
                const model = (ran && options.settings?.profileFor?.(ran.model, thread.profile)) || thread.profile
                thread.usage.set(at, {
                  ...entry.usage,
                  model: ran?.preset ?? model,
                  modelLabel: ran ? prettyModel(ran.model) : undefined,
                  effort: ran?.effort,
                })
              }
              if (entry.timing) thread.timings.set(at, timingLine(entry.timing))
            }
          }
          threads.set(id, thread)
          if (restore && options.calendarClient) {
            let recovery: Promise<void> | undefined
            thread.recoverCalendar = () =>
              (recovery ??= recoverCalendarApprovals(thread.runs, options.calendarClient!, thread.answered).then(
                (cards) => {
                  thread.answered.push(...cards)
                  thread.recoverCalendar = undefined
                },
              ))
          }
          session.snapshotOnSend = true
          session.snapshotHostState = () => ({
            saves: thread.saves,
            profile: thread.profile,
            effort: thread.effort,
            modelSettingsLocked: thread.modelSettingsLocked,
            modelConfig: thread.modelConfig,
            title: thread.title,
            parentId: thread.parent?.id ?? null,
            saved: savedOf(thread, baseDir),
            runs: thread.runs,
            answered: thread.answered,
            plan: plan.plan,
            queued: plan.queue,
            deliveredInstructions: plan.delivered,
          })
          pending.delete(id)
          return thread
        })
        .finally(() => opening.delete(id))
      opening.set(id, building)
    }
    return building
  }

  const snapshotThread = async (thread: Thread) => {
    const release = hold('chat recovery')
    try {
      await thread.session.snapshot()
    } finally {
      release()
    }
  }

  // Name the opening question while context and the reply are being prepared.
  // A branch uses its own question; a failed attempt can retry with the reply.
  const name = (id: string, thread: Thread, message?: string) => {
    const from = thread.session.inherited
    const turns = thread.session.turns.slice(from, from + 2)
    const openingMessage = message ?? thread.interrupted?.message
    if (turns.length === 0 && openingMessage) turns.push({ role: 'user', content: openingMessage })
    if (!options.title || thread.title !== null || thread.naming || turns.length === 0) return
    thread.naming = true
    void Promise.resolve()
      .then(() => runWithUsageSource('ai:chat', () => options.title!(turns)))
      .then(async (named) => {
        const title = named?.trim()
        if (!title || threads.get(id) !== thread || thread.title !== null) return
        thread.title = title
        thread.updatedAt = ++tick
        thread.sink?.({ type: 'title', title })
        if (thread.state !== 'saving') await snapshotThread(thread)
      })
      .catch(() => {})
      .finally(() => {
        thread.naming = false
      })
  }

  // The threads the last run left behind come back first, in start order,
  // so the newest ends up newest in the list. A snapshot that will not
  // build is skipped, never fatal — the rest of the day must still open.
  const restored = (async () => {
    if (!options.snapshots) return
    let refs: ThreadRestore[]
    try {
      refs = await options.snapshots()
    } catch {
      return
    }
    for (const ref of refs) {
      if (threads.has(ref.id)) continue
      try {
        const thread = await open(ref.id, ref)
        name(ref.id, thread)
      } catch {
        // Left where it is for a later run to try again.
      }
    }
  })()

  const replyHost: ReplyThreadHost = {
    threads,
    baseDir,
    options,
    ready: restored,
    open,
    changed: (thread) => {
      thread.updatedAt = ++tick
    },
  }
  const openingReply = registerReplyThreads(app, replyHost)
  registerUnwind(app, { ...replyHost, accepting, pending })

  // The window the host serves for a profile, as the picker lists it; undefined takes any budget.
  const windowOf = (host: ChatSettingsHost, profile: string) =>
    host.choices().find((choice) => choice.name === profile)?.contextWindow

  // A thread's tuning: the live thread's own, else what was chosen for it, else the host's defaults.
  const settingsOf = (id: string): ThreadSettings | null => {
    const host = options.settings
    if (!host) return null
    const thread = threads.get(id)
    const prefs = pending.get(id)
    const { defaultModel, defaultEffort } = host
    const current = thread?.profile ?? prefs?.profile ?? defaultModel
    const config = thread?.modelConfig ?? prefs?.modelConfig
    const choices = host.choices()
    const fixedChoice: ModelChoice | undefined = config
      ? {
          ...choices.find((choice) => choice.name === current),
          name: current,
          label: profileLabel(config),
          provider: PROVIDER_LABEL[config.provider] ?? config.provider,
          roles: [],
          contextWindow: config.contextWindow,
          effort: { default: effectiveEffort(config), levels: effortLevels(config) },
        }
      : undefined
    return {
      model: {
        current,
        default: defaultModel,
        choices: fixedChoice ? [fixedChoice, ...choices.filter((choice) => choice.name !== current)] : choices,
      },
      defaultEffort: defaultEffort ?? null,
      effort: thread?.effort ?? prefs?.effort ?? (current === defaultModel ? defaultEffort : undefined) ?? 'default',
      modelSettingsLocked: thread?.modelSettingsLocked ?? prefs?.modelSettingsLocked ?? false,
      contextTokens:
        thread?.session.contextTokens ?? host.readingBudget(config?.contextWindow ?? windowOf(host, current)),
      kept: thread ? keptOf(thread) : null,
      documents: thread?.context?.collectionSize ?? null,
      saves: thread?.saves ?? prefs?.saves ?? true,
    }
  }

  const modelSettingsConflict = (id: string, change: ThreadPrefs): boolean => {
    const current = settingsOf(id)
    return !!(
      current?.modelSettingsLocked &&
      ((change.profile !== undefined && change.profile !== current.model.current) ||
        (change.effort !== undefined && change.effort !== current.effort))
    )
  }

  // A pin or a drop reassembles between turns without a log
  // entry, so the latest assembly answers before the log does.
  const keptOf = (thread: Thread): number | null => thread.context?.stats?.kept ?? thread.session.kept

  const drain = (id: string) => {
    const thread = threads.get(id)
    const next = thread?.plan.nextInstruction
    if (!thread || !next || thread.busy || accepting.has(id) || draining.has(id)) return
    draining.add(id)
    // Same acceptance and execution path as a posted message, with its stream consumed by the host.
    // Closing the web page has no bearing on delivering an accepted instruction.
    void Promise.resolve(
      app.request(`/${encodeURIComponent(id)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: next.message,
          queuedId: next.id,
          profile: thread.profile,
          effort: thread.effort,
          saves: thread.saves,
          continuing: true,
        }),
      }),
    )
      .then(async (response) => {
        if (!response.ok) throw new Error('The queued instruction could not start. Resume to try again.')
        await response.text()
      })
      .catch(async (error) => {
        await thread.plan.holdInstructions()
        await thread.plan.pause((error as Error).message)
      })
      .finally(() => {
        draining.delete(id)
        drain(id)
      })
  }

  const stopThread = async (id: string) => {
    const thread = threads.get(id)
    // Mark pending messages before aborting: the finishing turn may immediately drain.
    const held = thread?.plan.holdInstructions()
    activeTurns.get(id)?.abort()
    if (!thread) return
    await held
    for (const approval of thread.pending.values())
      approval.resolve({ approved: false, reason: 'The response was stopped.' })
    thread.pending.clear()
    await thread.plan.pause()
    thread.updatedAt = ++tick
  }

  app.post('/:id/plan', async (c) => {
    await restored
    const id = c.req.param('id')
    const thread = threads.get(id)
    if (!thread?.plan.plan) return c.json({ message: 'This chat has no plan yet.' }, 404)
    const body = await c.req.json().catch(() => null)
    try {
      if (body?.action === 'pause') await stopThread(id)
      else if (body?.action === 'continue' && typeof body.id === 'string') thread.plan.answer(body.id)
      else if (body?.action === 'resume') {
        if (thread.busy || accepting.has(id))
          return c.json({ message: 'The current action is still stopping. Try again when it finishes.' }, 409)
        if (thread.plan.plan.status === 'complete') return c.json({ message: 'This plan is already complete.' }, 409)
        await thread.plan.begin(true)
        await thread.plan.releaseInstructions()
        if (!thread.plan.queue.length)
          await thread.plan.enqueue({
            id: crypto.randomUUID(),
            message:
              'Continue the live plan within my earlier instructions. First check the last action and any destination receipts so completed work is not repeated. Finish the remaining work and final verification.',
          })
        drain(id)
      } else if (body?.action === 'send-instruction' && typeof body.id === 'string') {
        await thread.plan.releaseInstructions(body.id)
        drain(id)
      } else if (body?.action === 'remove-instruction' && typeof body.id === 'string') {
        await thread.plan.removeInstruction(body.id)
      } else return c.json({ message: 'Choose pause, resume, continue, send-instruction, or remove-instruction.' }, 400)
      return c.json({ plan: thread.plan.plan, queued: thread.plan.queue })
    } catch (error) {
      return c.json({ message: (error as Error).message }, 409)
    }
  })

  app.get('/:id/plan/files/:index', async (c) => {
    await restored
    const artifact = threads.get(c.req.param('id'))?.plan.plan?.artifacts[Number(c.req.param('index'))]
    if (!artifact || !path.isAbsolute(artifact.location)) return c.text('This plan file is no longer available.', 404)
    try {
      const info = await stat(artifact.location)
      if (!info.isFile()) return c.text(`This result is a folder on the computer running Sky:\n${artifact.location}`)
      if (info.size > 100 * 1024 * 1024)
        return c.text('This file is too large to download here. Open it on the computer running Sky.', 413)
      return c.body(new Uint8Array(await readFile(artifact.location)), 200, {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(artifact.location))}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      })
    } catch {
      return c.text('This file has moved or is no longer readable. Ask Sky to locate it in chat.', 404)
    }
  })

  app.post('/:id/wrap-up', async (c) => {
    const id = c.req.param('id')
    const body = await c.req.json<{ researchId?: string }>().catch(() => null)
    const thread = threads.get(id)
    const active = activeTurns.get(id)
    if (
      !thread?.busy ||
      !active ||
      active.signal.aborted ||
      !body?.researchId ||
      thread.session.research?.snapshot?.id !== body.researchId
    )
      return c.json({ message: 'That research is no longer running. Refresh the chat to see the latest reply.' }, 409)
    if (thread.pending.size)
      return c.json({ message: 'Review the pending request before wrapping up this research.' }, 409)
    if (!thread.session.research.wrapUp(body.researchId))
      return c.json({ message: 'Sky has finished this reply.' }, 409)
    return c.json({ progress: thread.session.research.snapshot })
  })

  app.post('/:id/stop', async (c) => {
    const id = c.req.param('id')
    const active = activeTurns.get(id)
    if (!active) {
      if (!threads.has(id)) return c.json({ message: 'no such thread' }, 404)
      return c.json({ stopping: false })
    }
    await stopThread(id)
    return c.json({ stopping: true })
  })

  app.post('/:id/messages', async (c) => {
    const id = c.req.param('id')
    const multipart = c.req.header('content-type')?.startsWith('multipart/form-data')
      ? await c.req.formData().catch(() => null)
      : null
    const uploads = multipart ? multipart.getAll('files') : []
    if (uploads.some((file) => !(file instanceof File))) return c.json({ message: 'Expected file attachments.' }, 400)
    const uploadError = chatFileError(uploads as File[])
    if (uploadError) return c.json({ message: uploadError }, 400)
    let markups: ReturnType<typeof readUploadMarkups>
    try {
      markups = readUploadMarkups(multipart?.get('markups'), uploads.length)
    } catch (error) {
      return c.json({ message: (error as Error).message }, 400)
    }
    let rawBody: unknown
    try {
      rawBody = multipart ? JSON.parse(String(multipart.get('message') ?? 'null')) : await c.req.json()
    } catch {
      return c.json({ message: 'Invalid message.' }, 400)
    }
    const body = rawBody as {
      message?: unknown
      profile?: unknown
      effort?: unknown
      saves?: unknown
      continuing?: unknown
      queue?: unknown
      queuedId?: unknown
      instructionId?: unknown
    } | null
    let message = typeof body?.message === 'string' ? body.message.trim() : ''
    const linked = splitChatFiles(message)
    const hasFiles = uploads.length > 0 || linked.files.length > 0
    if (!message && !hasFiles) return c.json({ message: 'message is required' }, 400)
    if (uploads.length + linked.files.length > MAX_CHAT_FILES)
      return c.json({ message: `Attach up to ${MAX_CHAT_FILES} files at a time.` }, 400)
    if (hasFiles && !options.attachmentsRoot) return c.json({ message: 'File attachments are unavailable.' }, 400)
    // A message carries the choices visible when Send was pressed. Missing
    // choices must never turn a restarted service's defaults into consent.
    if (body?.profile === undefined || body.saves === undefined) {
      return c.json({ message: 'Each message needs model and save settings. Reload the page.' }, 400)
    }
    if (typeof body.profile !== 'string') return c.json({ message: 'profile must be a name' }, 400)
    if (body.effort !== undefined && !isEffortOverride(body.effort))
      return c.json({ message: 'Choose a supported effort level or default.' }, 400)
    if (typeof body.saves !== 'boolean') return c.json({ message: 'saves must be true or false' }, 400)
    if (body.continuing !== undefined && typeof body.continuing !== 'boolean')
      return c.json({ message: 'continuing must be true or false' }, 400)
    const host = options.settings
    if (!host) return c.json({ message: 'this host has no settings' }, 400)
    await restored
    let chosen: ReturnType<ChatSettingsHost['resolve']> | undefined
    const priorPrefs = threads.get(id)
      ? { profile: threads.get(id)!.profile, effort: threads.get(id)!.effort }
      : pending.get(id)
    const effort = isEffortOverride(body.effort)
      ? body.effort
      : priorPrefs?.profile === body.profile
        ? (priorPrefs.effort ?? 'default')
        : 'default'
    const prefs = { profile: body.profile, effort, saves: body.saves }
    if (modelSettingsConflict(id, prefs))
      return c.json({ message: MODEL_SETTINGS_LOCKED, settings: settingsOf(id) }, 409)
    if (!settingsOf(id)?.modelSettingsLocked) {
      try {
        chosen = host.resolve(body.profile, effort)
      } catch (error) {
        return c.json({ message: (error as Error).message }, 400)
      }
    }
    if (body.queue === true) {
      await restored
      const target = threads.get(id)
      if (!target?.plan.plan)
        return c.json({ message: 'Wait for the current response before sending another message.' }, 409)
      if (typeof body.instructionId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(body.instructionId))
        return c.json({ message: 'The instruction needs a request id.' }, 400)
      const existing = target.plan.queue.find((entry) => entry.id === body.instructionId)
      if (existing || target.plan.delivered.includes(body.instructionId)) {
        if (existing && splitChatFiles(existing.message).text !== (linked.text || 'Read the attached files.'))
          return c.json({ message: 'This request id already belongs to another instruction.' }, 409)
        return c.json({ queued: target.plan.queue, plan: target.plan.plan }, 202)
      }
      if (hasFiles) {
        try {
          message = (
            await readChatFiles(
              linked.text,
              uploads as File[],
              linked.files,
              target.session.startTime.plainDate,
              options.attachmentsRoot!,
              markups,
            )
          ).message
        } catch (error) {
          return c.json({ message: (error as Error).message }, 400)
        }
      }
      try {
        await target.plan.enqueue({
          id: body.instructionId,
          message,
          ...(activeTurns.get(id)?.signal.aborted ? { held: true } : {}),
        })
      } catch (error) {
        return c.json({ message: (error as Error).message }, 409)
      }
      drain(id)
      return c.json({ queued: target.plan.queue, plan: target.plan.plan }, 202)
    }
    if (accepting.has(id) || threads.get(id)?.busy) {
      return c.json({ message: 'a turn is already running on this thread' }, 409)
    }
    accepting.add(id)
    const active = new AbortController()
    activeTurns.set(id, active)
    const release = hold('chat turn')

    // Start at acceptance of a valid prompt, before thread construction or initial context.
    const timing = new TimingSpan({ kind: 'turn', name: 'ai:chat' }, undefined, true)
    let thread: Thread | undefined
    let files: ChatMessageFiles | undefined
    try {
      thread = await timing.run(async () => {
        await restored
        await opening.get(id)
        if (body.continuing === true && !threads.has(id)) return undefined
        if (!threads.has(id)) pending.set(id, { ...pending.get(id), ...prefs })
        return open(id)
      })
      if (!thread) {
        activeTurns.delete(id)
        release()
        timing.finish('error')
        return c.json(
          { message: 'This chat could not be restored. Keep this page open so its earlier messages remain available.' },
          409,
        )
      }
      thread.busy = true
      thread.session.shouldYield = thread.plan.yieldToNewInstructions()
      if (body.queuedId !== undefined && (!draining.has(id) || thread.plan.nextInstruction?.id !== body.queuedId)) {
        throw new Error('The queued instruction is no longer waiting.')
      }
      if (hasFiles) {
        try {
          const read = await readChatFiles(
            linked.text,
            uploads as File[],
            linked.files,
            thread.session.startTime.plainDate,
            options.attachmentsRoot!,
            markups,
          )
          message = read.message
          files = read.files
        } catch (error) {
          activeTurns.delete(id)
          thread.busy = false
          release()
          timing.finish('error')
          return c.json({ message: (error as Error).message }, 400)
        }
      }
      if (chosen) {
        applyModel(thread.session, chosen, host)
        thread.modelConfig = chosen.config ? structuredClone(chosen.config) : undefined
        thread.profile = prefs.profile
        thread.effort = prefs.effort
      }
      thread.modelSettingsLocked = true
      thread.saves = prefs.saves
      options.onMessage?.(id, message)
    } catch (error) {
      activeTurns.delete(id)
      if (thread) thread.busy = false
      release()
      timing.finish(thrownOutcome(error))
      throw error
    } finally {
      accepting.delete(id)
    }
    // Whatever the person sends now answers for the message a restart took — a resend or a new one.
    thread.interrupted = null
    // The baseline gather before the first event is a read too.
    thread.state = 'reading'
    thread.partial = ''
    thread.updatedAt = ++tick

    return streamSSE(
      c,
      async (stream) => {
        // Frames leave in emission order, each write queued behind the last —
        // and say what was known when emitted: a run's record keeps changing
        // after its started frame, and a frame written later must not carry that.
        let chain = Promise.resolve()
        const frame = (event: string, data: unknown) => {
          const body = JSON.stringify(data)
          chain = chain.then(() => stream.writeSSE({ event, data: body }))
        }
        const sink: Thread['sink'] = (event) => frame(event.type, wireEvent(event, baseDir, options.attachmentsRoot))
        thread.sink = sink
        // The model can think for a minute before its first token. A frame on
        // a timer keeps the page told the connection lives; silence past it
        // is a lost connection, however the socket looks from the browser.
        const beat = setInterval(() => frame('heartbeat', { type: 'heartbeat' }), options.heartbeatMs ?? HEARTBEAT_MS)
        // This turn's runs start here; earlier ones still open (research a voice call left running) are not its to end.
        const turnRuns = thread.runs.length
        let receivedTurn = false
        let turnReleased = false
        const releaseTurn = () => {
          if (turnReleased) return
          turnReleased = true
          timing.finish('incomplete')
          clearInterval(beat)
          if (thread.sink === sink) thread.sink = null
          thread.busy = false
          if (activeTurns.get(id) === active) activeTurns.delete(id)
        }
        try {
          let turnPayload: Record<string, unknown>
          try {
            frame('turn-started', {})
            if (thread.plan.plan) frame('plan', { plan: thread.plan.plan, queued: thread.plan.queue })
            if (files) frame('user-message', { content: message })
            name(id, thread, message)
            const turn = await timing.run(async () => {
              if (!thread.started && !active.signal.aborted) {
                await thread.session.start()
                thread.started = true
                frame('session-started', {
                  documents: thread.session.paths.length,
                  closed: thread.session.contextTokens === 0,
                })
              }
              // The first reply includes the initial context gathering in its timing.
              if (body.queuedId !== undefined) {
                if (!thread.plan.take(body.queuedId as string))
                  throw new Error('The queued instruction is no longer waiting.')
                frame('plan', { plan: thread.plan.plan, queued: thread.plan.queue })
              }
              return runWithUsageSource('ai:chat', () => thread.session.send(message, files, active.signal))
            })
            receivedTurn = true
            if (turn.usage)
              thread.usage.set(thread.session.turns.length - 1, {
                ...turn.usage,
                model: thread.profile,
                modelLabel: prettyModel(thread.session.modelProfile.model),
                effort: thread.session.modelProfile.effort,
              })
            if (turn.timing && !turn.error) thread.timings.set(thread.session.turns.length - 1, timingLine(turn.timing))
            clearInterval(beat)
            // A run of this turn still open when the turn ends never reported its end — the turn did.
            for (const run of thread.runs.slice(turnRuns)) {
              if (run.status !== null) continue
              run.status = turn.error || turn.stopped ? 'error' : 'success'
              run.finished = epochMillisecondsNow()
            }
            thread.state = turn.error ? 'failed' : 'done'
            if (turn.error) thread.partial = turn.error
            thread.updatedAt = ++tick
            if (turn.error || turn.stopped) await thread.plan.holdInstructions()
            if (!thread.plan.nextInstruction || turn.error || turn.stopped) await thread.plan.settle()
            turnPayload = {
              ...(wireTurn(turn) as object),
              model: thread.profile,
              modelLabel: prettyModel(thread.session.modelProfile.model),
              effort: thread.session.modelProfile.effort,
              heldTokens: thread.session.heldTokens,
              branchPoint: turn.error ? undefined : branchPoints(thread.session.turns).at(-1),
            }
            if (!turn.error) name(id, thread)
            // Release turn ownership before emitting the final `turn` frame so an immediate
            // follow-up (branch, unwind, next message) never races `thread.busy` while SSE flushes.
            releaseTurn()
          } catch (error) {
            timing.finish(thrownOutcome(error))
            if (!receivedTurn) {
              const failed = await thread.session.recordTurnFailure(message, error, thread.partial)
              thread.state = 'failed'
              thread.partial = failed.error ?? ''
            }
            await thread.plan.holdInstructions()
            await thread.plan.pause('The response failed. Resume to check the last action before continuing.')
            throw error
          } finally {
            releaseTurn()
          }
          frame('turn', turnPayload)
          await chain
        } finally {
          release()
          drain(id)
        }
      },
      async (err, stream) => {
        await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: err.message }) })
      },
    )
  })

  // A completed voice segment joins the same durable thread, without asking the text model to answer again.
  app.post('/:id/voice', async (c) => {
    const id = c.req.param('id')
    const body = (await c.req.json().catch(() => null)) as {
      after?: unknown
      turns?: unknown
      profile?: unknown
      effort?: unknown
      saves?: unknown
    } | null
    if (!body || !Number.isSafeInteger(body.after) || (body.after as number) < 0 || !isSpokenTurns(body.turns)) {
      return c.json({ message: 'expected a conversation position and voice transcript' }, 400)
    }
    const host = options.settings
    if (!host || typeof body.profile !== 'string' || typeof body.saves !== 'boolean') {
      return c.json({ message: 'Voice needs the chat’s model and save settings. Reload the page.' }, 400)
    }
    if (body.effort !== undefined && !isEffortOverride(body.effort))
      return c.json({ message: 'Choose a supported effort level or default.' }, 400)
    await restored
    const current = settingsOf(id)
    const effort = isEffortOverride(body.effort) ? body.effort : (current?.effort ?? 'default')
    const prefs = { profile: body.profile, effort, saves: body.saves }
    if (modelSettingsConflict(id, prefs)) return c.json({ message: MODEL_SETTINGS_LOCKED, settings: current }, 409)
    let chosen: ReturnType<ChatSettingsHost['resolve']> | undefined
    if (!current?.modelSettingsLocked) {
      try {
        chosen = host.resolve(body.profile, effort)
      } catch (error) {
        return c.json({ message: (error as Error).message }, 400)
      }
    }
    if (accepting.has(id) || threads.get(id)?.busy)
      return c.json({ message: 'a turn is already running on this thread' }, 409)
    accepting.add(id)
    const release = hold('chat voice transcript')
    let thread: Thread | undefined
    let reserved = false
    try {
      await restored
      await opening.get(id)
      if (!threads.has(id) && body.after !== 0) {
        return c.json(
          { message: 'This chat could not be restored. Keep this page open to preserve its voice transcript.' },
          409,
        )
      }
      const conversation = voiceConversation(body.turns)
      if (conversation.length === 0) return c.json({ appended: 0 })
      if (!threads.has(id)) pending.set(id, { ...pending.get(id), ...prefs })
      thread = await open(id)
      if (thread.busy) return c.json({ message: 'a turn is already running on this thread' }, 409)
      thread.busy = true
      const wasLocked = thread.modelSettingsLocked
      try {
        reserved = true
        if (chosen) {
          applyModel(thread.session, chosen, host)
          thread.modelConfig = chosen.config ? structuredClone(chosen.config) : undefined
          thread.profile = prefs.profile
          thread.effort = prefs.effort
        }
        thread.saves = prefs.saves
        thread.modelSettingsLocked = true
        await thread.session.appendConversation(body.after as number, conversation)
      } catch (error) {
        thread.modelSettingsLocked = wasLocked
        return c.json({ message: (error as Error).message }, 409)
      }
      thread.state = 'done'
      thread.updatedAt = ++tick
      name(id, thread)
      return c.json({ appended: conversation.length })
    } finally {
      if (thread && reserved) thread.busy = false
      accepting.delete(id)
      release()
    }
  })

  // The day's view of its threads: newest activity first.
  app.get('/', async (c) => {
    await restored
    const list = [...threads.entries()]
      .filter(([, thread]) => thread.parent?.kind !== 'thread')
      .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
      .map(([id, thread]) => summarize(id, thread, baseDir))
    return c.json({ threads: list })
  })

  if (options.legalReviews)
    registerLegalReviewRoutes(app, options.legalReviews, async (id) => {
      await restored
      const thread = threads.get(id)
      return thread ? { reviewId: thread.session.legalReviewId } : null
    })

  if (options.writingDrafts)
    registerWritingDraftRoutes(
      app,
      options.writingDrafts,
      { ...replyHost, accepting, activeTurns, drain },
      options.sending,
    )

  app.get('/source/:id', async (c) => {
    await restored
    const id = c.req.param('id')
    c.header('Cache-Control', 'no-store')
    if (threads.has(id)) return c.redirect(`/thread/${encodeURIComponent(id)}`)
    const saved = await options.sourceLinks?.get(id)
    if (saved) {
      for (const [liveId, thread] of threads) {
        if (savedOf(thread, baseDir) === saved) return c.redirect(`/thread/${encodeURIComponent(liveId)}`)
      }
      if (await options.openSaved?.(saved)) return c.redirect(explorerHref(saved))
    }
    return c.text('This source chat is no longer available. It may have been temporary or deleted.', 404)
  })

  app.get('/:id', async (c) => {
    await restored
    const id = c.req.param('id')
    const thread = threads.get(id)
    if (!thread) return c.json({ message: 'no such thread' }, 404)
    await thread.recoverCalendar?.()
    return c.json({
      id,
      title: titleOf(thread),
      parent: thread.parent,
      inherited: thread.session.inherited,
      fixed: fixedMessages(thread.session),
      saved: savedOf(thread, baseDir),
      // The day the thread belongs to and files under — the page returns there when the thread ends
      day: thread.session.startTime.plainDate.ymd,
      branches: await savedBranchesOf(savedOf(thread, baseDir), baseDir),
      turns: thread.session.turns,
      branchPoints: branchPoints(thread.session.turns),
      interrupted: thread.interrupted,
      documents: thread.session.paths.length,
      kept: keptOf(thread),
      // What the conversation holds, in the model's tokens: the page shows it against the model's window.
      heldTokens: thread.session.heldTokens,
      busy: thread.busy || voicePositions.has(id),
      research: thread.session.research?.snapshot,
      voice: voicePositions.has(id),
      plan: thread.plan.plan,
      queued: thread.plan.queue,
      pending: [...thread.pending.values()].map(({ id: approvalId, toolName, lines, calendar, trash, revision }) => ({
        id: approvalId,
        toolName,
        lines,
        calendar,
        trash,
        revision,
      })),
      answered: thread.answered,
      runs: thread.runs.map((run) => wireRun(run, baseDir, options.attachmentsRoot)),
      queries: [
        ...thread.session.contextLog
          .filter((entry) => entry.turn !== thread.liveQueries?.turn)
          .map((entry) => ({ turn: entry.turn, queries: entry.stats?.budget === 0 ? [] : entry.queries })),
        ...(thread.liveQueries ? [thread.liveQueries] : []),
      ],
      usage: [...thread.usage].map(([at, usage]) => ({ at, ...usage })),
      timings: [...thread.timings].map(([at, text]) => ({ at, text })),
      adjustments: thread.session.contextLog.flatMap((entry) =>
        entry.adjustment
          ? [
              {
                at: entry.turn * 2 - 1,
                adjustment: adjustmentInModelTokens(entry.adjustment, thread.session.contextTokenRatio),
              },
            ]
          : [],
      ),
    })
  })

  app.post('/:id/approvals/:approvalId/calendar', async (c) => {
    const thread = threads.get(c.req.param('id'))
    const approval = thread?.pending.get(c.req.param('approvalId'))
    if (!thread || !approval?.calendar || !approval.reviseCalendar)
      return c.json({ message: 'This meeting draft is no longer waiting for review.' }, 404)
    const body = await c.req.json().catch(() => null)
    if (approval.revising || body?.revision !== approval.revision)
      return c.json({ message: 'This draft changed in another window. Reload it before continuing.' }, 409)
    const refused = calendarDraftRefusal(
      thread.runs,
      approval.calendar.map((draft) => draft.id),
      thread.session.turns.length,
    )
    if (refused) return c.json({ message: refused }, 409)
    approval.revising = true
    try {
      const revised = await approval.reviseCalendar(approval.calendar, body.drafts)
      if (thread.pending.get(approval.id) !== approval)
        return c.json({ message: 'This meeting draft is no longer waiting for review.' }, 409)
      const refused = calendarDraftRefusal(
        thread.runs,
        approval.calendar.map((draft) => draft.id),
        thread.session.turns.length,
      )
      if (refused) return c.json({ message: refused }, 409)
      approval.calendar = revised.calendar
      approval.lines = revised.lines
      approval.replacementInput = revised.input
      approval.revision = (approval.revision ?? 0) + 1
      const {
        resolve: _resolve,
        reviseCalendar: _revise,
        replacementInput: _input,
        revising: _revising,
        ...card
      } = approval
      thread.updatedAt = ++tick
      thread.sink?.({ type: 'approval-request', approval: card })
      return c.json(card)
    } catch (error) {
      return c.json({ message: error instanceof Error ? error.message : 'Could not save the meeting edits.' }, 400)
    } finally {
      approval.revising = false
    }
  })

  // The person's answer to a held tool call. The turn resumes with it: an
  // approved call runs, a declined one is reported to the model as such.
  app.post('/:id/approvals/:approvalId', async (c) => {
    const thread = threads.get(c.req.param('id'))
    if (!thread) return c.json({ message: 'no such thread' }, 404)
    const approval = thread.pending.get(c.req.param('approvalId'))
    if (!approval) return c.json({ message: 'no such approval — it may have been answered already' }, 404)
    const body = (await c.req.json().catch(() => null)) as {
      approved?: unknown
      revision?: unknown
      selected?: unknown
    } | null
    if (typeof body?.approved !== 'boolean') return c.json({ message: 'expected { approved: true | false }' }, 400)
    if (thread.pending.get(approval.id) !== approval) return c.json({ message: 'This review has ended.' }, 409)
    let selected: number[] | undefined
    if (approval.trash && body.approved) {
      const origin = c.req.header('Origin')
      if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
        return c.json({ message: 'Review these messages in Sky to move them to Trash.' }, 403)
      if (
        !c.req.header('Content-Type')?.startsWith('application/json') ||
        !validTrashSelection(approval.trash, body.selected)
      )
        return c.json({ message: 'Select one or more available emails from this review. Nothing moved.' }, 400)
      selected = body.selected
    }
    if (approval.revising || (body.approved && approval.calendar && body.revision !== approval.revision))
      return c.json({ message: 'This draft changed. Review the latest meeting details before sending.' }, 409)
    const refused =
      body.approved && approval.calendar
        ? calendarDraftRefusal(
            thread.runs,
            approval.calendar.map((draft) => draft.id),
            thread.session.turns.length,
          )
        : undefined
    const approved = body.approved && !refused

    thread.pending.delete(approval.id)
    // The message that asked is the last turn; the reply lands after it.
    const at = thread.session.turns.length
    const { resolve, reviseCalendar: _revise, replacementInput, revising: _revising, ...card } = approval
    const answered = { ...card, approved, at, selected }
    thread.answered.push(answered)
    if (card.calendar || card.trash) {
      try {
        // Preserve the edited card before the provider can begin an external save.
        await snapshotThread(thread)
      } catch {
        thread.answered = thread.answered.filter((entry) => entry !== answered)
        thread.pending.set(approval.id, approval)
        return c.json(
          {
            message: card.trash
              ? 'Could not save the selection. Nothing moved. Try again.'
              : 'Could not retain this meeting review. Try again before sending.',
          },
          500,
        )
      }
    }
    if (thread.pending.size === 0) thread.state = 'thinking'
    thread.updatedAt = ++tick
    thread.sink?.({ type: 'approval-answered', id: approval.id, approved, at, selected })
    resolve(
      approved
        ? {
            approved: true,
            selected,
            reason: selected
              ? 'User approved only the checked emails. Leave unchecked messages alone.'
              : card.calendar
                ? `User approved these exact saved meeting details. They supersede earlier scheduling text and drafts; preserve them during recovery: ${JSON.stringify(card.calendar.map(({ id, fields }) => ({ draftId: id, fields })))}`
                : 'User approved',
            ...(replacementInput ? { input: replacementInput } : {}),
          }
        : {
            approved: false,
            reason:
              refused ??
              'User declined this call. It is a no to this input or this moment, not to the tool: do not run it again this turn, wait for their direction, and a later turn may ask again with new input.',
          },
    )
    if (refused) return c.json({ message: refused, approved: false }, 409)
    return c.json({ id: approval.id, approved, at, selected, waiting: thread.pending.size })
  })

  // What the model sees: the last rebuild's records, kept and cut, and the
  // story of how they got there, turn by turn. The stream carries counts
  // only; the documents themselves are here.
  const contextOf = (thread: Thread) => {
    const report = thread.context
    if (!report) return null
    return {
      turn: report.turn,
      documents: report.collectionSize,
      stats: report.stats ?? null,
      kept: report.kept,
      cut: report.cut,
      log: timelineOf(thread.session.contextLog, thread.session.turns, thread.session.contextTokenRatio),
    }
  }

  // A saved chat opened to continue: a thread whose session writes back to
  // the file. One thread per file — opening it again finds the same one.
  app.post('/open', async (c) => {
    await restored
    if (!options.openSaved) return c.json({ message: 'this host does not open saved chats' }, 404)
    const body = (await c.req.json().catch(() => null)) as { chat?: unknown } | null
    const chat = typeof body?.chat === 'string' ? body.chat.trim() : ''
    if (!chat) return c.json({ message: 'chat is required — a path relative to the notebook root' }, 400)
    for (const [id, thread] of threads) if (savedOf(thread, baseDir) === chat) return c.json({ id, opened: false })
    const found = await options.openSaved(chat)
    if (!found) return c.json({ message: `no saved chat at ${chat}` }, 404)
    const id = crypto.randomUUID()
    const thread = await open(id, {
      id,
      startTime: found.startTime,
      state: found.resume.state,
      resume: found.resume,
      parent: found.resume.parent,
      parentId: null,
      attachments: found.resume.attachments,
      prefs: {
        profile:
          typeof found.resume.recovery?.host?.profile === 'string' ? found.resume.recovery.host.profile : undefined,
        effort: isEffortOverride(found.resume.recovery?.host?.effort) ? found.resume.recovery.host.effort : undefined,
      },
    })
    const saved = savedOf(thread, baseDir)
    if (saved) await options.sourceLinks?.set(id, saved)
    await snapshotThread(thread)
    return c.json({ id, opened: true }, 201)
  })

  // A new chat from here: a branch that keeps the thread's first `turn`
  // turns and goes its own way after them. Nothing is written — the branch
  // is a thread like any other until it is ended. What branching does pin
  // is the family's name on the thread it left, so the folder the branch
  // will file into is known: the parent keeps that name when it saves.
  app.post('/:id/branch', async (c) => {
    await restored
    const id = c.req.param('id')
    const source = threads.get(id)
    if (!source) {
      return c.json(
        { message: 'Sky could not recover this chat. Keep this page open to preserve the messages shown here.' },
        409,
      )
    }
    if (source.busy) return c.json({ message: 'a turn is still running on this thread' }, 409)
    if (source.session.parent?.kind === 'thread')
      return c.json({ message: 'Continue in this thread. Threads cannot contain more conversations.' }, 409)
    const body = (await c.req.json().catch(() => null)) as { turn?: unknown; key?: unknown } | null
    const turn = body?.turn
    if (!(typeof turn === 'number' && Number.isInteger(turn) && turn >= 1)) {
      return c.json({ message: 'turn must be a positive whole number' }, 400)
    }
    // Existing tabs send only { turn }. Keep that protocol working; newer
    // pages also identify the reply so a changed history can be detected.
    const point = branchPoints(source.session.turns)[turn * 2 - 1]
    if (!point || (body?.key !== undefined && point.key !== body.key)) {
      return c.json(
        {
          message:
            'This reply no longer matches the chat held by Sky. Keep this page open to preserve the messages shown here.',
        },
        409,
      )
    }
    // The family's name: what the thread is called, else the titler over the
    // shared turns — given a few seconds, no more, since the person is waiting
    // on the click; past that the first words stand and the titler's later
    // answer names the thread on the page only.
    let title = source.title ?? source.session.title
    if (!title && options.title) {
      const named = options.title(source.session.turns.slice(0, turn * 2)).catch(() => undefined)
      const patience = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), NAMING_PATIENCE_MS))
      title = (await Promise.race([named, patience]))?.trim() || null
    }
    title ??= threadTitle(source.session.turns)
    if (!title) return c.json({ message: 'the thread has nothing to be named by yet' }, 409)
    source.title ??= title
    source.session.pinTitle(title)
    const parentPath = source.session.filePath(title)
    if (!parentPath) return c.json({ message: 'the thread has no file to branch beside' }, 409)
    const parent: ChatParent = { chat: path.relative(baseDir, parentPath), turn }
    const branchId = crypto.randomUUID()
    const state = source.session.stateAt(turn)
    if (options.writingDrafts && state.writingDrafts) {
      const store = options.writingDrafts
      const copies = await Promise.all(
        state.writingDrafts.map(async (ref) => {
          // A draft whose file the owner deleted has nothing to copy; its words are still in the transcript.
          if (!(await store.get(ref.id))) return null
          const draft = await store.fork(ref.id, `chat:${branchId}`)
          if (state.writingDraftFocus === ref.id) state.writingDraftFocus = draft.id
          return { ...ref, id: draft.id }
        }),
      )
      state.writingDrafts = copies.filter((ref) => ref !== null)
      if (!state.writingDrafts.some((ref) => ref.id === state.writingDraftFocus)) delete state.writingDraftFocus
    }
    const branch = await open(branchId, {
      id: branchId,
      state,
      parent,
      parentId: id,
      prefs: {
        modelConfig: source.modelConfig,
        profile: source.profile,
        effort: source.effort,
        saves: source.saves,
      },
    })
    await branch.session.snapshot()
    source.updatedAt = ++tick
    return c.json({ id: branchId, parent }, 201)
  })

  app.get('/:id/settings', async (c) => {
    await restored
    const settings = settingsOf(c.req.param('id'))
    return settings ? c.json(settings) : c.json({ message: 'this host has no settings' }, 404)
  })

  // Model settings are chosen before the first message. Filing preferences
  // can still change between turns and never disable restart recovery.
  app.post('/:id/settings', async (c) => {
    const id = c.req.param('id')
    const host = options.settings
    if (!host) return c.json({ message: 'this host has no settings' }, 404)
    const body = (await c.req.json().catch(() => null)) as {
      profile?: unknown
      effort?: unknown
      saves?: unknown
    } | null
    await restored
    if (accepting.has(id)) return c.json({ message: 'a turn is still running on this thread' }, 409)
    const profile = body?.profile
    const saves = body?.saves
    const effort = body?.effort
    if (profile === undefined && saves === undefined && effort === undefined) {
      return c.json({ message: 'expected { profile?, effort?, saves? }' }, 400)
    }
    if (profile !== undefined && typeof profile !== 'string') return c.json({ message: 'profile must be a name' }, 400)
    if (saves !== undefined && typeof saves !== 'boolean')
      return c.json({ message: 'saves must be true or false' }, 400)
    if (effort !== undefined && !isEffortOverride(effort))
      return c.json({ message: 'Choose a supported effort level or default.' }, 400)
    const thread = threads.get(id)
    const held = pending.get(id)
    if (settingsOf(id)?.modelSettingsLocked) {
      if (modelSettingsConflict(id, { profile, effort } as ThreadPrefs))
        return c.json({ message: MODEL_SETTINGS_LOCKED, settings: settingsOf(id) }, 409)
      if (thread?.busy) return c.json({ message: 'a turn is still running on this thread' }, 409)
      if (typeof saves === 'boolean') {
        if (thread) {
          thread.saves = saves
          await snapshotThread(thread)
          thread.updatedAt = ++tick
        } else if (held) held.saves = saves
      }
      return c.json(settingsOf(id))
    }
    const ridingWith = typeof profile === 'string' ? profile : (thread?.profile ?? held?.profile ?? host.defaultModel)
    const startingEffort = ridingWith === host.defaultModel ? (host.defaultEffort ?? 'default') : 'default'
    const nextEffort = isEffortOverride(effort)
      ? effort
      : typeof profile === 'string'
        ? startingEffort
        : (thread?.effort ?? held?.effort ?? startingEffort)
    let chosen: ReturnType<ChatSettingsHost['resolve']> | undefined
    if (typeof profile === 'string' || effort !== undefined) {
      try {
        chosen = host.resolve(ridingWith, nextEffort)
      } catch (err) {
        return c.json({ message: (err as Error).message }, 400)
      }
    }

    if (thread) {
      if (thread.busy) return c.json({ message: 'a turn is still running on this thread' }, 409)
      if (chosen) {
        applyModel(thread.session, chosen, host)
        thread.modelConfig = chosen.config ? structuredClone(chosen.config) : undefined
        thread.profile = ridingWith
        thread.effort = nextEffort
      }
      if (typeof saves === 'boolean') {
        thread.saves = saves
      }
      await snapshotThread(thread)
      thread.updatedAt = ++tick
    } else {
      const prefs = held ?? {}
      if (chosen) {
        prefs.profile = ridingWith
        prefs.effort = nextEffort
      }
      if (typeof saves === 'boolean') prefs.saves = saves
      pending.set(id, prefs)
    }
    return c.json(settingsOf(id))
  })

  app.get('/:id/context', (c) => {
    const thread = threads.get(c.req.param('id'))
    if (!thread) return c.json({ message: 'no such thread' }, 404)
    const context = contextOf(thread)
    if (!context) {
      const closed = thread.session.contextTokens === 0
      return c.json(
        {
          message: closed
            ? 'Not reading your notebook for this thread.'
            : 'No context yet — the first message builds it.',
        },
        404,
      )
    }
    return c.json(context)
  })

  // The context by hand: pin a document in, keep one out, or let one go.
  app.post('/:id/context', async (c) => {
    const thread = threads.get(c.req.param('id'))
    if (!thread) return c.json({ message: 'no such thread' }, 404)
    if (thread.busy) return c.json({ message: 'a turn is still running on this thread' }, 409)
    const body = (await c.req.json().catch(() => null)) as { action?: unknown; path?: unknown } | null
    const action = body?.action
    if (typeof body?.path !== 'string' || (action !== 'pin' && action !== 'exclude' && action !== 'release')) {
      return c.json({ message: 'expected { action: pin | exclude | release, path }' }, 400)
    }
    try {
      if (action === 'pin') await thread.session.pinDocument(body.path)
      else if (action === 'exclude') thread.session.excludeDocument(body.path)
      else thread.session.releaseDocument(body.path)
    } catch (err) {
      return c.json({ message: `couldn't ${action} ${body.path}: ${(err as Error).message}` }, 400)
    }
    thread.updatedAt = ++tick
    return c.json(contextOf(thread))
  })

  app.post('/:id/end', async (c) => {
    await restored
    const id = c.req.param('id')
    const body = (await c.req.json().catch(() => null)) as { save?: unknown } | null
    const thread = threads.get(id)
    if (!thread) {
      if (opening.has(id)) return c.json({ message: 'a turn is still running on this thread' }, 409)
      // Never started: the id holds only the tuning chosen for it. Ending lets that go.
      if (!pending.delete(id)) return c.json({ message: 'no such thread' }, 404)
      return c.json({ saved: null, ended: [id] })
    }
    if (thread.busy) return c.json({ message: 'a turn is still running on this thread' }, 409)
    if (openingReply(id)) return c.json({ message: 'A reply thread is opening. Try saving in a moment.' }, 409)
    // The thread's own setting decides; a caller may still say so outright.
    const save = typeof body?.save === 'boolean' ? body.save : thread.saves

    const ownerPath = thread.session.filePath(thread.title ?? undefined)
    const children = [...threads.entries()].filter(
      ([, child]) =>
        child.parent?.kind === 'thread' &&
        (child.parent.id === id || (ownerPath && child.parent.chat === path.relative(baseDir, ownerPath))),
    )
    if (children.some(([, child]) => child.busy))
      return c.json(
        {
          message:
            'A reply thread is still working. Close its panel to keep chatting, or wait before saving this conversation.',
        },
        409,
      )

    // File the full lineage before its descendants. Reserve every participant
    // before awaiting a write so another tab cannot start a turn mid-save.
    const ancestors: Thread[] = []
    const seen = new Set([thread])
    let above = thread.parent?.id ? threads.get(thread.parent.id) : undefined
    while (save && above && !seen.has(above)) {
      if (above.busy) return c.json({ message: 'an earlier chat in this conversation is still working' }, 409)
      seen.add(above)
      ancestors.unshift(above)
      above = above.parent?.id ? threads.get(above.parent.id) : undefined
    }

    // The thread stays until the end succeeds, so a failed save can be retried.
    const participants = [thread, ...children.map(([, child]) => child), ...ancestors]
    // A run still open now is research a voice call left running: no turn is. It ends with the chat, said so.
    for (const participant of participants)
      for (const run of participant.runs)
        if (run.status === null && run.callId)
          recordToolExecution(participant.runs, run.at, {
            type: 'tool-execution-end',
            toolCallId: run.callId,
            toolName: run.tool,
            error: 'The chat was closed before this finished.',
            finished: epochMillisecondsNow(),
          })
    const priorStates = new Map(participants.map((participant) => [participant, participant.state]))
    for (const participant of participants) {
      participant.busy = true
      participant.state = 'saving'
    }
    const release = hold('chat save')
    try {
      for (const ancestor of ancestors) {
        // Filed early, but on its day now: a later save writes back to the file and never logs it.
        const filed = await ancestor.session.fileNow({
          logToDay: options.endDefaults?.logToDay,
          enricher: options.endDefaults?.enricher,
        })
        if (filed?.aborted) return c.json({ saved: filed })
        ancestor.updatedAt = ++tick
      }
      const checkpoint = save && children.length ? await thread.session.fileNow(options.endDefaults) : null
      if (checkpoint?.aborted) return c.json({ saved: checkpoint })
      for (const [childId, child] of children) {
        const childSaved = await child.session.end({ ...options.endDefaults, save, logToDay: null })
        if (childSaved?.aborted) return c.json({ saved: childSaved })
        await child.plan.browserRun.close()
        threads.delete(childId)
      }
      const saved = (await thread.session.end({ ...options.endDefaults, save })) ?? checkpoint
      await thread.plan.browserRun.close()
      threads.delete(id)
      return c.json({ saved, ended: [...children.map(([childId]) => childId), id] })
    } finally {
      release()
      for (const participant of participants) {
        participant.busy = false
        participant.state = priorStates.get(participant) ?? 'done'
      }
    }
  })

  const openVoice: VoiceChatOpener = async (request, signal) => {
    await restored
    signal.throwIfAborted()
    const { id, after, ...prefs } = request
    const host = options.settings
    if (
      !host ||
      typeof id !== 'string' ||
      !/^[\w-]{1,256}$/.test(id) ||
      !Number.isSafeInteger(after) ||
      after < 0 ||
      after % 2 !== 0 ||
      typeof prefs.profile !== 'string' ||
      !isEffortOverride(prefs.effort) ||
      typeof prefs.saves !== 'boolean'
    )
      throw new Error('Voice needs this chat’s current position and settings. Reload the page.')
    if (accepting.has(id) || threads.get(id)?.busy) throw new Error('A turn is already running on this chat.')
    if (modelSettingsConflict(id, prefs)) throw new Error(MODEL_SETTINGS_LOCKED)
    const current = settingsOf(id)
    const chosen = current?.modelSettingsLocked ? undefined : host.resolve(prefs.profile, prefs.effort)
    accepting.add(id)
    let closed = false
    const release = () => {
      if (closed) return
      closed = true
      accepting.delete(id)
      voicePositions.delete(id)
    }
    try {
      if (!threads.has(id) && after !== 0)
        throw new Error('This chat could not be restored. Reload it before starting voice.')
      if (!threads.has(id)) pending.set(id, prefs)
      const thread = await open(id)
      signal.throwIfAborted()
      if (thread.session.turns.length !== after || thread.busy)
        throw new Error('This chat changed. Reload it before starting voice.')
      if (chosen) {
        applyModel(thread.session, chosen, host)
        thread.modelConfig = chosen.config ? structuredClone(chosen.config) : undefined
        thread.profile = prefs.profile
        thread.effort = prefs.effort
      }
      thread.saves = prefs.saves
      voicePositions.set(id, after + 1)
      thread.busy = true
      const firstRun = thread.runs.length
      const images: Parameters<typeof thread.session.conversationTools>[1] = []
      let toolLifetime = new AbortController()
      let closing: Promise<void> | undefined
      activeTurns.set(id, toolLifetime)
      const position = (spoken: Parameters<VoiceChatAccess['build']>[0]) =>
        after + Math.max(1, voiceConversation(spoken).findLastIndex((turn) => turn.role === 'user') + 1)
      return {
        get signal() {
          return AbortSignal.any([signal, toolLifetime.signal])
        },
        build: async (spoken) => {
          signal.throwIfAborted()
          if (toolLifetime.signal.aborted) {
            toolLifetime = new AbortController()
            activeTurns.set(id, toolLifetime)
          }
          const conversation = [...thread.session.turns, ...voiceConversation(spoken)]
          voicePositions.set(id, position(spoken))
          for (const turn of spoken) if (turn.who === 'you') options.onMessage?.(id, turn.text)
          if (spoken.some((turn) => turn.who === 'you')) {
            thread.modelSettingsLocked = true
            await thread.session.checkpointVoice(after, voiceConversation(spoken))
          }
          return thread.session.conversationTools(conversation, images)
        },
        // Once the lease has closed, a background run's late events stop here: fileBackgroundResult files its
        // result into whichever thread then holds this chat, and a closed or rewound chat is never rewritten.
        record: (event, spoken) => {
          if (closed) return
          recordToolExecution(thread.runs, position(spoken), event)
          thread.updatedAt = ++tick
        },
        persist: () => (closed ? Promise.resolve() : thread.session.snapshot()),
        close: () =>
          (closing ??= (async () => {
            if (closed) return
            try {
              const runs = thread.runs.slice(firstRun)
              if (runs.length || images.length)
                await thread.session.keepToolResults(JSON.stringify({ runs, images }), images)
              await thread.session.recoverVoiceCheckpoint()
            } finally {
              try {
                await thread.plan.holdInstructions()
                if (thread.plan.plan?.status === 'working' || thread.plan.plan?.status === 'needs-you')
                  await thread.plan.pause('Voice ended. Resume the plan when you are ready to continue.')
              } finally {
                thread.busy = false
                thread.state = thread.session.turns.length ? 'done' : 'new'
                thread.updatedAt = ++tick
                activeTurns.delete(id)
                release()
              }
            }
          })()),
      }
    } catch (error) {
      release()
      throw error
    }
  }
  /**
   * File a background tool's result into its chat after the voice call that started it has ended: the run's
   * card finishes, and the chat's next turn is told what it found (`context`). It waits for the chat to be
   * free: first the browser's transcript handoff (for up to 30 s, so a page that never hands off cannot hold
   * it forever), then any running turn. A chat that was closed, or rewound past the run, gets nothing.
   */
  const fileBackgroundResult: BackgroundResultFiler = async (id, result) => {
    // Held from the start: the run's own hold has ended, and a restart now would lose what it found.
    const release = hold('filing a background result')
    let reserved: Thread | undefined
    try {
      const handoffUntil = performance.now() + 30_000
      for (;;) {
        const waiting = threads.get(id)
        if (!waiting?.runs.some((run) => run.callId === result.callId)) return false
        const handoff = waiting.session.voicePending && performance.now() < handoffUntil
        if (!waiting.busy && !accepting.has(id) && !draining.has(id) && !handoff) break
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      const thread = threads.get(id)!
      const run = thread.runs.find((entry) => entry.callId === result.callId)!
      // Ended while its call's lease was still closing: its result already went to the next turn with the call's.
      if (run.status !== null) return true
      accepting.add(id)
      thread.busy = true
      reserved = thread
      recordToolExecution(thread.runs, run.at, {
        type: 'tool-execution-end',
        toolCallId: result.callId,
        toolName: result.tool,
        output: result.output,
        ...(result.error ? { error: result.error } : {}),
        finished: epochMillisecondsNow(),
      })
      if (result.context) thread.session.queueContext(result.context)
      await thread.session.snapshot()
      return true
    } finally {
      if (reserved) {
        reserved.busy = false
        reserved.updatedAt = ++tick
        accepting.delete(id)
      }
      release()
      if (reserved) drain(id)
    }
  }

  return Object.assign(app, { openVoice, fileBackgroundResult, liveChats: () => liveChats() })
}
