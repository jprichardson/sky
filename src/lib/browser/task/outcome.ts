import { type StopCondition, tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { TurnResult } from '#shared/models/Chat/ChatEngine/mod.ts'
import { turnLimitText } from '#universal/ai/turnLimit.ts'

export const FINISH_TASK_TOOL = 'finish_task'
export const browserReportSchema = z.object({
  outcome: z.enum(['completed', 'partial', 'blocked', 'failed']),
  report: z.string().trim().min(1),
})
export type BrowserReport = z.infer<typeof browserReportSchema>

/** Interruption and sign-in signals take priority over an optimistic report at either host boundary. */
export function browserOutcome(result: {
  outcome?: unknown
  signInFailure?: unknown
  stopped?: unknown
  cutShort?: unknown
}): BrowserReport['outcome'] {
  if (result.signInFailure || result.outcome === 'blocked') return 'blocked'
  if (result.stopped || result.cutShort || result.outcome === 'partial') return 'partial'
  return result.outcome === 'completed' ? 'completed' : 'failed'
}

export const OUTCOME_INSTRUCTION = `Use completed only when you have verified every requested result. Use partial for some verified results with work remaining,
blocked when a restriction or missing prerequisite prevents completion, and failed for an unsuccessful attempt.
Describe the evidence, any changes already made, and what remains or how to unblock it. A click alone proves no change.`
export const FINISH_INSTRUCTION = `End by calling finish_task alone with your full report and outcome. ${OUTCOME_INSTRUCTION}`

/** A separate tool keeps progress text, quoted web content and the actual result distinct. */
export function browserTaskEnding(stage: 'browser' | 'files') {
  let final: BrowserReport | undefined
  const stopAfterStep: StopCondition<ToolSet> = ({ steps }) => {
    if (!final) return false
    if (final.outcome !== 'completed') return true
    // A result requested alongside an action cannot have seen the action's response.
    const prior = steps.slice(0, -1)
    const observed = prior.some((step) =>
      step.toolResults.some(
        ({ toolName, output }) =>
          toolName.startsWith('browser_') && (output as { ok?: boolean } | undefined)?.ok === true,
      ),
    )
    const failed = prior.at(-1)?.content.find((part) => {
      if (part.type === 'tool-error') return true
      if (part.type !== 'tool-result') return false
      const result = part.output as { ok?: boolean; success?: boolean } | undefined
      return result?.ok === false || result?.success === false
    })
    if (steps.at(-1)?.toolCalls.length !== 1)
      final = {
        outcome: 'partial',
        report: 'The last action ran alongside the report. Check its result before retrying.',
      }
    else if (stage === 'browser' && !observed)
      final = { outcome: 'failed', report: 'No browser operation confirmed a result. Check the page before retrying.' }
    else if (failed && 'toolName' in failed)
      final = {
        outcome: 'partial',
        report: `The last operation (${failed.toolName}) failed. Check what changed before retrying.`,
      }
    return true
  }
  return {
    tools: {
      [FINISH_TASK_TOOL]: tool({
        description: FINISH_INSTRUCTION,
        inputSchema: browserReportSchema,
        execute: async (report) => {
          final = report
          return { received: true }
        },
      }),
    },
    stopAfterStep,
    result(turn: Pick<TurnResult, 'text' | 'stopped' | 'cutShort' | 'stepLimit'>): BrowserReport {
      const interruption = turn.stopped ? 'The browser task was stopped.' : turnLimitText(turn)
      if (interruption)
        return { outcome: 'partial', report: [interruption, turn.text.trim()].filter(Boolean).join('\n\n') }
      if (final) return final
      return {
        outcome: 'failed',
        report: [
          'The browser task ended without a confirmed outcome. Check the result before retrying.',
          turn.text.trim(),
        ]
          .filter(Boolean)
          .join('\n\n'),
      }
    },
  }
}
