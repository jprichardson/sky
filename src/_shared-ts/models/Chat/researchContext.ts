import { AsyncLocalStorage } from 'node:async_hooks'
import type { ResolvedModel } from '#shared/ai/models.ts'

/** Trusted, per-turn constraints. Conversation and retrieved documents stay with the caller. */
export interface ResearchContext {
  shouldWrapUp?: () => boolean
  model: ResolvedModel
  tokenRatio: number
  contextTokens: number
  instructions: string
}

export const researchContext = new AsyncLocalStorage<ResearchContext>()
