/**
 * A research run: one agent per part of the notebook, all at once, then one
 * merge into the report the caller reads.
 *
 * The agents share whatever does not differ between them: the instructions
 * and the tool definitions (one prompt-cache prefix), the trace of the paths
 * they surface (the report's sources are its union), and the notebook store,
 * built once on the first query that returns documents. What they split is
 * the evidence: each reads an even share of the reading budget, so a run
 * reads no more of the notebook than one agent did. The request cap is not
 * split. The instructions are the same size for every agent, and cutting
 * their room down to the share could refuse a mission one agent ran fine.
 *
 * A caller may name the parts to search. An agent that is stopped, by its
 * share of the reading or by its step cap, says in its report what it was
 * stopped before reading. A part that names something comes back as
 * unfinished with those words, and the caller follows up on that part: the
 * new agent starts with an empty share of its own. Most agents use every
 * step they have, so an agent that names nothing left counts as finished.
 */

import { wrapLanguageModel } from 'ai'
import type { ResolvedModel } from '#shared/ai/models.ts'
import type { ChatEngineEvent } from '#shared/models/Chat/ChatEngine/mod.ts'
import { apiErrorMessage } from '#shared/models/Chat/ChatEngine/turnErrorMessage.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import truncate from '#shared/strings/truncate.ts'
import { thrownOutcome, TimingSpan } from '#shared/timing/mod.ts'
import { installTimingTelemetry } from '#shared/timing/sdk.ts'
import { timingSummary, type TimingSummary } from '#shared/timing/summary.ts'
import { runSourceAgent, type SourceAgentRun } from './agent.ts'
import { researchBudgetMiddleware } from './budget.ts'
import { mergeReports, type ReportStatus, type SourceReport } from './merge.ts'
import { RESEARCH_SOURCES, type ResearchSource, sourceMission } from './sources.ts'
import { createResearchTools, type ResearchToolsOptions, type ResearchTrace } from './tools.ts'

/** Tool steps each agent may take: its part needs a query or two, a read, and a repair. */
const AGENT_MAX_STEPS = 6
/** Hard cap on the returned report. The merge prompt asks for far less. */
const DIGEST_MAX_CHARS = 12_000
/** A failure's message is clamped as a turn error is, before it travels to a log or a caller. */
const MAX_ERROR_CHARS = 2000

export interface ResearchRunOptions {
  question: string
  purpose?: string
  /** The model every agent searches with. */
  model: ResolvedModel & { model: Exclude<ResolvedModel['model'], string> }
  /** Model settings for the final report. Voice and standalone runs use a higher effort for this step. */
  mergeModel: ResolvedModel
  /** The run's budget as researchBudget fitted it. */
  budget: { readingTokens: number; inputTokens: number }
  /** The parts to search: every part when absent. A part's share of the reading is the same either way. */
  sources?: readonly ResearchSource[]
  /** Every agent's prompt-cache segments: the caller's standing instructions, then research's system prompt. */
  instructions: string[]
  /** The merge's system prompt. */
  mergeInstructions: string
  /** What every agent's tools share. The run adds the trace, the store, the evidence share, and each part's roots. */
  tools: Omit<ResearchToolsOptions, 'trace' | 'contextTokens' | 'question' | 'roots'>
  /** The caller's Stop: it ends every agent and the merge. */
  signal?: AbortSignal
  shouldWrapUp?: () => boolean
  /** Every agent's engine events, as they happen. */
  onEvent?: (event: ChatEngineEvent) => void
}

export interface AgentFailure {
  source: ResearchSource
  message: string
}

/** A part whose search was stopped with something left to read, or failed: what a follow-up run is aimed at. */
export interface UnfinishedPart {
  /** The part's id, as a caller names it. */
  part: string
  status: Exclude<ReportStatus, 'complete'>
  /** What the agent said it was stopped before reading, in its own words. */
  left?: string
}

/**
 * What a report says its agent was stopped before reading: the words of its last `Unread:` line, null when the
 * line says nothing was left, undefined when the report has no such line. Pure — exported for tests.
 */
export function unreadOf(report: string): string | null | undefined {
  const lines = report.split('\n').flatMap((line) => {
    const found = /^\W*unread\W*:(.*)$/i.exec(line.trim())
    return found ? [found[1]!.replace(/[*_`]/g, '').trim()] : []
  })
  const last = lines.at(-1)
  if (last === undefined) return undefined
  return last === '' || /^(nothing|none|n\/a)\b/i.test(last) ? null : last
}

interface Merged {
  status: 'done'
  digest: string
  /** Every path any agent surfaced to its model, sorted. */
  sources: string[]
  /** Agents that failed while the others reported; the merged Coverage line names them. */
  failures: AgentFailure[]
  /** The parts that were stopped with something left to read, and the ones that failed, in the roster's order. */
  unfinished: UnfinishedPart[]
}

type Unfinished =
  | { status: 'stopped' }
  /** Every agent failed (`agents`, with the first failure's message), or the merge did. */
  | { status: 'failed'; stage: 'agents' | 'merge'; message: string; failures: AgentFailure[] }

export type ResearchOutcome = Unfinished | (Merged & { timing: TimingSummary })

function errorMessage(error: unknown): string {
  return truncate(apiErrorMessage(error), MAX_ERROR_CHARS)
}

function reportOf(
  source: ResearchSource,
  settled: PromiseSettledResult<SourceAgentRun>,
  outOfRoom: boolean,
): { report: SourceReport; unfinished?: UnfinishedPart } {
  if (settled.status === 'rejected') {
    const report: SourceReport = { source, status: 'failed', text: errorMessage(settled.reason) }
    return { report, unfinished: { part: source.id, status: 'failed' } }
  }
  const run = settled.value
  // Out of room comes before the step cap: an agent with no room left spends its last steps on results it is
  // not shown.
  const ended = run.stopped ? 'stopped' : outOfRoom ? 'out of room' : run.cutShort ? 'cut short' : 'complete'
  const left = unreadOf(run.text)
  // An agent stopped by its step cap that names nothing left has finished its search: nearly every agent uses
  // all its steps. One that ran out of room and wrote no Unread line still has a result it never read.
  const open = ended !== 'complete' && (left ? true : left === undefined && ended === 'out of room')
  // A stopped turn returns what it had so far: it is labelled, never passed off as a finished report.
  const report: SourceReport = { source, status: ended === 'stopped' || open ? ended : 'complete', text: run.text }
  if (ended === 'complete' || !open) return { report }
  return { report, unfinished: { part: source.id, status: ended, ...(left ? { left } : {}) } }
}

/** Run every part's agent at once and merge their reports. Never rejects for an agent's or the merge's failure. */
export async function runResearch(opts: ResearchRunOptions): Promise<ResearchOutcome> {
  const { question, purpose, signal } = opts
  const sources = opts.sources?.length ? opts.sources : RESEARCH_SOURCES
  // A fifth of the reading for each part, however many run: a follow-up on one part gets a new share, not a larger one.
  const share = Math.floor(opts.budget.readingTokens / RESEARCH_SOURCES.length)
  const outOfRoom = new Set<string>()
  const agentModel = (source: ResearchSource): ResolvedModel => ({
    ...opts.model,
    model: wrapLanguageModel({
      model: opts.model.model,
      middleware: researchBudgetMiddleware(opts.budget.inputTokens, share, () => outOfRoom.add(source.id)),
    }),
  })
  const trace: ResearchTrace = { sources: new Set() }
  const load = opts.tools.loadStore ?? (() => MarkdownStore.buildFromAll())
  let store: Promise<MarkdownStore> | undefined
  const loadStore = () => (store ??= load())

  const research = async (): Promise<Unfinished | Merged> => {
    const settled = await Promise.allSettled(
      sources.map((source) =>
        runSourceAgent({
          model: agentModel(source),
          instructions: opts.instructions,
          tools: createResearchTools({
            ...opts.tools,
            question,
            trace,
            loadStore,
            contextTokens: share,
            roots: source.roots,
            elsewhere: sources.flatMap((other) => (other.id === source.id ? [] : other.roots)),
          }),
          mission: sourceMission(source, question, purpose, sources),
          maxSteps: AGENT_MAX_STEPS,
          shouldWrapUp: opts.shouldWrapUp,
          signal,
          onEvent: opts.onEvent,
        }),
      ),
    )
    if (signal?.aborted) return { status: 'stopped' }

    const ends = settled.map((result, i) => reportOf(sources[i]!, result, outOfRoom.has(sources[i]!.id)))
    const reports = ends.map((end) => end.report)
    const failures = reports.flatMap((r) => (r.status === 'failed' ? [{ source: r.source, message: r.text }] : []))
    const unfinished = ends.flatMap((end) => (end.unfinished ? [end.unfinished] : []))
    if (failures.length === reports.length)
      return { status: 'failed', stage: 'agents', message: failures[0]!.message, failures }

    let text: string
    try {
      text = await mergeReports({
        model: opts.mergeModel,
        // The caller's standing instructions first, as the single report-writing agent had them.
        instructions: [opts.instructions[0], opts.mergeInstructions].filter(Boolean).join('\n\n'),
        question,
        purpose,
        reports,
        signal,
      })
    } catch (error) {
      if (signal?.aborted) return { status: 'stopped' }
      return { status: 'failed', stage: 'merge', message: errorMessage(error), failures }
    }
    if (signal?.aborted) return { status: 'stopped' }
    return {
      status: 'done',
      digest: truncate(text, DIGEST_MAX_CHARS, '\n\n[Report truncated]'),
      sources: [...trace.sources].sort(),
      failures,
      unfinished,
    }
  }

  installTimingTelemetry()
  const span = new TimingSpan({ kind: 'generation', name: 'research' })
  try {
    const outcome = await span.run(research)
    span.finish(outcome.status === 'done' ? 'success' : outcome.status === 'stopped' ? 'aborted' : 'fail')
    return outcome.status === 'done' ? { ...outcome, timing: timingSummary(span) } : outcome
  } catch (error) {
    span.finish(thrownOutcome(error))
    throw error
  }
}
