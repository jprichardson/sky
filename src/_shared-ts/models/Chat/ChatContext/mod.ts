/**
 * The session-lived context state machine behind ai:chat.
 *
 * ChatContext decides what is in the candidate document pool and remembers
 * why; ContextAssembler (models/AI) decides what fits the token budget each
 * turn and renders it. Everything that shapes the model-facing document
 * context lives here — the baseline gather, query-driven growth across
 * turns, the retrieval evidence and topic terms feeding the chat scorer
 * (score.ts), goal/decision pinning, own-transcript exclusion, and the
 * per-turn context log that makes a session resumable.
 *
 * Admission is by evidence, never by budget: a document ships when a query
 * returned it, when it matches the question outright (score.ts
 * `admissionLex`), when it is a day's ledger or summary inside the baseline
 * window, or when it is pinned. The budget is a cap over the admitted, not a
 * target the rank walk fills — the old relative floor let any recent
 * message with one grazing word match in, and the budget filled on 79% of
 * turns (measured 2026-10-04 over 30 days).
 *
 * Delivery is append-only. The first assembly is rendered once, as the
 * context segment of the system prompt; a document admitted on a later turn
 * is rendered as an addition the host delivers with the person's message,
 * and a shipped document is never taken back within the session. The
 * request therefore only grows at its end, which is what both providers'
 * prompt caches reward: before this, two of every three turns rewrote the
 * whole segment, 81% of it the same documents as the turn before.
 *
 * The class is host-neutral: it never prints and never talks to a terminal.
 * A host (the CLI command today, a web session later) injects the query
 * producers, calls one method per turn, and renders the returned report
 * however it likes.
 */

import * as path from 'node:path'
import { type AIErrorEntry, logAIError } from '#shared/ai/errorLog.ts'
import type { TokenUsage } from '#shared/ai/usage.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import ContextAssembler, {
  keepAlways,
  type ReserveOptions,
  type ScoredItem,
  type Scorer,
} from '#shared/models/AI/ContextAssembler/mod.ts'
import { withExcludedPaths, withPinnedPaths } from '#shared/models/AI/ContextAssembler/scorers.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import DomainCollection from '#shared/models/DomainCollection/mod.ts'
import { parseDuration } from '#shared/models/DomainCollection/query/filters/mod.ts'
import type { QueryTruncation } from '#shared/models/DomainCollection/query/resolvers/shared.ts'
import { detectTypeFromPath } from '#shared/models/Markdown/Collection/entityTypes.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import { availableMemoryDocument, MEMORY_PATH_SEGMENT } from '#shared/models/Memory/mod.ts'
import { isAIChatPath, parseTimePath, weekDir } from '#shared/nbfs/mod.ts'
import type { TimingDetail } from '#shared/timing/summary.ts'
import type { ContextAdjustment } from '#universal/ai/contextAdjustment.ts'
import type { Effort } from '#universal/ai/effort.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { type AttachmentRead, documentAttachmentReads, withAttachmentInputs } from '../attachmentReads.ts'
import { ancestorsOf } from '../ChatStore/mod.ts'
import {
  type ContextDocRecord,
  type ContextTurnLog,
  type PreflightVerdict,
  type ToolCallRecord,
  type TurnStats,
} from '../document/ContextLog/mod.ts'
import { replyThreadsDir } from '../document/lineage.ts'
import type { ResumeState } from '../document/resume.ts'
import type { ConversationMessage } from '../type.d.ts'
import { contextDocument } from './chatCard.ts'
import createDayLabeler from './dayLabel.ts'
import { fetchContextFromServer } from './fetchContext.ts'
import { resolveUniverse, type UniverseResolution } from './resolveUniverse.ts'
import {
  CHAT_SCORE,
  createChatScorer,
  type DocProvenance,
  extractTopicTerms,
  SCORING,
  strongerTier,
  tierForResultSize,
} from './score.ts'

// -----------------------------------------------------------------------------
// Producers — the query pipeline a host injects
// -----------------------------------------------------------------------------

/**
 * A producer either delivers a value or reports why it couldn't. The two
 * failure channels are deliberate: `ok: false` means the pipeline ran and
 * failed (it already logged its own details — the class records only the
 * turn impact), while a thrown error means the pipeline itself broke and
 * the class logs it to the AI error log.
 */
export type ProducerResult<T> = { ok: true; value: T } | { ok: false; message: string }

export interface ContextProducers {
  /**
   * Turn 1: question → GraphQL query + matching paths. CLI: ai:context:files.
   * `since`/`until` carry the user-stated window when the question named one
   * — the signal that switches admission to the sweep-stratified policy.
   */
  produceInitialQuery(userMessage: string): Promise<
    ProducerResult<{
      paths: string[]
      query?: string
      truncations?: QueryTruncation[]
      since?: string
      until?: string
      /** Exact first day of a closed range, when the window resolved one. */
      start?: string
    }>
  >
  /** Turns 2+: should the query set change, and to what. CLI: ai:context:evolve. */
  evolveQueries(
    userMessage: string,
    queries: string[],
    recentConversation: ConversationMessage[],
  ): Promise<ProducerResult<{ queries: string[]; changed: boolean }>>
  /** Execute one GraphQL query → matching paths. CLI: markdown:sel. */
  executeQuery(query: string): Promise<ProducerResult<{ paths: string[]; truncations?: QueryTruncation[] }>>
}

// -----------------------------------------------------------------------------
// Reports — what a host renders
// -----------------------------------------------------------------------------

/** One reassembly of the context: what shipped, what changed, what was cut. */
export interface RebuildReport {
  /**
   * The context segment: the first assembly's documents rendered as markdown,
   * byte-identical from turn to turn unless a request refit or a change by
   * hand re-renders it. Null when nothing has ever shipped.
   */
  activityMarkdown: string | null
  /**
   * The documents that joined the context this rebuild, rendered for
   * delivery after the person's message; null when none joined or when this
   * rebuild is the first assembly, which the segment carries whole.
   */
  additionsMarkdown: string | null
  /** The documents that joined the context this rebuild — shipped now, not before. */
  joined: ContextDocRecord[]
  stats?: TurnStats
  /** Docs new to the universe this turn (turn 1 records them in the log's universe instead). */
  added: ContextDocRecord[]
  /** Docs shipped this rebuild — what the model sees, each with its tokens and how it got in. */
  kept: ContextDocRecord[]
  /** Docs cut this rebuild: budget-pruned and scorer-excluded alike. */
  cut: ContextDocRecord[]
  turn: number
  /** Documents in the universe, for the host's "Context loaded (N documents)" line. */
  collectionSize: number
  /** False for the resume-setup rebuild, which must not render a changelog. */
  recorded: boolean
}

/** What a turn's context work produced. */
export interface TurnContextReport {
  /** Set when the context was reassembled — the host must rebuild its context prompt. */
  rebuilt?: RebuildReport
  /** Context failures this turn, already recorded in the log and error file. */
  errors: string[]
}

export interface SeedReport {
  counts: { today: number; prev: number; goals: number; decisions: number; memory: number }
  fetchMs: number
  collectionMs: number
  /** Deduplicated universe size — the host's "Found: N documents" count. */
  size: number
}

export interface RestoreReport {
  resolution: UniverseResolution
  rebuild: RebuildReport
}

/** Mid-turn signals a host may surface while a turn's context work runs. */
export type ContextProgressEvent =
  | { type: 'context-queries'; turn: number; queries: string[] }
  | { type: 'queries-changed' }
  | { type: 'no-new-queries' }
  // Evolve-turn queries run through markdown:sel composed (which prints
  // nothing), so capped results surface through this event. Turn 1 needs no
  // event: ai:context:files prints its own warning into the host's output.
  | { type: 'truncated'; items: QueryTruncation[] }

// -----------------------------------------------------------------------------
// Options
// -----------------------------------------------------------------------------

export interface ChatContextOptions {
  /** The session's anchor day — recency scoring and the baseline window key off it. */
  today: PlainDate
  /** Days of history the baseline sweeps (today plus days-1 previous). */
  days: number
  /** Absolute notebook root; log paths relativize and universe paths resolve against it. */
  baseDir: string
  /** The query pipeline. See ContextProducers for the CLI implementations. */
  producers: ContextProducers
  /** Token budget for the assembled document context. */
  maxTokens?: number
  /**
   * This session's own transcript path. A session must never retrieve its
   * own transcript into its own context: a resumed chat exists on disk
   * mid-session, so recency/body queries can match it (observed:
   * `chats(recent: "2d")` returning the very chat being continued —
   * thousands of tokens duplicating the conversation the model already
   * has). Fresh sessions only write at exit and cannot self-match.
   */
  ownChatPath?: string | null
  /**
   * The files above this session's chat in its lineage — a branch's parent
   * and its parents. Their turns are already the conversation's own, so
   * they are kept out of retrieval the way the own transcript is.
   */
  ancestors?: readonly string[]
  /**
   * Opt-in lean baseline: previous days before yesterday seed from their
   * summary.md — or the day.md ledger alone when no summary exists —
   * instead of every raw file. Today and yesterday seed whole, minus
   * message-capture bodies (day.md ledgers those; retrieval fetches any
   * the conversation needs). Default off: every raw file seeds.
   */
  summaryBaseline?: boolean
  onProgress?: (event: ContextProgressEvent) => void
  /** Test seams — production uses the real service fetch and error log. */
  fetchContext?: typeof fetchContextFromServer
  logError?: (entry: AIErrorEntry) => Promise<void>
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/**
 * Message-capture bodies stay out of the lean baseline's whole-day seeds:
 * at current capture volume (dozens a day) they are the bulk of today's
 * and yesterday's files and crowd the floor band with ambient chatter.
 * day.md ledgers every capture (time, sender, one-line subject), so the
 * model still sees what came in; retrieval and the read_file tool fetch
 * any body a conversation actually asks about.
 */
function withoutMessages(docs: Array<{ doc: Document; path: string }>): Array<{ doc: Document; path: string }> {
  return docs.filter((d) => detectTypeFromPath(d.path) !== 'message')
}

// -----------------------------------------------------------------------------
// ChatContext
// -----------------------------------------------------------------------------

export default class ChatContext {
  private readonly today: PlainDate
  private readonly days: number
  private readonly baseDir: string
  private maxTokens: number
  /** The session's transcript, lineage, and their reply threads stay out of automatic retrieval. */
  private readonly ownPaths = new Set<string>()
  private readonly ownReplyDirs = new Set<string>()
  private readonly summaryBaseline: boolean
  private readonly producers: ContextProducers
  private readonly onProgress?: (event: ContextProgressEvent) => void
  private readonly fetchContext: typeof fetchContextFromServer
  private readonly logError: (entry: AIErrorEntry) => Promise<void>
  private readonly dayLabel: (path: string) => string | undefined

  private collection: DomainCollection | null = null
  private contextPaths: string[] = []
  private readonly readsByDocument = new WeakMap<Document, AttachmentRead[]>()
  /** Only attachments from records admitted to the current context. */
  attachmentReads: readonly AttachmentRead[] = []
  private queries: string[] = []
  private provenance = new Map<string, DocProvenance>()
  private topicTerms: string[] = []
  private pinnedPaths: ReadonlySet<string> = new Set()
  /** Documents the person pinned in or kept out by hand — absolute paths, honored every rebuild. */
  private userPins = new Set<string>()
  private userExcludes = new Set<string>()
  /** Saved chats in the universe whole, pinned by hand, where retrieval brings only their cards. */
  private wholeChats = new Set<string>()
  /**
   * The user-stated window from turn 1, when the question named one. While
   * set, every rebuild admits with the sweep-stratified policy — evolve
   * turns inherit it, because the stated window governs the conversation,
   * not just the turn that stated it.
   */
  private sweep: { since: string; until?: string; start?: string } | null = null
  private contextLog: ContextTurnLog[] = []
  private turnNumber = 0
  // Context failures for the current turn. Reset when a turn starts (both
  // first-turn and evolve paths), recorded into the turn's ContextTurnLog
  // entry by rebuild, and returned for the host to surface — the chat used
  // to swallow these and answer from silently thinner context.
  private turnErrors: string[] = []
  /** Capped query results this turn, recorded into the turn's stats. */
  private turnTruncations: QueryTruncation[] = []
  /** Stats of the last computed rebuild — quiet turns log them as reused. */
  private lastStats: TurnStats | undefined
  /** Every document the model has seen this session — admitted once, kept for the session. */
  private shipped = new Set<string>()
  /** The documents the context segment renders; everything else shipped rides the history as additions. */
  private segment = new Set<string>()
  /**
   * The room a request last left for documents, once one had to be refitted. It holds for the rest
   * of the session: without it the next rebuild assembled to the whole budget again, read the
   * dropped documents back in as additions, and the following request was refitted again.
   */
  private fitted: number | undefined

  constructor(opts: ChatContextOptions) {
    this.today = opts.today
    this.days = opts.days
    this.baseDir = opts.baseDir
    this.maxTokens = opts.maxTokens ?? 300_000
    for (const file of [...(opts.ownChatPath ? [opts.ownChatPath] : []), ...(opts.ancestors ?? [])])
      this.excludeConversation(file)
    this.summaryBaseline = opts.summaryBaseline ?? false
    this.producers = opts.producers
    this.onProgress = opts.onProgress
    this.fetchContext = opts.fetchContext ?? fetchContextFromServer
    this.logError = opts.logError ?? logAIError
    this.dayLabel = createDayLabeler(opts.today)
  }

  private contextCollection(docs: Array<{ path: string; doc: Document }>): DomainCollection {
    // Baseline, additional queries and resumed sessions can all bring memory in as a regular document.
    const eligible = docs.filter(
      ({ path: file, doc }) =>
        !('/' + file).includes(MEMORY_PATH_SEGMENT) || (!doc.yamlError && availableMemoryDocument(doc.yaml)),
    )
    const prepared = eligible.map((entry) => {
      const reads = documentAttachmentReads(
        path.isAbsolute(entry.path) ? path.relative(this.baseDir, entry.path) : entry.path,
        entry.doc,
      )
      if (reads.length === 0) return entry
      const doc = withAttachmentInputs(entry.doc, reads)
      this.readsByDocument.set(doc, reads)
      return { path: entry.path, doc }
    })
    return DomainCollection.fromDocuments(prepared, null, { depth: 0 })
  }

  /**
   * Read the given files from disk and merge them into the collection as the
   * context reads them (chatCard.ts): comments and transcript sections
   * stripped, a saved chat as its card unless `wholeChats`. Builds
   * DomainCollection without a local MarkdownStore.
   */
  private async mergePathsIntoCollection(
    paths: string[],
    existing: DomainCollection | null,
    opts: { wholeChats?: boolean } = {},
  ): Promise<DomainCollection | null> {
    if (paths.length === 0) return existing
    const docs: Array<{ doc: Document; path: string }> = []
    for (const filePath of paths) {
      try {
        const content = await readTextFile(filePath)
        docs.push({ doc: contextDocument(filePath, content, { wholeChat: opts.wholeChats }), path: filePath })
      } catch (err) {
        // Skip unreadable files
        console.warn(`[ai:chat] skipping context file ${filePath}: ${(err as Error).message}`)
      }
    }
    if (docs.length === 0) return existing
    const newCollection = this.contextCollection(docs)
    return existing ? existing.merge(newCollection) : newCollection
  }

  /** Universe paths as of the last rebuild (what the model would see). */
  get paths(): string[] {
    return this.contextPaths
  }

  /** The per-turn context log, for serialization on save. */
  get log(): ContextTurnLog[] {
    return this.contextLog
  }

  /** The token budget the next rebuild assembles within. */
  get budget(): number {
    return this.maxTokens
  }

  /** Change the budget. It governs the next rebuild; reassemble() applies it at once. */
  /** Zero closes the notebook: turns read nothing and query nothing until a budget opens it again. */
  setBudget(tokens: number): void {
    // Another budget comes with another model and starts over: a request that cannot hold it is
    // refitted again. The budget already in force changes nothing; a host restates it when it reopens a chat.
    if (tokens !== this.maxTokens) this.fitted = undefined
    this.maxTokens = tokens
  }

  /** What a rebuild assembles within: the budget, or less once a request could not hold it. */
  private get room(): number {
    return Math.min(this.maxTokens, this.fitted ?? Infinity)
  }

  /** A new conversation gains its storage identity when a branch or reply thread pins its title. */
  excludeConversation(file: string): void {
    const absolute = path.resolve(file)
    this.ownPaths.add(absolute)
    this.ownReplyDirs.add(`${replyThreadsDir(absolute)}${path.sep}`)
  }

  // ---------------------------------------------------------------------------
  // Session setup — exactly one of seedBaseline/restore runs per session
  // ---------------------------------------------------------------------------

  /**
   * Fresh session: gather the baseline universe from the notebook service —
   * today's documents, the previous days' activity, goals, pending and
   * in-force decisions and those made in the last few weeks, and the AI memory store (ai/memory/).
   */
  async seedBaseline(): Promise<SeedReport> {
    const prevStart = this.today.addDays(-(this.days - 1))
    const yesterday = this.today.addDays(-1)

    // pathContains scopes the date sweeps to the time tree: project folder
    // files carry created: dates too, and large project docs in a date
    // sweep cost seconds of serialize for content the query-targeted rel
    // path (ai:context:files) is meant to fetch when relevant.
    let t0 = performance.now()
    const [todayDocsRaw, prevDocsRaw, goalDocs, pendingDocs, inForceDocs, recentDocs, awaitingDocs, memoryDocs] =
      await Promise.all([
        this.fetchContext(`{ documents(where: { date: "${this.today}", pathContains: "/time/" }) { path } }`, 1),
        this.fetchContext(
          `{ documents(where: { dateGte: "${prevStart}", dateLte: "${yesterday}", pathContains: "/time/" }) { path } }`,
          0,
        ),
        this.fetchContext(`{ goals(where: { status: "active" }) { path } }`, 0),
        this.fetchContext(`{ decisions(where: { pending: true }) { path } }`, 0),
        // A decision in force still binds what the person does, so it rides along like a goal.
        this.fetchContext(`{ decisions(where: { inForce: true }) { path } }`, 0),
        // A call made in the last few weeks rides along too, so what it calls for is not dropped.
        this.fetchContext(
          `{ decisions(where: { decidedGte: "${this.today.addDays(-DecisionDocument.RECENTLY_DECIDED_DAYS)}" }) { path } }`,
          0,
        ),
        // So does a made call whose first step is not done yet, however long ago it was made.
        this.fetchContext(`{ decisions(where: { awaitingFirstStep: true }) { path } }`, 0),
        // The AI's cross-session memories join the universe UNPINNED: unlike
        // goals they must compete — the s4 scorer's lexical channel surfaces
        // the on-topic ones and the floor sheds the rest. Preference-kind
        // memories additionally ride the system prompt (host-rendered), which
        // this universe copy does not replace.
        this.fetchContext(`{ documents(where: { pathContains: "${MEMORY_PATH_SEGMENT}" }) { path } }`, 0),
      ])
    const fetchMs = performance.now() - t0
    // An archived decision is done with, and one in force or still pending is already here.
    const decisionDocs = [
      ...pendingDocs,
      ...inForceDocs,
      ...recentDocs.filter((d) => !d.path.includes('/archived/')),
      ...awaitingDocs,
    ].filter((d, at, all) => all.findIndex((other) => other.path === d.path) === at)

    const todayDocs = this.summaryBaseline ? withoutMessages(todayDocsRaw) : todayDocsRaw

    // Group previous day docs by date and apply per-day strategy. Week- and
    // month-level docs (the week plan, a week summary) are real context but
    // belong to no single day, so the per-day summary policy never applies
    // to them — they seed whole alongside whatever the grouping keeps.
    const byDate = new Map<string, Array<{ doc: Document; path: string }>>()
    const spanDocs: Array<{ doc: Document; path: string }> = []
    for (const d of prevDocsRaw) {
      if (!d.path.includes('/time/')) continue
      const info = parseTimePath(d.path)
      if (!info) continue
      if (info.kind !== 'day') {
        spanDocs.push(d)
        continue
      }
      const date = info.date.toString()
      const list = byDate.get(date) ?? []
      list.push(d)
      byDate.set(date, list)
    }

    const prevDocs: Array<{ doc: Document; path: string }> = []
    const yesterdayKey = yesterday.toString()
    for (const [date, files] of byDate) {
      // The opt-in summary baseline exempts yesterday: like today it seeds
      // whole (minus message bodies) — recent enough that conversations
      // usually need the raw record, summarized or not.
      const exempt = this.summaryBaseline && date === yesterdayKey
      const hasSummary = files.some((f) => f.path.endsWith('/summary.md'))
      if (hasSummary && !exempt) {
        // Summary replaces raw activity, but journals and AI chats carry
        // context the summary doesn't (mirrors journal:new's gatherContext)
        prevDocs.push(
          ...files.filter(
            (f) => f.path.endsWith('/summary.md') || f.path.includes('/journal/') || isAIChatPath(f.path),
          ),
        )
      } else if (this.summaryBaseline && !exempt) {
        // No summary under the lean baseline: the day.md ledger stands in —
        // it links every artifact of the day, so query evolution can still
        // reach anything dropped here.
        prevDocs.push(...files.filter((f) => f.path.endsWith('/day.md')))
      } else {
        // Yesterday's exemption keeps the raw day, not the message flood.
        prevDocs.push(...(exempt ? withoutMessages(files) : files))
      }
    }
    prevDocs.push(...spanDocs)

    // Deduplicate all docs by path
    const seen = new Set<string>()
    const allDocs: Array<{ doc: Document; path: string }> = []
    for (const d of [...todayDocs, ...prevDocs, ...goalDocs, ...decisionDocs, ...memoryDocs]) {
      if (!seen.has(d.path) && !this.isOwnChat(d.path)) {
        seen.add(d.path)
        allDocs.push(d)
      }
    }

    // Goals and pending, in-force or recently made decisions are the strategic spine — never prune them.
    // Unpinned they cap at score 8 (flat recency 3 + type 5) and lose to any
    // query-boosted (+10) document when the token budget forces pruning.
    // The current week's plan is pinned with them: it governs the whole
    // week's conversations. Pinning the path is a no-op when no plan exists.
    const pinned = new Set([...goalDocs, ...decisionDocs].map((d) => d.path))
    pinned.add(this.weekPlanPath())
    this.pinnedPaths = pinned

    t0 = performance.now()
    this.collection = allDocs.length > 0 ? this.contextCollection(allDocs) : null
    const collectionMs = performance.now() - t0
    this.contextPaths = this.collection?.paths ?? []

    return {
      counts: {
        // Raw sweep sizes, like prev — the deduped universe size is `size`.
        today: todayDocsRaw.length,
        prev: prevDocsRaw.length,
        goals: goalDocs.length,
        decisions: decisionDocs.length,
        memory: memoryDocs.length,
      },
      fetchMs,
      collectionMs,
      size: this.contextPaths.length,
    }
  }

  /**
   * Resumed session with a context log: restore the recorded universe
   * exactly — no fresh baseline injection. New documents enter only through
   * the normal evolve path afterward. The rebuild is not recorded: it must
   * not append a duplicate entry for an already-recorded turn.
   */
  async restore(state: ResumeState): Promise<RestoreReport> {
    // Carry the recorded log state forward so a re-save appends rather
    // than restarts, and turn numbering continues where it left off.
    this.contextLog.push(...state.contextLog)
    this.queries = [...state.queries]
    this.turnNumber = state.lastTurn

    // A session whose requests had to be refitted keeps the room they left.
    this.fitted = state.contextLog.findLast((entry) => entry.stats)?.stats?.requestBudget

    // Re-arm the sweep policy the recorded session was running — the stated
    // window governs the conversation, resumed or not.
    for (let i = state.contextLog.length - 1; i >= 0; i--) {
      const stats = state.contextLog[i].stats
      if (stats?.sweep) {
        const [since, until] = stats.sweep.split('..')
        this.sweep = { since, ...(until ? { until } : {}), ...(stats.sweepFrom ? { start: stats.sweepFrom } : {}) }
        break
      }
    }

    const resolution = await resolveUniverse(state.universePaths, this.baseDir)
    this.collection = await this.mergePathsIntoCollection(
      this.excludeOwnChat(resolution.resolved.map((r) => path.join(this.baseDir, r))),
      null,
    )
    // The recorded goals/decisions keep their never-prune pinning on resume,
    // as does the current week's plan when the universe carries it.
    this.pinnedPaths = new Set([
      ...resolution.resolved
        .filter((r) => r.startsWith('goals/') || r.startsWith('decisions/'))
        .map((r) => path.join(this.baseDir, r)),
      this.weekPlanPath(),
    ])
    // Recorded diffs are the docs queries added in the original session,
    // so they re-seed the retrieval evidence. Result-set sizes weren't
    // recorded; each diff's own length stands in for selectivity —
    // understating evidence rather than inventing it. Turn-1 query hits
    // sit in the universe beside the baseline; their records carry the
    // tier they were retrieved at, which re-seeds them too — admission
    // is by evidence, and a resumed chat must not lose what its first
    // question found.
    for (const entry of state.contextLog) {
      for (const r of entry.universe ?? []) {
        if (!r.prov) continue
        const abs = path.join(this.baseDir, r.path)
        if (!this.provenance.has(abs)) this.provenance.set(abs, { tier: r.prov, hits: 1, lastHitTurn: entry.turn })
      }
      if (!entry.diff || entry.diff.length === 0) continue
      const diffPaths = entry.diff.map((r) => path.join(this.baseDir, r.path))
      this.recordRetrieval(diffPaths, entry.diff.length, entry.turn)
    }
    const recentUser = state.conversation
      .filter((m) => m.role === 'user')
      .slice(-3)
      .map((m) => m.content)
      .reverse()
    this.topicTerms = extractTopicTerms(recentUser.join('\n') || undefined, this.queries)

    return { resolution, rebuild: this.rebuild(undefined, false) }
  }

  // ---------------------------------------------------------------------------
  // Turns
  // ---------------------------------------------------------------------------

  /** External conversations occupy turn numbers without running this retrieval pipeline. */
  continueAfter(turn: number): void {
    this.turnNumber = Math.max(this.turnNumber, turn)
  }

  /**
   * The first gathering turn: produce the initial query from the question
   * and merge its results. Turn 1 of a session that read from the start;
   * a later turn when the notebook opened after closed turns, which count.
   */
  async firstTurn(userMessage: string): Promise<TurnContextReport> {
    this.turnNumber++
    this.turnErrors = []
    this.turnTruncations = []
    if (this.maxTokens === 0) return this.closedTurn()

    let newPaths: string[] | undefined
    try {
      const produced = await this.producers.produceInitialQuery(userMessage)
      if (produced.ok && produced.value.truncations?.length) {
        // ai:context:files already printed the warning; record for the log.
        this.turnTruncations.push(...produced.value.truncations)
      }
      // A stated window arms the sweep policy even when the query itself
      // returned nothing — the baseline universe still admits stratified.
      if (produced.ok && produced.value.since) {
        this.sweep = {
          since: produced.value.since,
          ...(produced.value.until ? { until: produced.value.until } : {}),
          ...(produced.value.start ? { start: produced.value.start } : {}),
        }
      }
      if (produced.ok && produced.value.query) {
        this.queries.push(produced.value.query)
        this.onProgress?.({ type: 'context-queries', turn: this.turnNumber, queries: [...this.queries] })
      }
      if (produced.ok && produced.value.paths.length > 0) {
        const fetched = await this.withLineage(this.excludeOwnChat(produced.value.paths))
        // Selectivity from the raw result size — excluding the own chat
        // doesn't change how targeted the query was.
        this.recordRetrieval(fetched, produced.value.paths.length)
        newPaths = fetched
        this.collection = await this.mergePathsIntoCollection(fetched, this.collection)
      } else if (!produced.ok) {
        // The producer already logged the query + GraphQL errors; record the pipeline impact
        this.turnErrors.push(produced.message)
        await this.logError({
          source: 'ai:chat',
          stage: 'context:files',
          message: produced.message,
          question: userMessage,
        })
      }
    } catch (err) {
      const message = (err as Error).message
      this.turnErrors.push(message)
      await this.logError({ source: 'ai:chat', stage: 'context:files', message, question: userMessage })
    }

    // Terms come from the question even when the query pipeline failed —
    // lexical scoring still works over the baseline universe.
    this.topicTerms = extractTopicTerms(userMessage, this.queries)
    const rebuilt = this.rebuild(newPaths, true)
    this.ensureErrorEntry()
    return { rebuilt, errors: [...this.turnErrors] }
  }

  /**
   * Turns 2+: evolve the query set if the conversation direction shifted,
   * execute whatever queries are genuinely new, and reassemble when
   * anything changed. An unchanged turn returns no rebuild — the host's
   * context prompt stays byte-identical and prompt-cached (decay defers to
   * the next real rebuild, where turns-since-last-hit catches up at once).
   * The quiet turn still logs the reused partition's stats (`reused`) so
   * it stays distinguishable from a broken turn, which logs errors and no
   * stats.
   */
  async evolveTurn(userMessage: string, recentConversation: ConversationMessage[]): Promise<TurnContextReport> {
    this.turnNumber++
    this.turnErrors = []
    this.turnTruncations = []
    if (this.maxTokens === 0) return this.closedTurn()

    let rebuilt: RebuildReport | undefined
    try {
      const evolved = await this.producers.evolveQueries(userMessage, [...this.queries], recentConversation)
      if (evolved.ok && evolved.value.changed && evolved.value.queries.length > 0) {
        this.onProgress?.({ type: 'queries-changed' })
        const prevQuerySet = new Set(this.queries)
        this.queries = evolved.value.queries
        this.onProgress?.({ type: 'context-queries', turn: this.turnNumber, queries: [...this.queries] })

        // Only execute queries that are actually new or modified
        const newQueries = evolved.value.queries.filter((q) => !prevQuerySet.has(q))
        if (newQueries.length === 0) {
          this.onProgress?.({ type: 'no-new-queries' })
        }

        const allNewPaths: string[] = []
        for (const query of newQueries) {
          try {
            const executed = await this.producers.executeQuery(query)
            if (executed.ok && executed.value.truncations?.length) {
              // Composed markdown:sel printed nothing — the host surfaces this.
              this.turnTruncations.push(...executed.value.truncations)
              this.onProgress?.({ type: 'truncated', items: executed.value.truncations })
            }
            if (executed.ok && executed.value.paths.length > 0) {
              const fetched = await this.withLineage(this.excludeOwnChat(executed.value.paths))
              this.recordRetrieval(fetched, executed.value.paths.length)
              allNewPaths.push(...fetched)
              this.collection = await this.mergePathsIntoCollection(fetched, this.collection)
            } else if (!executed.ok) {
              // The producer already logged the query + GraphQL errors
              this.turnErrors.push(executed.message)
            }
          } catch (err) {
            const message = (err as Error).message
            this.turnErrors.push(message)
            await this.logError({
              source: 'ai:chat',
              stage: 'context:evolve:query',
              message,
              query,
              question: userMessage,
            })
          }
        }

        // Evidence was recorded per query execution above. Terms follow
        // the current queries plus the recent conversation window — the
        // current message alone loses subjects still under discussion
        // (a drafting turn that stops naming the person it is about),
        // while old queries dropping out still tracks real drift.
        const recentUser = recentConversation
          .filter((m) => m.role === 'user')
          .map((m) => m.content)
          .reverse()
        this.topicTerms = extractTopicTerms([userMessage, ...recentUser].join('\n'), this.queries)
        rebuilt = this.rebuild(allNewPaths, true)
      } else if (evolved.ok) {
        if (this.queries.length > 0) {
          this.onProgress?.({ type: 'context-queries', turn: this.turnNumber, queries: [...this.queries] })
        }
      } else {
        this.turnErrors.push(evolved.message)
        await this.logError({
          source: 'ai:chat',
          stage: 'context:evolve',
          message: evolved.message,
          question: userMessage,
        })
      }
    } catch (err) {
      const message = (err as Error).message
      this.turnErrors.push(message)
      await this.logError({ source: 'ai:chat', stage: 'context:evolve', message, question: userMessage })
    }

    // A quiet turn reuses the previous partition. Record that reuse — the
    // carried stats describe the context as shipped this turn — so quiet
    // turns stay distinguishable from broken ones in the saved log.
    // Per-turn events (truncated) belong to the rebuild that saw them.
    if (!rebuilt && this.turnErrors.length === 0 && this.lastStats) {
      const { truncated: _truncated, ...carried } = this.lastStats
      this.contextLog.push({
        turn: this.turnNumber,
        queries: [...this.queries],
        stats: { ...carried, reused: true },
      })
    }

    this.ensureErrorEntry()
    return { rebuilt, errors: [...this.turnErrors] }
  }

  /**
   * A turn under a zero budget: the notebook is closed, so nothing is read
   * and nothing is queried. The turn still logs — zero kept under a zero
   * budget is how the story tells a closed turn from a recording gap — and
   * the last open assembly stays as it was for when the budget returns.
   */
  private closedTurn(): TurnContextReport {
    this.contextLog.push({
      turn: this.turnNumber,
      queries: [...this.queries],
      stats: { kept: 0, pruned: 0, excluded: 0, docTokens: 0, budget: 0 },
    })
    return { errors: [] }
  }

  /**
   * A turn the preflight judged needs nothing new from the notebook: no
   * query, no rebuild. Before any assembly, nothing is read at all; after
   * one, the last assembly stays as the model saw it — a follow-up keeps
   * what the conversation was about — and the log records the reuse with
   * the verdict behind it.
   */
  skippedTurn(preflight: PreflightVerdict): TurnContextReport {
    this.turnNumber++
    this.turnErrors = []
    this.turnTruncations = []
    let stats: TurnStats = { kept: 0, pruned: 0, excluded: 0, docTokens: 0, budget: this.maxTokens }
    if (this.lastStats) {
      const { truncated: _truncated, ...carried } = this.lastStats
      stats = { ...carried, reused: true }
    }
    this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries], stats, preflight })
    return { errors: [] }
  }

  /** The preflight's verdict on this turn's message, on its log entry — a turn that read still says what the judge thought. */
  recordPreflight(preflight: PreflightVerdict): void {
    const entry = this.contextLog.findLast((e) => e.turn === this.turnNumber)
    if (entry) entry.preflight = preflight
    else this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries], preflight })
  }

  /** Persist timing on this turn, never on an entry inherited from a resumed session. */
  recordTurnTiming(timing: TimingDetail): void {
    const entry = this.contextLog.findLast((e) => e.turn === this.turnNumber)
    if (entry) entry.timing = timing
    else this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries], timing })
  }

  /** The turn's token counts on its log entry — creating one when the turn changed no context. */
  recordTurnUsage(usage: TokenUsage): void {
    const entry = this.contextLog.findLast((e) => e.turn === this.turnNumber)
    if (entry) entry.usage = usage
    else this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries], usage })
  }

  /** The real size of the turn's first request, on its log entry. */
  recordTurnRequest(tokens: number): void {
    const entry = this.contextLog.findLast((e) => e.turn === this.turnNumber)
    if (entry) entry.requestTokens = tokens
    else this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries], requestTokens: tokens })
  }

  /** What the conversation held once the turn was done, on its log entry. */
  recordTurnHeld(tokens: number): void {
    const entry = this.contextLog.findLast((e) => e.turn === this.turnNumber)
    if (entry) entry.heldTokens = tokens
    else this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries], heldTokens: tokens })
  }

  recordTurnAdjustment(adjustment: ContextAdjustment): void {
    const entry = this.contextLog.findLast((e) => e.turn === this.turnNumber)
    if (entry) entry.adjustment = adjustment
  }

  /**
   * The settings the turn runs under, on its log entry — the model, preset,
   * and effort the host set, and the reading budget in force. Stamped before
   * the model runs, so a turn that fails, or a snapshot taken while the
   * answer is running, still says what it ran under; a thread may change
   * any of them between turns.
   */
  recordTurnSettings(profile: { model: string; preset?: string; effort?: Effort }): void {
    let entry = this.contextLog.findLast((e) => e.turn === this.turnNumber)
    if (!entry) {
      entry = { turn: this.turnNumber, queries: [...this.queries] }
      this.contextLog.push(entry)
    }
    entry.settings = {
      model: profile.model,
      ...(profile.preset !== undefined ? { preset: profile.preset } : {}),
      ...(profile.effort !== undefined ? { effort: profile.effort } : {}),
      contextTokens: this.maxTokens,
    }
  }

  /** Every turn keeps an entry, even when no context changed and no tool ran. */
  recordTurnTools(turnTools: ToolCallRecord[]): void {
    if (turnTools.length > 0) {
      let turnEntry: ContextTurnLog | undefined
      for (let i = this.contextLog.length - 1; i >= 0; i--) {
        if (this.contextLog[i].turn === this.turnNumber) {
          turnEntry = this.contextLog[i]
          break
        }
      }
      if (turnEntry) turnEntry.tools = turnTools
      else this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries], tools: turnTools })
    }

    if (!this.contextLog.some((e) => e.turn === this.turnNumber)) {
      this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries] })
    }
  }

  /** Drop the whole universe (the /no-context escape hatch). The next assembly starts a new segment. */
  clear(): void {
    this.collection = null
    this.contextPaths = []
    this.attachmentReads = []
    this.shipped.clear()
    this.segment.clear()
    this.wholeChats.clear()
  }

  // ---------------------------------------------------------------------------
  // By hand
  // ---------------------------------------------------------------------------

  /**
   * Pin a document in: it bypasses scoring and the budget, and joins the
   * universe if it wasn't there. A saved chat pinned by hand comes in whole,
   * over the card retrieval brought: the model has seen only the card, so
   * the whole chat ships again, as a newcomer.
   */
  async pin(relPath: string): Promise<void> {
    const abs = path.join(this.baseDir, relPath)
    if (isAIChatPath(abs) && !this.wholeChats.has(abs)) {
      const whole = await this.mergePathsIntoCollection([abs], null, { wholeChats: true })
      if (!whole) throw new Error(`no such document: ${relPath}`)
      // Of two copies at one depth, a merge keeps the receiver's.
      this.collection = this.collection ? whole.merge(this.collection) : whole
      this.wholeChats.add(abs)
      this.shipped.delete(abs)
      this.segment.delete(abs)
    } else if (!this.collection?.paths.includes(abs)) {
      // The merge skips what it cannot read; a pin on nothing is an error, not a silent no-op.
      const merged = await this.mergePathsIntoCollection([abs], this.collection)
      if (!merged?.paths.includes(abs)) throw new Error(`no such document: ${relPath}`)
      this.collection = merged
    }
    this.userExcludes.delete(abs)
    this.userPins.add(abs)
  }

  /** Keep a document out: cut every rebuild, whatever the scorer says. */
  exclude(relPath: string): void {
    const abs = path.join(this.baseDir, relPath)
    this.userPins.delete(abs)
    this.userExcludes.add(abs)
  }

  /** Withdraw a pin or an exclusion; the scorer decides again. */
  release(relPath: string): void {
    const abs = path.join(this.baseDir, relPath)
    this.userPins.delete(abs)
    this.userExcludes.delete(abs)
  }

  /**
   * Reassemble now, between turns, after a change by hand — a pin, an
   * exclusion, a new budget. Not a turn: nothing is logged. The person asked,
   * so the segment's own documents compete under the cap again (a smaller
   * budget takes effect at once); additions are history and stay.
   */
  reassemble(): RebuildReport {
    return this.rebuild(undefined, false, this.room, true)
  }

  /**
   * Refit retrieval for this request, preserving the preference and this
   * turn's provenance. Only the segment can give: additions already in the
   * history cannot be taken back, so they stay and the segment's documents
   * compete for what room the request leaves.
   */
  fitForRequest(tokens: number): RebuildReport {
    this.fitted = Math.min(this.room, tokens)
    const report = this.rebuild(undefined, false, this.fitted, true)
    const entry = this.contextLog.findLast((e) => e.turn === this.turnNumber)
    if (entry) {
      entry.stats = report.stats
      const records = new Map([...report.kept, ...report.cut].map((record) => [record.path, record]))
      if (entry.universe) entry.universe = entry.universe.map((record) => records.get(record.path) ?? record)
      else entry.pruned = report.cut
      if (entry.diff) entry.diff = entry.diff.map((record) => records.get(record.path) ?? record)
    }
    return report
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private excludeOwnChat(paths: string[]): string[] {
    return paths.filter((p) => !this.isOwnChat(p))
  }

  private isOwnChat(file: string): boolean {
    const absolute = path.resolve(file)
    return this.ownPaths.has(absolute) || [...this.ownReplyDirs].some((dir) => absolute.startsWith(dir))
  }

  /**
   * A branch admitted into context stands on its parent's turns, which its
   * file does not hold — so the parents come in with it, once each, the
   * session's own lineage aside. Anything that is not a chat passes through.
   */
  private async withLineage(paths: string[]): Promise<string[]> {
    const out = [...paths]
    const seen = new Set(paths)
    for (const p of paths) {
      if (!isAIChatPath(p)) continue
      for (const above of await ancestorsOf(p, this.baseDir)) {
        if (seen.has(above) || this.isOwnChat(above)) continue
        seen.add(above)
        out.push(above)
      }
    }
    return out
  }

  /**
   * The ambient core: a day's ledger or summary inside the baseline window
   * is in context without further evidence — one line per capture, the
   * digest of each day — so the model knows what the week held even when
   * the question names none of it. Everything else earns its place.
   */
  private isAmbientCore(file: string): boolean {
    const base = path.basename(file)
    if (base !== 'day.md' && base !== 'summary.md') return false
    const info = parseTimePath(file)
    if (info?.kind !== 'day') return false
    const start = this.today.addDays(-(this.days - 1))
    return PlainDate.compare(info.date, start) >= 0 && PlainDate.compare(info.date, this.today) <= 0
  }

  /**
   * Admission by evidence. A scored document ships when a query returned
   * it (any tier, any turn), when its lexical match clears the admission
   * bar, or when it is ambient core. Pinned documents never reach this
   * predicate; a stated window's reserve may still draw from the refused.
   */
  private admits(lexicalByPath: ReadonlyMap<string, number>): (s: ScoredItem) => boolean {
    return (s) =>
      this.provenance.has(s.item.path) ||
      (lexicalByPath.get(s.item.path) ?? 0) >= CHAT_SCORE.admissionLex ||
      this.isAmbientCore(s.item.path)
  }

  /** Absolute path of the current week's plan — pinned whenever the universe has it. */
  private weekPlanPath(): string {
    return path.join(this.baseDir, 'time', weekDir(this.today), 'week.md')
  }

  /**
   * Reserve options for the sweep-stratified admission policy, when a
   * user-stated window is armed: month slices over [today − since,
   * until ‖ today], sliced by the day-path date; docs off the time tree
   * (or outside the window) compete normally. Returns undefined — plain
   * rank admission — without a sweep or when the window fails to resolve.
   */
  private sweepReserve(): ReserveOptions | undefined {
    if (!this.sweep) return undefined
    let start: PlainDate
    let end: PlainDate
    try {
      // The stated start is exact; the duration-derived start is the
      // fallback (an over-generous duration would reserve months before
      // the window the user named).
      start = this.sweep.start ? PlainDate.from(this.sweep.start) : this.today.addDays(-parseDuration(this.sweep.since))
      end = this.sweep.until ? PlainDate.from(this.sweep.until) : this.today
    } catch {
      return undefined
    }
    return {
      sliceOf: (item) => {
        const info = parseTimePath(item.path)
        if (info?.kind !== 'day') return null
        if (PlainDate.compare(info.date, start) < 0 || PlainDate.compare(info.date, end) > 0) return null
        return info.date.toString().slice(0, 7)
      },
      maxDocs: CHAT_SCORE.sweepReserveDocs,
      maxTokens: CHAT_SCORE.sweepReserveTokens,
    }
  }

  /**
   * Record retrieval evidence for query-returned paths. Evidence
   * accumulates over what queries actually returned — never the whole
   * universe, which would hand every document the same boost and let the
   * recency baseline outrank deliberate retrieval (the old binary +10's
   * failure mode). Alias-repeated paths within one execution count once;
   * `hits` counts distinct executions.
   */
  private recordRetrieval(paths: string[], resultSize: number, turn = this.turnNumber): void {
    const tier = tierForResultSize(resultSize)
    for (const p of new Set(paths)) {
      const prev = this.provenance.get(p)
      this.provenance.set(
        p,
        prev
          ? { tier: strongerTier(prev.tier, tier), hits: prev.hits + 1, lastHitTurn: turn }
          : { tier, hits: 1, lastHitTurn: turn },
      )
    }
  }

  private relPath(p: string): string {
    return p.startsWith(this.baseDir) ? p.slice(this.baseDir.length + 1) : p
  }

  /**
   * Log record for a scored doc with its explainable score parts: the
   * lexical component when it contributed, and the retrieval tier when
   * queries returned the doc. Scores round for log legibility; ranking
   * uses the raw values.
   */
  private scoredRecord(s: ScoredItem, lexicalByPath: ReadonlyMap<string, number>): ContextDocRecord {
    const rec: ContextDocRecord = {
      path: this.relPath(s.item.path),
      score: Math.round(s.score * 100) / 100,
      tokens: s.tokens,
    }
    const lex = lexicalByPath.get(s.item.path) ?? 0
    if (lex >= 0.05) rec.lex = Math.round(lex * 10) / 10
    const prov = this.provenance.get(s.item.path)
    if (prov) rec.prov = prov.tier
    return rec
  }

  /**
   * A turn whose pipeline failed outright never reaches rebuild, so its
   * errors would vanish from the saved log — record a minimal entry.
   */
  private ensureErrorEntry(): void {
    if (this.turnErrors.length > 0 && this.contextLog.at(-1)?.turn !== this.turnNumber) {
      this.contextLog.push({ turn: this.turnNumber, queries: [...this.queries], errors: [...this.turnErrors] })
    }
  }

  /**
   * Reassemble the context from the current universe and record the turn
   * log. Shipped documents are kept unconditionally (`fit` lets the segment's
   * own give way to the request); newly admitted ones compete for the room
   * the cap leaves, and join either the segment — on the first assembly —
   * or the additions the host delivers.
   */
  private rebuild(
    newPaths: string[] | undefined,
    record: boolean,
    requestBudget = this.room,
    fit = false,
  ): RebuildReport {
    const prevPaths = new Set(this.contextPaths)
    this.contextPaths = this.collection?.paths ?? []

    let activityMarkdown: string | null = null
    let additionsMarkdown: string | null = null
    const joined: ContextDocRecord[] = []
    let turnStats: TurnStats | undefined
    // Typed record for every universe path — shipped docs carry a score
    // (or pinned), cut docs additionally say why. One map serves the
    // turn-1 universe list, the diff, and the pruned snapshot.
    const docRecords = new Map<string, ContextDocRecord>()
    const cutRecords: ContextDocRecord[] = []

    if (this.collection) {
      const { scorer, lexicalByPath } = createChatScorer({
        today: this.today,
        collection: this.collection,
        terms: this.topicTerms,
        provenance: this.provenance,
        turn: this.turnNumber,
      })
      // What the model has seen stays: a shipped document is never taken
      // back within the session. A request refit is the one exception, and
      // only for the segment — additions are history and cannot be edited.
      const held = fit ? new Set([...this.shipped].filter((p) => !this.segment.has(p))) : this.shipped
      const shippedAware: Scorer = (item) => (held.has(item.path) ? keepAlways('shipped') : scorer(item))
      const assembler = ContextAssembler.from(this.collection, {
        scorer: withExcludedPaths(
          withPinnedPaths(shippedAware, new Set([...this.pinnedPaths, ...this.userPins])),
          this.userExcludes,
          'excluded by you',
        ),
        maxTokens: requestBudget,
        eligible: this.admits(lexicalByPath),
        reserve: this.sweepReserve(),
      })
      const render = (paths: ReadonlySet<string>) =>
        assembler.toMarkdown({ relativeTo: this.baseDir, delimited: true, label: this.dayLabel, only: paths })
      this.attachmentReads = assembler.kept.flatMap(({ item }) => this.readsByDocument.get(item.doc) ?? [])
      const keptPaths = new Set(assembler.kept.map((s) => s.item.path))
      const joinedPaths = new Set([...keptPaths].filter((p) => !this.shipped.has(p)))
      if (this.segment.size === 0) {
        // The first assembly: the segment carries everything kept.
        this.segment = new Set(keptPaths)
        activityMarkdown = render(this.segment)
      } else {
        // A refit may drop segment documents from this request; a plain
        // rebuild keeps the segment as it was and renders the newcomers apart.
        if (fit) this.segment = new Set([...this.segment].filter((p) => keptPaths.has(p)))
        activityMarkdown = render(this.segment)
        if (joinedPaths.size > 0) additionsMarkdown = render(joinedPaths)
      }
      if (fit) for (const p of this.shipped) if (!keptPaths.has(p)) this.shipped.delete(p)
      for (const p of keptPaths) this.shipped.add(p)
      const reservedPaths = new Set(assembler.reserved.map((s) => s.item.path))
      for (const s of assembler.kept) {
        let rec: ContextDocRecord
        if (s.verdict.keep === 'always' && s.verdict.reason === 'shipped') {
          // Held for having shipped; the record still carries the score the evidence earns today.
          const inner = scorer(s.item)
          rec = this.scoredRecord({ ...s, score: inner.keep === 'scored' ? inner.score : 0 }, lexicalByPath)
        } else if (s.verdict.keep === 'always') {
          rec = { path: this.relPath(s.item.path), tokens: s.tokens, pinned: true }
        } else {
          rec = this.scoredRecord(s, lexicalByPath)
        }
        if (reservedPaths.has(s.item.path)) rec.via = 'reserve'
        docRecords.set(s.item.path, rec)
        if (joinedPaths.has(s.item.path)) joined.push(rec)
      }
      for (const s of assembler.pruned) {
        const rec: ContextDocRecord = { ...this.scoredRecord(s, lexicalByPath), cut: 'budget' }
        docRecords.set(s.item.path, rec)
        cutRecords.push(rec)
      }
      for (const s of assembler.floored) {
        const rec: ContextDocRecord = { ...this.scoredRecord(s, lexicalByPath), cut: 'floor' }
        docRecords.set(s.item.path, rec)
        cutRecords.push(rec)
      }
      for (const s of assembler.excluded) {
        const reason = s.verdict.keep === 'never' ? (s.verdict.reason ?? 'excluded') : 'excluded'
        const rec: ContextDocRecord = { path: this.relPath(s.item.path), tokens: s.tokens, cut: reason }
        docRecords.set(s.item.path, rec)
        cutRecords.push(rec)
      }
      // The scoring parameters in effect ride along in stats: recorded
      // scores and cuts are only interpretable against them, and none are
      // reconstructable from the transcript once they become tunable.
      turnStats = {
        kept: assembler.size,
        pruned: assembler.pruned.length,
        excluded: assembler.excluded.length,
        docTokens: assembler.totalTokens,
        budget: this.maxTokens,
        ...(requestBudget < this.maxTokens ? { requestBudget } : {}),
        scoring: SCORING,
      }
      if (this.sweep) {
        turnStats.policy = 'sweep-stratified'
        turnStats.sweep = this.sweep.until ? `${this.sweep.since}..${this.sweep.until}` : this.sweep.since
        if (this.sweep.start) turnStats.sweepFrom = this.sweep.start
      }
      if (this.summaryBaseline) turnStats.baseline = 'summary'
      // The bar a document without provenance had to clear, and how many
      // did not — the admission rule's parameters, beside the cuts it made.
      turnStats.floor = CHAT_SCORE.admissionLex
      turnStats.floored = assembler.floored.length
      if (this.turnTruncations.length > 0) {
        turnStats.truncated = [...this.turnTruncations]
      }
    }
    if (turnStats) this.lastStats = turnStats

    // Compute diff: files new to the universe this turn. Query results
    // repeat a path once per alias that matched it — dedupe within the
    // pass so the diff lists each new doc once.
    const turnDiff: ContextDocRecord[] = []
    if (newPaths) {
      const seen = new Set<string>()
      for (const p of newPaths) {
        if (prevPaths.has(p) || seen.has(p)) continue
        seen.add(p)
        turnDiff.push(docRecords.get(p) ?? { path: this.relPath(p), tokens: 0 })
      }
    }

    if (record) {
      const entry: ContextTurnLog = { turn: this.turnNumber, queries: [...this.queries] }
      if (turnStats) entry.stats = turnStats
      if (!this.contextLog.some((e) => e.universe)) {
        // The first assembly records the full universe, shipped and cut
        // alike — cut docs carry their reason inline, so it needs no
        // separate pruned section. Turn 1 as a rule; a later turn when the
        // notebook opened after closed turns.
        entry.universe = this.contextPaths
          .map((p) => docRecords.get(p) ?? { path: this.relPath(p), tokens: 0 })
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      } else {
        if (turnDiff.length > 0) entry.diff = turnDiff
        if (joined.length > 0) entry.added = joined
        if (cutRecords.length > 0) entry.pruned = cutRecords
      }
      if (this.turnErrors.length > 0) entry.errors = [...this.turnErrors]
      this.contextLog.push(entry)
    }

    return {
      activityMarkdown,
      additionsMarkdown,
      joined,
      stats: turnStats,
      added: turnDiff,
      kept: [...docRecords.values()].filter((r) => r.cut === undefined),
      cut: cutRecords,
      turn: this.turnNumber,
      collectionSize: this.collection?.size ?? 0,
      recorded: record,
    }
  }
}
