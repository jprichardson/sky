import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import type { LanguageModelMiddleware } from 'ai'
import { estimateTokens } from '#shared/models/AI/ContextAssembler/mod.ts'
import truncate from '#shared/strings/truncate.ts'
import {
  ESTIMATE_SLACK,
  estimatedTokens,
  highestStop,
  PROMPT_AND_TOOLS_TOKENS,
  readingCap,
  REPLY_TOKENS,
} from '#universal/ai/readingBudget.ts'

/** Research counts at four characters a token: a chat hands it the estimate its own budget holds. */
const DEFAULT_CONTEXT_TOKENS = 300_000
/** Ends a result cut where the reading budget ran out. */
const SHORTENED =
  '\n[Research result shortened: your reading budget is used up, so this is partial evidence and later results will not be shown. Write your report from what you have read, and name what you could not read in its Unread line.]'
/** Stands in for a result that arrived after the reading budget ran out. */
const WITHHELD =
  '[Research result not shown: your reading budget is used up. Write your report from what you have read, and name what you could not read in its Unread line.]'
/** Earlier results that must give way do so this far below the model's limit, so the next steps fit as sent. */
const LAST_RESORT_ROOM = 0.75

type Prompt = LanguageModelV4CallOptions['prompt']
type ToolResult = Extract<Extract<Prompt[number], { role: 'tool' }>['content'][number], { type: 'tool-result' }>

export function researchBudget(
  contextTokens = DEFAULT_CONTEXT_TOKENS,
  contextWindow?: number,
  tokenRatio: number = ESTIMATE_SLACK,
) {
  // The window's room is in the model's tokens; restated as an estimate, it caps the reading.
  const room = readingCap(contextWindow)
  const cap = room === null ? null : estimatedTokens(room, tokenRatio)
  const asked = Math.max(0, contextTokens)
  const readingTokens = cap === null || asked <= cap ? asked : highestStop(cap)
  const inputTokens = Math.min(
    readingTokens + PROMPT_AND_TOOLS_TOKENS,
    contextWindow === undefined ? Infinity : Math.max(0, Math.floor((contextWindow - REPLY_TOKENS) / tokenRatio)),
  )
  return { readingTokens, inputTokens }
}

/** Count the complete serialized input, including schemas, call arguments and accumulated results. */
export function researchInputTokens(params: LanguageModelV4CallOptions): number {
  return estimateTokens(JSON.stringify({ prompt: params.prompt, tools: params.tools }))
}

/**
 * What an agent has read. A withheld result's notice is not reading: it is what the agent is told once its budget
 * is used up.
 */
export function researchEvidenceTokens(params: LanguageModelV4CallOptions): number {
  const evidence = params.prompt.flatMap((message) => {
    if (message.role !== 'tool') return []
    const content = message.content.filter(
      (part) => !(part.type === 'tool-result' && part.output.type === 'text' && part.output.value === WITHHELD),
    )
    return content.length > 0 ? [{ ...message, content }] : []
  })
  return estimateTokens(JSON.stringify(evidence))
}

function resultsOf(prompt: Prompt): ToolResult[] {
  return prompt.flatMap((message) =>
    message.role === 'tool' ? message.content.filter((part): part is ToolResult => part.type === 'tool-result') : [],
  )
}

function textOf(output: ToolResult['output']): string {
  return output.type === 'text' ? output.value : JSON.stringify(output)
}

/**
 * Cut results, in the order given, until the request fits. Each gives way whole, and the one that settles it keeps
 * the longest opening that still fits. False when cutting every one of them was not enough.
 */
function cutToFit(results: ToolResult[], fits: () => boolean): boolean {
  for (const part of results) {
    const original = part.output
    const text = textOf(original)
    part.output = { type: 'text', value: WITHHELD }
    // A result no longer than the notice has nothing to give.
    if (JSON.stringify(part.output).length >= JSON.stringify(original).length) {
      part.output = original
      continue
    }
    if (!fits()) continue
    let low = 0
    let high = text.length
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      part.output = { type: 'text', value: truncate(text, mid, SHORTENED) }
      if (fits()) low = mid
      else high = mid - 1
    }
    part.output = { type: 'text', value: low > 0 ? truncate(text, low, SHORTENED) : WITHHELD }
    return true
  }
  return false
}

/**
 * Applied at the model boundary, so every SDK step (including its closing step) is checked. Only tool evidence may
 * be shortened; instructions, the mission, and tool call/result pairs survive. Never mutate the SDK's retained
 * history.
 *
 * A result is fitted once, when it arrives, and goes out the same way on every later step. A provider bills the
 * unchanged opening of a request at a fraction of the price and everything after the first change in full, so
 * trimming an earlier result again on each step billed an agent's whole reading again on each step. When the
 * reading budget is used up, the newest result gives way and its notice tells the agent to report. Earlier results
 * give way only when the request would otherwise not fit the model at all.
 * See [what a request may change](../../../../../_shared-ts/models/Chat/docs/README.md#what-a-request-may-change).
 *
 * `onUsedUp` hears of every request that carries a cut or withheld result: the agent could not read all it found.
 */
export function researchBudgetMiddleware(
  inputTokens: number,
  readingTokens = inputTokens,
  onUsedUp?: () => void,
): LanguageModelMiddleware {
  const fitsModel = (params: LanguageModelV4CallOptions, room = 1) => researchInputTokens(params) <= inputTokens * room
  const fits = (params: LanguageModelV4CallOptions) =>
    fitsModel(params) && researchEvidenceTokens(params) <= readingTokens
  // What each result was first sent as: its cut text, or null when it went out whole. A run's agents share this
  // middleware and a call id is unique only within one agent's conversation, so a result is known by its id
  // together with what its tool returned.
  const sent = new Map<string, string | null>()
  const keyOf = (part: ToolResult) => `${part.toolCallId}\n${JSON.stringify(part.output)}`
  return {
    async transformParams({ params }) {
      const keys = resultsOf(params.prompt).map(keyOf)
      if (fits(params) && !keys.some((key) => typeof sent.get(key) === 'string')) {
        for (const key of keys) if (!sent.has(key)) sent.set(key, null)
        return params
      }
      const fitted = { ...params, prompt: structuredClone(params.prompt) }
      const results = resultsOf(fitted.prompt)
      const whole = results.map((part) => part.output)
      const arrived: ToolResult[] = []
      results.forEach((part, i) => {
        const before = sent.get(keys[i]!)
        if (before === undefined) arrived.push(part)
        else if (before !== null) part.output = { type: 'text', value: before }
      })
      // What just arrived gives way first, newest first. What was already sent gives way only to the model's limit.
      if (!fits(fitted) && !cutToFit([...arrived].reverse(), () => fits(fitted)) && !fitsModel(fitted)) {
        const earlier = results.filter((part) => !arrived.includes(part))
        if (!cutToFit(earlier, () => fitsModel(fitted, LAST_RESORT_ROOM)) && !fitsModel(fitted))
          throw new Error(
            'Research instructions and tool calls exceed the context budget. Shorten the research brief or increase the reading budget.',
          )
      }
      results.forEach((part, i) => sent.set(keys[i]!, part.output === whole[i] ? null : textOf(part.output)))
      if (results.some((part, i) => part.output !== whole[i])) onUsedUp?.()
      return fitted
    },
  }
}
