/**
 * The context log of a chat — versioned JSON recording what the context
 * pipeline did each turn. Resume depends on it: the recorded universe
 * (turn-1 `universe` plus every `diff` and `pruned` snapshot) and `queries`
 * are what let a later session restore the chat's context state instead of
 * re-deriving it.
 *
 * A saved chat keeps this JSON in a file of its own under Sky's state
 * (ChatStore/logFile.ts), never in the notebook. A crash snapshot, and a chat
 * saved before 2026-11-21, carries the same JSON as a single trailing
 * `<!-- CONTEXT-LOG ... -->` HTML comment in the transcript.
 *
 * The `version` field is for detection, not compatibility: the reader
 * supports the current version only, and anything else — a future version,
 * hand-mangled JSON, or the pre-JSON `<!-- TURN N ... -->` text format —
 * parses to "no log", so resume falls back to a fresh context gather.
 * Legacy `<!-- TURN` runs are still recognized structurally and split off
 * the body (their contents are never parsed) so old transcripts keep clean
 * conversations; an unreadable CONTEXT-LOG block stays inert in the body.
 *
 * Round-trip law: for writer-produced files,
 * `body + serializeContextLog(entries) === markdown`. Serialization is
 * deterministic (fixed key order, one line per record) and JSON is immune to
 * the notebook's whitespace normalizer — no line-trailing spaces exist, and
 * the parser tolerates a collapsed final newline. Any `-->` inside a string
 * value is escaped as `--\u003e` so it cannot terminate the comment early;
 * JSON.parse restores the original text, keeping the law exact.
 *
 * Fields grow within a version additively — v2 records gained the optional
 * `lex`/`prov` score parts with the Stage 2 scorer, stats gained the
 * operative scoring parameters (`budget`/`scoring`/`floor`/`floored` with
 * Stage 3, `baseline` with the opt-in summary baseline), and the
 * sweep-stratified admission added `policy`/`sweep` on stats plus `via` on
 * doc records — recorded because they are tunable and a logged score is
 * only interpretable against the parameters that produced it, and the
 * append-only delivery added `added` on entries (the docs that joined the
 * context after the first assembly), the memory distiller added `memory`
 * on entries (the session's ai/memory ops)
 * and the person-facts distiller added `people` (the session's profile ops),
 * and every entry carries `settings` — the model, preset, effort, and
 * reading budget the turn ran under, one object stamped before the model
 * runs, so a failed turn, or a snapshot taken while the answer is running,
 * still says what it ran under. (Logs written before 2026-09-17 carried
 * `model`, `preset`, and `effort` flat on the entry; every one on disk was
 * rewritten into `settings`, so the reader knows one shape.)
 * Optional fields never bump the version: the reader tolerates their
 * absence, and a bump would orphan resume for every transcript already on
 * disk.
 */

import type { TokenUsage } from '#shared/ai/usage.ts'
import type { QueryTruncation } from '#shared/models/DomainCollection/query/resolvers/shared.ts'
import type { MemoryOpOutcome } from '#shared/models/Memory/ops.ts'
import type { PersonOpOutcome } from '#shared/models/Person/write.ts'
import type { TimingDetail } from '#shared/timing/summary.ts'
import type { ContextAdjustment } from '#universal/ai/contextAdjustment.ts'
import type { Effort } from '#universal/ai/effort.ts'
import { readChatRecovery, type ChatRecovery } from '../../ChatStore/recovery.ts'
import type { ChatStatistics } from '../statistics.ts'

export const CONTEXT_LOG_VERSION = 2

/** How deliberately queries retrieved a doc, from result-set selectivity. */
export type RetrievalTier = 'targeted' | 'medium' | 'broad'

/** One document the context pipeline saw this turn. */
export interface ContextDocRecord {
  /** Notebook-relative path */
  path: string
  /** Scorer output; absent on pinned docs */
  score?: number
  /** Estimated tokens of the document's markdown */
  tokens: number
  /** Lexical topic-match part of the score (0–8); absent when ~0 */
  lex?: number
  /** Best retrieval-evidence tier; absent = baseline or expansion doc */
  prov?: RetrievalTier
  /** Pinned docs bypass scoring and the budget */
  pinned?: true
  /** Why the doc was NOT shipped: 'budget' or a scorer-verdict reason. Absent = shipped. */
  cut?: string
  /** How the doc was shipped when not by rank: 'reserve' = per-slice coverage guarantee */
  via?: 'reserve'
}

/** One tool call the model made during a turn. */
export interface ToolCallRecord {
  tool: string
  /** Short digest of the input (url, query, or stringified head) */
  input?: string
  outcome: 'ok' | 'error' | 'denied'
  /** Estimated tokens of the result fed back to the model */
  tokens?: number
}

export interface TurnStats {
  kept: number
  pruned: number
  excluded: number
  /** Estimated tokens of shipped document markdown (the assembler budget). Every count here is an estimate; hosts show them in the model's tokens. */
  docTokens: number
  /** Token budget ceiling in effect this turn, as the estimate */
  budget?: number
  /** Smaller admission budget needed for the complete model request; budget remains the user's allowance. */
  requestBudget?: number
  /** Scoring-semantics tag (see Chat/ChatContext/score.ts SCORING) */
  scoring?: string
  /** Baseline seeding strategy when not the default raw sweep (opt-in 'summary') */
  baseline?: string
  /** Admission policy when not the default score-rank walk ('sweep-stratified') */
  policy?: string
  /** The user-stated window driving a non-default policy, as `since` or `since..until` */
  sweep?: string
  /** Exact first day of the stated range, when the window resolved one */
  sweepFrom?: string
  /**
   * The admission bar this turn: the lexical evidence a document without
   * query provenance needed for a place (scoring 's5'). Under 's4' it was
   * the relative floor, floorFraction × top score.
   */
  floor?: number
  /** Docs refused this turn for want of evidence (their records carry cut: 'floor') */
  floored?: number
  /**
   * Query root fields whose results hit a cap this turn — the documents the
   * pipeline never saw. Without this, a capped gather reads as a complete one
   * when the log is inspected or a session resumes from it.
   */
  truncated?: QueryTruncation[]
  /**
   * This turn reused the previous rebuild's partition (a quiet turn:
   * queries unchanged, context byte-identical, prompt cache preserved).
   * The numbers describe the context as shipped this turn; per-turn events
   * (truncated) are not carried. Absent stats + errors = a broken turn.
   */
  reused?: boolean
}

/**
 * What a turn ran under. Stamped on its log entry before the reply, so a
 * turn that fails keeps it — a thread may change any of it between turns.
 */
export interface TurnSettings {
  /** The provider's model id; the frontmatter's `model:` names the one set when the file was saved */
  model: string
  /** The preset the model was chosen by, and its effective effort — independent of later edits to the preset */
  preset?: string
  effort?: Effort
  /** The reading budget as its estimate, 0 = notebook closed. `stats.budget` is the assembler's ceiling and is absent when no assembly ran. */
  contextTokens?: number
}

/**
 * What the preflight found, when the host ran one: the chance the message
 * needed the notebook, and whether the turn read nothing new on the
 * strength of it. Absent when no preflight ran.
 */
export interface PreflightVerdict {
  /** Probability, 0 to 1, that answering needed the person's notebook */
  needsNotebook: number
  /** The turn read nothing new: the probability fell under the line */
  skipped: boolean
  /** Which question was judged: `needs_notebook` before any reading, `needs_more` after one. Absent on the first day's logs. */
  question?: string
  /** The model that judged */
  model: string
  /** How long the judgment took, in milliseconds */
  ms: number
}

export interface ContextTurnLog {
  turn: number
  queries: string[]
  stats?: TurnStats
  /** Turn 1 only: the full gathered universe, shipped and cut alike */
  universe?: ContextDocRecord[]
  /** Turns 2+: docs queries added to the universe this turn */
  diff?: ContextDocRecord[]
  /**
   * Turns 2+: docs that joined the model's context this turn — delivered as
   * an addition with the person's message, never by rewriting the first
   * assembly. A superset of the kept part of `diff`: a baseline doc the
   * conversation moved onto appears here and not there. Resume takes the
   * universe from `universe` and `diff`; this field is the story's.
   */
  added?: ContextDocRecord[]
  /** Turns 2+: snapshot of docs currently cut by budget or verdict */
  pruned?: ContextDocRecord[]
  /** Tool calls the model made this turn */
  tools?: ToolCallRecord[]
  /**
   * Save-time memory distillation outcomes (ai/memory/ ops, applied and
   * skipped alike). Written as a fresh final entry appended at save — never
   * onto an entry a resume carried forward, which the resume write-back
   * self-check compares byte-for-byte.
   */
  memory?: MemoryOpOutcome[]
  /**
   * Save-time person-profile distillation outcomes (people/ ops, applied
   * and skipped alike). Rides the same appended final entry as `memory`.
   */
  people?: PersonOpOutcome[]
  /** Context-pipeline failures this turn (also in ai-errors.jsonl) */
  errors?: string[]
  /** The turn's token counts, every model step summed (also in ai-usage.jsonl per call) */
  usage?: TokenUsage
  /**
   * The turn's first model request as the provider counted it, every input
   * class summed — the real size of prompt, context and history together,
   * against which `stats.docTokens` is the estimate.
   */
  requestTokens?: number
  /**
   * What the conversation held once the turn was done: its last model request as the provider
   * counted it, and the reply to it. The page shows the newest one against the model's window.
   */
  heldTokens?: number
  /** Prompt-to-result elapsed time and individual calls; independent of transcript minute stamps. */
  timing?: TimingDetail
  /** The model, preset, effort, and reading budget this turn ran under */
  settings?: TurnSettings
  /** The preflight's verdict on the message, when the host ran one */
  preflight?: PreflightVerdict
  adjustment?: ContextAdjustment
}

const MARKER = '<!-- CONTEXT-LOG'

export interface ContextLogDetails {
  statistics?: ChatStatistics
  session?: ChatRecovery
}

/**
 * The log as JSON text, the same in a chat's log file and inside a
 * transcript's trailing comment: fixed key order, one record per line.
 */
export function contextLogJson(entries: ContextTurnLog[], details?: ContextLogDetails): string {
  const lines: string[] = ['{', `  "version": ${CONTEXT_LOG_VERSION},`, '  "turns": [']
  entries.forEach((entry, i) => {
    lines.push('    {')
    const fields: string[] = [`      "turn": ${entry.turn}`, stringArrayField('queries', entry.queries)]
    if (entry.stats) fields.push(`      "stats": ${JSON.stringify(entry.stats)}`)
    if (entry.universe && entry.universe.length > 0) fields.push(recordArrayField('universe', entry.universe))
    if (entry.diff && entry.diff.length > 0) fields.push(recordArrayField('diff', entry.diff))
    if (entry.added && entry.added.length > 0) fields.push(recordArrayField('added', entry.added))
    if (entry.pruned && entry.pruned.length > 0) fields.push(recordArrayField('pruned', entry.pruned))
    if (entry.tools && entry.tools.length > 0) fields.push(recordArrayField('tools', entry.tools))
    if (entry.memory && entry.memory.length > 0) fields.push(recordArrayField('memory', entry.memory))
    if (entry.people && entry.people.length > 0) fields.push(recordArrayField('people', entry.people))
    if (entry.errors && entry.errors.length > 0) fields.push(stringArrayField('errors', entry.errors))
    if (entry.usage) fields.push(`      "usage": ${JSON.stringify(entry.usage)}`)
    if (entry.requestTokens !== undefined) fields.push(`      "requestTokens": ${entry.requestTokens}`)
    if (entry.heldTokens !== undefined) fields.push(`      "heldTokens": ${entry.heldTokens}`)
    if (entry.timing) fields.push(`      "timing": ${JSON.stringify(entry.timing)}`)
    if (entry.settings) fields.push(`      "settings": ${JSON.stringify(entry.settings)}`)
    if (entry.preflight) fields.push(`      "preflight": ${JSON.stringify(entry.preflight)}`)
    if (entry.adjustment) fields.push(`      "adjustment": ${JSON.stringify(entry.adjustment)}`)
    lines.push(fields.join(',\n'))
    lines.push(i < entries.length - 1 ? '    },' : '    }')
  })
  lines.push('  ]')
  for (const key of ['statistics', 'session'] as const) {
    if (details?.[key] !== undefined) {
      lines[lines.length - 1] += ','
      lines.push(`  "${key}": ${JSON.stringify(details[key])}`)
    }
  }
  lines.push('}')
  return lines.join('\n')
}

/** The log as the trailing comment a crash snapshot carries; empty when there is nothing to record. */
export function serializeContextLog(entries: ContextTurnLog[], details?: ContextLogDetails): string {
  if (entries.length === 0 && !details) return ''

  // `-->` inside a string value would terminate the HTML comment early.
  // \u003e survives JSON.parse as `>`, so the escape is round-trip exact.
  const json = contextLogJson(entries, details).replaceAll('-->', '--\\u003e')
  return `\n\n${MARKER}\n${json}\n-->\n`
}

/** Strings one per line; empty stays inline so `queries: []` reads at a glance. */
function stringArrayField(name: string, values: string[]): string {
  if (values.length === 0) return `      "${name}": []`
  return `      "${name}": [\n${values.map((v) => `        ${JSON.stringify(v)}`).join(',\n')}\n      ]`
}

/** Records one per line — the log stays scannable at hundreds of documents. */
function recordArrayField(name: string, records: object[]): string {
  return `      "${name}": [\n${records.map((r) => `        ${JSON.stringify(r)}`).join(',\n')}\n      ]`
}

/**
 * Split a chat body into the conversation markdown and the parsed log.
 *
 * A CONTEXT-LOG block is recognized only when it starts at a line start and
 * its JSON parses at the current version — conversation text that merely
 * quotes the marker stays in the body, and a corrupted block is left in the
 * body untouched (HTML comments are invisible in rendered markdown and are
 * stripped before documents reach the model). Legacy `<!-- TURN` runs at
 * EOF are split off without being parsed.
 */
export function splitContextLog(markdown: string): {
  body: string
  entries: ContextTurnLog[]
  details?: ContextLogDetails
} {
  const v2 = findLogBlock(markdown)
  if (v2)
    return {
      body: trimBody(markdown.slice(0, v2.start)),
      entries: v2.entries,
      ...(v2.details ? { details: v2.details } : {}),
    }

  const legacyStart = legacyLogStartIndex(markdown)
  if (legacyStart !== -1) return { body: trimBody(markdown.slice(0, legacyStart)), entries: [] }

  return { body: markdown, entries: [] }
}

/**
 * The JSON text of the log a transcript carries as its trailing comment,
 * exactly as written, or null when it carries none that reads. What a move
 * to the chat's log file copies: every key, known to this version or not.
 */
export function embeddedContextLogJson(markdown: string): string | null {
  return findLogBlock(markdown)?.json ?? null
}

/** The serializer's separator newlines collapse back to the body's own single trailing newline. */
function trimBody(body: string): string {
  return body.replace(/\n+$/, '\n')
}

function findLogBlock(
  markdown: string,
): { start: number; json: string; entries: ContextTurnLog[]; details?: ContextLogDetails } | null {
  let from = 0
  let idx: number
  while ((idx = markdown.indexOf(MARKER, from)) !== -1) {
    const atLineStart = idx === 0 || markdown[idx - 1] === '\n'
    const headerEnd = idx + MARKER.length
    if (atLineStart && markdown[headerEnd] === '\n') {
      // Bun can silently fail a repeated-lookahead regex on large recovery
      // blocks. Scan delimiters directly so tool history cannot become a reply.
      // The writer escapes interior `-->`; only the first terminator may close it.
      const end = markdown.indexOf('-->', headerEnd + 1)
      if (end !== -1 && markdown[end - 1] === '\n' && /^\n*$/.test(markdown.slice(end + 3))) {
        const json = markdown.slice(headerEnd + 1, end - 1)
        const entries = parseContextLog(json)
        if (entries) return { start: idx, json, ...entries }
      }
    }
    from = idx + 1
  }
  return null
}

/** Read the log's JSON text; null for anything but the current version, as for JSON that does not parse. */
export function parseContextLog(text: string): { entries: ContextTurnLog[]; details?: ContextLogDetails } | null {
  try {
    const parsed = JSON.parse(text)
    if (parsed?.version !== CONTEXT_LOG_VERSION || !Array.isArray(parsed.turns)) return null
    for (const t of parsed.turns) {
      if (typeof t?.turn !== 'number' || !Array.isArray(t.queries)) return null
    }
    const session = readChatRecovery(parsed.session)
    const statistics =
      parsed.statistics && typeof parsed.statistics === 'object' ? (parsed.statistics as ChatStatistics) : undefined
    return {
      entries: parsed.turns as ContextTurnLog[],
      ...(session || statistics
        ? { details: { ...(session ? { session } : {}), ...(statistics ? { statistics } : {}) } }
        : {}),
    }
  } catch {
    return null
  }
}

// The pre-JSON format: an unbroken run of `<!-- TURN N ... -->` comments at
// EOF. Recognized so legacy transcripts keep clean conversation bodies, but
// never parsed — a chat carrying one resumes as if it had no log.
const LEGACY_BLOCK_PATTERN = /^(?:<!-- TURN \d+\n(?:(?!-->)[\s\S])*-->\n*)+$/

function legacyLogStartIndex(markdown: string): number {
  let from = 0
  let idx: number
  while ((idx = markdown.indexOf('<!-- TURN ', from)) !== -1) {
    const atLineStart = idx === 0 || markdown[idx - 1] === '\n'
    if (atLineStart && LEGACY_BLOCK_PATTERN.test(markdown.slice(idx))) return idx
    from = idx + 1
  }
  return -1
}
