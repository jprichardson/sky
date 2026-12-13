/**
 * One research agent: a single mission turn on ChatEngine with a raised step
 * budget, over research's closed set of read-only tools.
 *
 * ChatEngine, not ChatSession: an agent has no conversation, no notebook
 * context ladder, and nothing to save, so the session wrapper's producers and
 * persistence would all be stubs here.
 */

import type { ResolvedModel } from '#shared/ai/models.ts'
import ChatEngine, { type ChatEngineEvent, type TurnCut } from '#shared/models/Chat/ChatEngine/mod.ts'

export interface SourceAgentOptions {
  model: ResolvedModel
  /** Prompt-cache segments: byte-identical across a run's agents, so they share one cache entry. */
  instructions: string[]
  tools: Record<string, unknown>
  /** The question, the caller's purpose, and this agent's part of the notebook. */
  mission: string
  maxSteps: number
  /** The caller's Stop: it ends the turn, which then returns what it had as a stopped reply. */
  signal?: AbortSignal
  shouldWrapUp?: () => boolean
  onEvent?: (event: ChatEngineEvent) => void
}

export interface SourceAgentRun {
  /** The agent's report; partial when the turn was stopped. */
  text: string
  /** The turn was stopped before it finished: its text is never a finished report. */
  stopped: boolean
  /** The engine ended the tool loop (the step cap, or a repeating call), and a closing step wrote the last words. */
  cutShort?: TurnCut
}

/** Run one agent's mission to its report. A failed turn rejects with the engine's clamped TurnError. */
export async function runSourceAgent(opts: SourceAgentOptions): Promise<SourceAgentRun> {
  const engine = new ChatEngine({
    model: opts.model,
    maxSteps: opts.maxSteps,
    // The tool set is closed and approval-free; nothing ever asks.
    approvalHandler: () => Promise.resolve({ approved: false, reason: 'Research runs without approvals.' }),
    onEvent: opts.onEvent,
  })
  engine.appendUserMessage(opts.mission)
  const result = await engine.runTurn({
    instructions: opts.instructions,
    tools: opts.tools,
    toolApproval: {},
    abortSignal: opts.signal,
    shouldWrapUp: opts.shouldWrapUp,
  })
  return {
    text: result.text.trim(),
    stopped: result.stopped === true,
    ...(result.cutShort ? { cutShort: result.cutShort } : {}),
  }
}
