/**
 * The merge: one tool-less call that turns the agents' reports into the one
 * findings report the caller reads.
 *
 * The merged report keeps the single agent's report rules (the merge prompt
 * restates them): a direct answer first, then bullets citing paths, then a
 * Coverage line, which now also names the parts that found nothing, ran out
 * of reading room, were cut short, or failed. Voice speaks only the first
 * paragraph of the report, so that paragraph has to be the answer.
 */

import { generateText } from 'ai'
import type { ResolvedModel } from '#shared/ai/models.ts'
import type { ResearchSource } from './sources.ts'

/**
 * How an agent's turn ended: finished, out of reading room before it had read all it found, ended by the engine at
 * its step cap, stopped, or failed.
 */
export type ReportStatus = 'complete' | 'out of room' | 'cut short' | 'stopped' | 'failed'

export interface SourceReport {
  source: ResearchSource
  status: ReportStatus
  /** The agent's report, or for a failed agent the failure's message. */
  text: string
}

export interface MergeOptions {
  model: ResolvedModel
  /** The merge's system prompt. */
  instructions: string
  question: string
  purpose?: string
  reports: SourceReport[]
  signal?: AbortSignal
}

/**
 * The merge's input: the question as the agents were asked it, then each
 * report under its part and how its turn ended. Pure — exported for tests.
 */
export function renderReports(question: string, purpose: string | undefined, reports: SourceReport[]): string {
  const blocks = reports.map(({ source, status, text }) => {
    const body =
      status === 'failed'
        ? `This part was not searched: its agent failed before it reported (${text}).`
        : text || 'The agent returned no report.'
    return `<report part="${source.label}" status="${status}">\n${body}\n</report>`
  })
  return [`Research question: ${question}`, ...(purpose ? [`Caller's purpose: ${purpose}`] : []), ...blocks].join(
    '\n\n',
  )
}

/**
 * The report without a heading in front of its answer. The prompt forbids
 * one; a heading that slips through would become the paragraph voice reads
 * as the answer. A report that is nothing but headings is left as written.
 */
export function openWithAnswer(report: string): string {
  const lines = report.trim().split('\n')
  let start = 0
  while (start < lines.length && (lines[start]!.trim() === '' || /^#{1,6}(?:\s|$)/.test(lines[start]!.trim()))) start++
  const rest = lines.slice(start).join('\n').trim()
  return rest === '' ? report.trim() : rest
}

/**
 * Why a merge ended with nothing written. An output limit counts the model's
 * thinking as well as its words, so at a high effort the limit can be reached
 * before the first word of the report. Pure — exported for tests.
 */
export function noReportMessage(finishReason: string): string {
  return finishReason === 'length'
    ? 'The research report was not written: the model reached its output limit before writing any of it, and thinking counts toward that limit. Lower the reasoning effort or raise the model’s output limit, then run the research again.'
    : 'The research merge wrote no report.'
}

/** Merge the reports into the findings report. Rejects when the call fails, is stopped, or writes nothing. */
export async function mergeReports(opts: MergeOptions): Promise<string> {
  const { text, finishReason } = await generateText({
    ...opts.model,
    abortSignal: opts.signal,
    instructions: opts.instructions,
    prompt: renderReports(opts.question, opts.purpose, opts.reports),
  })
  const report = openWithAnswer(text)
  if (report === '') throw new Error(noReportMessage(finishReason))
  return report
}
