/**
 * The turn-runner behind ai:chat — the other half of the engine beside
 * ChatContext. ChatContext decides what documents the model sees;
 * ChatEngine runs the model over them: the conversation history, one
 * streaming invocation per approval round, the tool-approval protocol,
 * and the per-turn tool activity record that feeds the context log.
 *
 * The class is host-neutral: it never prints and never prompts. A host
 * injects an ApprovalHandler (the CLI: clack prompts + session-approval
 * memory; a web session later: an HTTP round-trip) and renders the
 * returned TurnResult. The model call sits behind an injectable seam so
 * the approval protocol is unit-testable with scripted results.
 */

import {
  type LanguageModelUsage,
  type ModelMessage,
  type PrepareStepFunction,
  type StopCondition,
  streamText,
  type SystemModelMessage,
  ToolChoiceViolationError,
  type ToolSet,
  type UserContent,
  wrapLanguageModel,
} from 'ai'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { cachedInstructions, cacheTailStep, withCacheTail, withOpenAIBreakpoints } from '#shared/ai/promptCache.ts'
import { addUsage, NO_USAGE, type TokenUsage, tokenUsageOf } from '#shared/ai/usage.ts'
import { estimateTokens } from '#shared/models/AI/ContextAssembler/mod.ts'
import truncate from '#shared/strings/truncate.ts'
import { thrownOutcome, TimingSpan, withTiming } from '#shared/timing/mod.ts'
import { installTimingTelemetry } from '#shared/timing/sdk.ts'
import { timingSummary, type TimingSummary } from '#shared/timing/summary.ts'
import type { ContextAdjustment } from '#universal/ai/contextAdjustment.ts'
import type { TurnCut, TurnLimit } from '#universal/ai/turnLimit.ts'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import type { ToolCallRecord } from '../document/ContextLog/mod.ts'
import type { ConversationMessage } from '../type.d.ts'
import { RepetitionGuard, guardTools } from './repetitionGuard.ts'
import { requestBudgetMiddleware, type RequestNotebook } from './requestBudget.ts'
import { ResearchTracker } from './research.ts'
import { stoppedReply, stoppedToolMessages, untilAborted } from './stop.ts'
import { streamRetryMiddleware } from './streamRetry.ts'
import { observeTools, ToolProgress, type ToolExecutionEvent } from './toolExecution.ts'
import { apiErrorMessage } from './turnErrorMessage.ts'
import { WorkingContext } from './workingContext.ts'

type Message = ModelMessage

// -----------------------------------------------------------------------------
// Approvals — the interaction a host injects
// -----------------------------------------------------------------------------

export interface ApprovalRequest {
  toolName: string
  input: unknown
  abortSignal?: AbortSignal
}

export interface ApprovalDecision {
  approved: boolean
  /** Travels back to the model with the response — it reads this. */
  reason: string
  /** Trusted host replacement after the person edits and approves a tool's draft. */
  input?: Record<string, unknown>
}

/**
 * Decides one tool-approval request. The handler owns everything
 * interactive — rendering the call, session-scoped auto-approvals, the
 * actual ask. The engine owns the protocol around it: repeated requests
 * for a tool already denied this turn are auto-denied without consulting
 * the handler again.
 */
export type ApprovalHandler = (toolCall: ApprovalRequest) => Promise<ApprovalDecision>

// -----------------------------------------------------------------------------
// Results
// -----------------------------------------------------------------------------

/**
 * Everything a host renders while a turn runs, as one stream rather than
 * a callback per concern. A terminal writes the deltas as they land, an
 * SSE endpoint forwards them to a browser, a headless run ignores the
 * lot. The SDK exposes finer tool lifecycle callbacks (execution start
 * and end) — they get events when something renders them.
 */
export type ChatEngineEvent =
  | ToolExecutionEvent
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; toolName: string; toolCallId?: string; input: unknown }
  | { type: 'turn-complete'; toolRecords: ToolCallRecord[] }
  | { type: 'context-adjusted'; adjustment: ContextAdjustment }

/** Why the engine ended a tool loop early. */
export type { TurnCut }

export interface TurnResult extends TurnLimit {
  /** The person stopped this reply; its partial text and completed tools are retained. */
  stopped?: boolean
  timing?: TimingSummary
  /** The reply exactly as it streamed: every text delta in order, step and round boundaries as paragraph breaks. */
  text: string
  /** web_search result URLs in call order, duplicates included. */
  sourceUrls: string[]
  /** Executed and denied tool calls, ready for ChatContext.recordTurnTools. */
  toolRecords: ToolCallRecord[]
  /**
   * The turn's first model request as the provider counted it, every input
   * class summed: the real size of prompt, context and history together.
   * Absent when the invoker reported no step usage.
   */
  requestTokens?: number
  /**
   * What the conversation holds once this turn is done: the turn's last model request as the
   * provider counted it, and the reply to it. Absent when the invoker reported no step usage.
   */
  heldTokens?: number
  /** True when the approval-round cap cut the loop short. */
  approvalRoundsExhausted: boolean
  /** The turn's token counts, every step and approval round summed; zero when the invoker reports none. */
  usage: TokenUsage
}

/**
 * Turn-error messages are clamped before they travel: a message-validation
 * failure embeds the entire offending message array in its message, and
 * hosts print and log this string.
 */
const MAX_TURN_ERROR_CHARS = 2000

/**
 * A turn that died mid-stream. Completed tool exchanges remain in history;
 * unfinished calls are removed. The host receives the partial reply and the
 * tool trail so an action cannot vanish because its explanation failed.
 */
export class TurnError extends Error {
  readonly toolRecords: ToolCallRecord[]
  constructor(
    message: string,
    toolRecords: ToolCallRecord[],
    readonly partialText = '',
  ) {
    super(message)
    this.name = 'TurnError'
    this.toolRecords = toolRecords
  }
}

/**
 * One model invocation's result surfaces. Shapes vary by SDK path, so the
 * scanning stays untyped — see collectToolActivity.
 */
export interface ModelInvocation {
  text: string
  // deno-lint-ignore no-explicit-any
  content: any[]
  // deno-lint-ignore no-explicit-any
  steps: any[]
  // deno-lint-ignore no-explicit-any
  responseMessages: any[]
  /**
   * First error the stream surfaced mid-flight. Once a step has completed,
   * the SDK resolves every result promise with partials and reports a later
   * step's failure only through onError — so it rides here, never as a
   * rejection.
   */
  error?: unknown
  /** The invocation's counts over all its steps, when the model reports them. */
  usage?: LanguageModelUsage
}

/**
 * Where an invocation's reply text goes as it arrives. The engine owns the
 * sink: every piece written becomes a text-delta event AND part of the
 * returned text, so what a host rendered and what gets saved are the same
 * string by construction. A step boundary becomes a paragraph break
 * between the pieces it separates.
 */
export interface TextSink {
  write(text: string): void
  /** A model step ended — text that follows starts a new paragraph. */
  stepEnd(): void
}

/**
 * Test seam: one model invocation over the prepared prompt. Production
 * wires the SDK's streaming callbacks to the sink; a scripted invoker
 * writes pieces to it, so the streaming path runs without a model.
 */
export type ModelInvoker = (args: {
  instructions: SystemModelMessage[]
  messages: Message[]
  sink: TextSink
  abortSignal?: AbortSignal
}) => Promise<ModelInvocation>

// -----------------------------------------------------------------------------
// Options
// -----------------------------------------------------------------------------

/**
 * Per-tool approval policy: the static gate, or a per-call decision.
 * A function returning 'approved' executes the call inline in the same
 * generation — no prompt, no approval round — so hosts use it to skip
 * asking for inputs the user already blessed this session.
 */
export type ToolApprovalPolicy =
  | 'user-approval'
  | ((input: Record<string, unknown>) => 'approved' | 'user-approval' | Promise<'approved' | 'user-approval'>)

export type ToolApprovalConfig = Record<string, ToolApprovalPolicy>

export interface RunTurnOptions {
  abortSignal?: AbortSignal
  research?: ResearchTracker
  /** A nested notebook search observes its parent chat's request to finish. */
  shouldWrapUp?: () => boolean
  /** Finish the current tool, then return to the host without starting another action. */
  shouldYield?: () => boolean
  /** A terminal tool supplied the result. Stop after its step without requesting a closing message. */
  stopAfterStep?: StopCondition<ToolSet>
  /** Prompt-cache segments — each gets its own breakpoint (base system prompt, context prompt). */
  instructions: string[]
  notebook?: RequestNotebook
  /** Tool set for this turn — hosts may rebuild it every turn (the CLI does). */
  tools: Record<string, unknown>
  toolApproval: ToolApprovalConfig
}

export interface ChatEngineOptions {
  /** Resolved model profile, spread into every invocation. */
  model: ResolvedModel
  approvalHandler: ApprovalHandler
  /** The turn's event stream — progress lines, SSE frames, or nothing. */
  onEvent?: (event: ChatEngineEvent) => void
  maxApprovalRounds?: number
  /** An explicit cap also applies to research. Otherwise productive research can exceed 40 rounds. */
  maxSteps?: number
  /** Test seam — production streams via streamText. */
  invokeModel?: ModelInvoker
  /** Test seam — overrides the stream retry backoff wait (defaults to real delay). */
  retryWait?: (ms: number, signal?: AbortSignal) => Promise<void>
  /**
   * A stable key for the conversation, sent to OpenAI as its prompt cache
   * key. OpenAI routes a request to a cache by this key; without one, a
   * turn whose prefix is byte-identical to the last still read nothing from
   * cache on six of eight unchanged turns (30 days to 2026-10-04). Anthropic
   * keys its cache by the prefix alone and ignores this.
   */
  cacheKey?: string
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/**
 * The model-facing time prefix for a user message. `when` is a notebook
 * datetime (`YYYY-MM-DD HH:MM`). The weekday rides along because models
 * cannot reliably derive one from a bare date, and during extended hours
 * (24:00 and beyond) the wall-clock equivalent is appended so the model
 * never has to de-extend late-night dates itself.
 */
/** How many tool results Claude reports having cleared from a request (its context editing). */
function clearedToolUses(metadata: Record<string, Record<string, unknown> | undefined> | undefined): number {
  const edits = (metadata?.['anthropic']?.['contextManagement'] as { appliedEdits?: unknown[] } | null | undefined)
    ?.appliedEdits
  let cleared = 0
  for (const edit of edits ?? []) {
    const e = edit as { type?: unknown; clearedToolUses?: unknown }
    if (e.type === 'clear_tool_uses_20250919' && typeof e.clearedToolUses === 'number') cleared += e.clearedToolUses
  }
  return cleared
}

/** An adjustment with what Claude cleared this turn added to whatever Sky compacted itself. */
function withProviderClearing(adjustment: ContextAdjustment, cleared: number): ContextAdjustment {
  if (cleared === 0) return adjustment
  const compacted = adjustment.compacted ?? { toolResults: 0, notes: 0 }
  return { ...adjustment, compacted: { ...compacted, toolResults: compacted.toolResults + cleared } }
}

/** Every input class summed: what the provider counted for one request. */
function realInputOf(usage: TokenUsage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite
}

export function timeStampLine(when: string): string {
  const stamped = withWeekday(when)
  const hours = Number(when.split(' ')[1]?.split(':')[0])
  if (!(hours >= 24)) return `[Time: ${stamped}]`
  return `[Time: ${stamped} notebook - wall clock ${new PlainDateTime(when).normalize().toString()}]`
}

/** "2026-08-20 07:58" -> "2026-08-20 Thu 07:58"; anything unparseable passes through untouched. */
function withWeekday(when: string): string {
  const match = when.match(/^(\d{4}-\d{2}-\d{2}) /)
  if (!match) return when
  try {
    return `${match[1]} ${new PlainDate(match[1]).dayShort} ${when.slice(match[0].length)}`
  } catch {
    return when
  }
}

/** Short human digest of a tool input for the turn log — never the payload. */
function toolInputDigest(input: unknown): string | undefined {
  if (input == null) return undefined
  if (typeof input === 'object') {
    const o = input as Record<string, unknown>
    for (const key of ['query', 'url', 'path', 'message', 'text']) {
      if (typeof o[key] === 'string') return truncate(o[key] as string, 120)
    }
  }
  return truncate(typeof input === 'string' ? input : JSON.stringify(input), 120)
}

// -----------------------------------------------------------------------------
// ChatEngine
// -----------------------------------------------------------------------------

export default class ChatEngine {
  workingContext = new WorkingContext()
  private model: ResolvedModel
  private readonly approvalHandler: ApprovalHandler
  private readonly onEvent?: (event: ChatEngineEvent) => void
  private readonly maxApprovalRounds: number
  private readonly maxSteps: number
  private readonly adaptiveResearch: boolean
  private readonly invokeModel?: ModelInvoker
  private readonly retryWait?: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly cacheKey?: string

  /** The model-facing conversation history, tool exchanges included. */
  private messages: Message[] = []
  /** The person's words as last appended, so reference data can be placed ahead of them. */
  private lastUserText?: string

  constructor(opts: ChatEngineOptions) {
    this.model = opts.model
    this.approvalHandler = opts.approvalHandler
    this.onEvent = opts.onEvent
    this.maxApprovalRounds = opts.maxApprovalRounds ?? 3
    this.maxSteps = opts.maxSteps ?? 40
    this.adaptiveResearch = opts.maxSteps === undefined
    this.invokeModel = opts.invokeModel
    this.retryWait = opts.retryWait
    this.cacheKey = opts.cacheKey
  }

  /**
   * The model options for a call: the resolved profile, plus the
   * conversation's prompt cache key for an OpenAI model, or Claude's own
   * clearing of old tool results. Only OpenAI's own endpoints take the cache
   * key — an OpenAI-compatible host (Cerebras) files its options under the
   * same key and would refuse it.
   */
  private modelOptions(): ResolvedModel {
    const provider = this.provider()
    if (provider.startsWith('anthropic')) return this.withToolClearing()
    if (!this.cacheKey || !provider.startsWith('openai')) return this.model
    const openai = this.model.providerOptions?.['openai'] ?? {}
    return {
      ...this.model,
      providerOptions: { ...this.model.providerOptions, openai: { ...openai, promptCacheKey: this.cacheKey } },
    }
  }

  /**
   * Claude clears old tool results itself, before Sky's own compaction is needed: at 70% of the
   * window, where Sky compacts at about 82% (requestBudget.ts). Its clearing keeps the model's
   * earlier reasoning valid, which a change Sky makes to an earlier turn does not. It keeps the
   * newest results, and clears only when that frees at least 15% of the window, so the cache it
   * breaks is worth breaking. See Anthropic's
   * [context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing).
   */
  private withToolClearing(): ResolvedModel {
    const window = this.model.contextWindow
    const anthropic = (this.model.providerOptions?.['anthropic'] ?? {}) as Record<string, unknown>
    if (!window || anthropic['contextManagement'] || anthropic['compaction']) return this.model
    const edit = {
      type: 'clear_tool_uses_20250919',
      trigger: { type: 'input_tokens', value: Math.floor(window * 0.7) },
      keep: { type: 'tool_uses', value: window >= 500_000 ? 20 : 10 },
      clearAtLeast: { type: 'input_tokens', value: Math.floor(window * 0.15) },
    }
    return {
      ...this.model,
      providerOptions: {
        ...this.model.providerOptions,
        anthropic: { ...anthropic, contextManagement: { edits: [edit] } },
      },
    }
  }

  /** The provider the model answers through (`anthropic.messages`, `openai.responses`), or '' when unknown. */
  private provider(): string {
    const model = this.model.model as { provider?: unknown } | string | undefined
    return typeof model === 'object' && typeof model?.provider === 'string' ? model.provider : ''
  }

  /** The selected model and its settings, before adding conversation-specific cache options. */
  get resolvedModel(): ResolvedModel {
    return this.model
  }

  /** Think with another model from the next invocation on — a host's per-thread choice. */
  setModel(model: ResolvedModel): void {
    this.model = model
  }

  /**
   * Reseed the history from a saved transcript (resume). Stamped user
   * messages regain their model-facing time prefix so the model can read
   * how old the prior exchanges are. Assistant stamps stay file-only —
   * prefixing the model's own past replies would teach it to emit stamps.
   */
  seedConversation(conversation: ConversationMessage[], modelMessages?: ModelMessage[]): void {
    if (modelMessages) {
      this.messages = structuredClone(modelMessages) as unknown as Message[]
      return
    }
    this.messages.push(
      ...conversation.map((m) => ({
        role: m.role,
        content: m.role === 'user' && m.when ? `${timeStampLine(m.when)}\n${m.content}` : m.content,
        ...(m.error ? { providerOptions: { sky: { hostNotice: true } } } : {}),
      })),
    )
  }

  /** A detached copy of the full history for restart recovery. */
  snapshotMessages(): ModelMessage[] {
    return structuredClone(this.messages) as unknown as ModelMessage[]
  }

  /**
   * Add documents the context admitted this turn, so the request grows at
   * its end instead of rewriting the first assembly. A user message, placed
   * before the person's: appendUserMessage then merges their words into it,
   * a labeled block of documents followed by what they said. (System
   * messages reach the model only through `instructions`, at the front.)
   */
  appendContextMessage(content: string, paths: string[] = []): void {
    this.workingContext.register(content, paths, this.messages.filter((message) => message.role === 'user').length)
    this.messages.push({ role: 'user', content })
  }

  /**
   * Add the user's message to the history, prefixed with its time stamp
   * when one is given. A resumed transcript can end mid-exchange on a user
   * message; merge into it so roles keep alternating — each merged chunk
   * keeps its own stamp.
   */
  appendUserMessage(userMessage: string, when?: string, files: Exclude<UserContent, string> = []): void {
    const content = when ? `${timeStampLine(when)}\n${userMessage}` : userMessage
    this.lastUserText = content
    const priorMsg = this.messages.at(-1)
    if (priorMsg?.role === 'user') {
      if (typeof priorMsg.content === 'string' && files.length === 0) priorMsg.content += '\n\n' + content
      else {
        const prior =
          typeof priorMsg.content === 'string' ? [{ type: 'text' as const, text: priorMsg.content }] : priorMsg.content
        priorMsg.content = [...prior, { type: 'text', text: content }, ...files]
      }
    } else {
      this.messages.push({
        role: 'user',
        content: files.length ? [{ type: 'text', text: content }, ...files] : content,
      })
    }
  }

  /**
   * The reference data this conversation last carried, read from the history
   * itself: a restored, branched or shortened conversation answers for the
   * messages it actually holds.
   */
  get referenceData(): string | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const carried = this.messages[i]!.providerOptions?.['sky']?.['referenceData']
      if (typeof carried === 'string') return carried
    }
    return undefined
  }

  /**
   * Give the model reference data that changes while a conversation runs:
   * `block` is the labeled text it reads, `data` what a later turn compares
   * against. It goes into the message just appended, ahead of the person's
   * words, and stays in the history. Both providers cache a request as a
   * prefix and tie a reply's reasoning to everything before it, so a change
   * made in the system prompt is billed again with the whole conversation
   * behind it, while text added here costs only itself.
   */
  appendReferenceData(data: string, block: string): void {
    const sky = { referenceData: data }
    const last = this.messages.at(-1)
    if (last?.role !== 'user') {
      this.messages.push({ role: 'user', content: block, providerOptions: { sky } })
      return
    }
    const words = this.lastUserText
    if (typeof last.content === 'string') {
      const at =
        words !== undefined && last.content.endsWith(words) ? last.content.length - words.length : last.content.length
      // Whatever precedes the words keeps its exact text: retrieved documents there are found again by their length.
      const head = last.content.slice(0, at)
      const before = head.endsWith('\n\n') ? head.slice(0, -2) : head
      last.content = [before, block, last.content.slice(at)].filter(Boolean).join('\n\n')
    } else {
      const at = last.content.findLastIndex((part) => part.type === 'text' && part.text === words)
      last.content.splice(at < 0 ? last.content.length : at, 0, { type: 'text', text: block })
    }
    last.providerOptions = { ...last.providerOptions, sky: { ...last.providerOptions?.['sky'], ...sky } }
  }

  /**
   * Run one conversation turn: invoke the model, walk the tool-approval
   * rounds through the injected handler, and record every tool call. The
   * user message must already be appended (appendUserMessage).
   */
  async runTurn(opts: RunTurnOptions): Promise<TurnResult> {
    installTimingTelemetry()
    const span = new TimingSpan({ kind: 'generation', name: 'chat:turn' })
    try {
      const result = await span.run(() => this.runTimedTurn(opts))
      span.finish(result.stopped ? 'aborted' : 'success')
      return { ...result, timing: timingSummary(span) }
    } catch (error) {
      span.finish(thrownOutcome(error))
      throw error
    }
  }

  private async runTimedTurn(opts: RunTurnOptions): Promise<TurnResult> {
    const { abortSignal } = opts
    const research = this.adaptiveResearch ? (opts.research ?? new ResearchTracker()) : undefined
    const wrapping = () => research?.wrapping || opts.shouldWrapUp?.() || false
    const turnMessages: ModelMessage[] = []
    const executions: Promise<unknown>[] = []
    const completedExecutions = new Map<string, ModelMessage[]>()
    const inputs = new Map<string, unknown>()
    // Every tool call this turn, for the saved log: executed ones are
    // collected from the result surfaces, denials at the approval protocol.
    const turnTools: ToolCallRecord[] = []
    const deniedCallIds = new Set<string>()
    // deno-lint-ignore no-explicit-any
    const recordDeniedTool = (toolCall: any) => {
      if (toolCall.toolCallId) deniedCallIds.add(toolCall.toolCallId)
      turnTools.push({ tool: toolCall.toolName, input: toolInputDigest(toolCall.input), outcome: 'denied' })
    }

    const emit = (event: ChatEngineEvent) => {
      if (event.type === 'tool-execution-start' && event.phase === 'running')
        research?.start(event.toolName, event.toolCallId)
      if (event.type === 'tool-execution-start' && event.input !== undefined) inputs.set(event.toolCallId, event.input)
      if (event.type === 'tool-execution-end' && event.output !== undefined) {
        const input = inputs.get(event.toolCallId)
        recordExecutedTool(event.toolName, { ...event, input })
        completedExecutions.set(event.toolCallId, [
          {
            role: 'assistant',
            content: [{ type: 'tool-call', toolCallId: event.toolCallId, toolName: event.toolName, input }],
          },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                output: {
                  type: 'text',
                  value: typeof event.output === 'string' ? event.output : JSON.stringify(event.output),
                },
              },
            ],
          },
        ])
      }
      this.onEvent?.(event)
    }
    const progress = new ToolProgress(emit)

    // Every tool runs behind this turn's repetition guard: the third
    // identical call — same input, same result twice — is refused unrun,
    // and three refusals end the loop.
    const guard = new RepetitionGuard({ structuredRefusals: true })
    const tools = observeTools(
      guardTools(opts.tools as ToolSet, guard),
      progress.report,
      abortSignal,
      executions,
      wrapping,
    )
    let cutShort: TurnCut | undefined

    // The reply, accumulated from exactly what was emitted. A boundary
    // defers its paragraph break until text actually follows, so a turn
    // never ends on a dangling separator.
    let reply = ''
    let roundPieces = 0
    let breakPending = false
    const sink: TextSink = {
      write: (piece) => {
        if (!piece || abortSignal?.aborted) return
        if (breakPending) {
          breakPending = false
          if (!reply.endsWith('\n') && !piece.startsWith('\n')) sink.write('\n\n')
        }
        reply += piece
        roundPieces++
        emit({ type: 'text-delta', text: piece })
      },
      stepEnd: () => {
        breakPending = reply.length > 0
      },
    }

    // What Claude cleared itself in this turn's requests, beyond what the conversation had already seen cleared.
    let providerCleared = 0
    let lastAdjustment: ContextAdjustment = { shortenedToolResults: 0 }
    const onStepEnd = ({
      toolCalls,
      toolResults,
      response,
      providerMetadata,
    }: {
      toolCalls?: Array<{ toolName: string; toolCallId?: string; input: unknown }>
      toolResults?: Array<{ toolName: string; output: unknown }>
      response: { messages: ModelMessage[] }
      providerMetadata?: Record<string, Record<string, unknown> | undefined>
    }) => {
      const cleared = clearedToolUses(providerMetadata)
      const seen = this.workingContext.state.providerCleared ?? 0
      if (cleared > seen) {
        // Claude cleared old tool results to make room: the conversation shows it as a compaction.
        providerCleared += cleared - seen
        this.workingContext.state.providerCleared = cleared
        emit({ type: 'context-adjusted', adjustment: withProviderClearing(lastAdjustment, providerCleared) })
      }
      turnMessages.push(...response.messages)
      research?.endStep(toolCalls ?? [], toolResults ?? [])
      collectToolActivity({ steps: [{ toolResults }] })
      for (const tc of toolCalls ?? []) {
        emit({ type: 'tool-call', toolName: tc.toolName, toolCallId: tc.toolCallId, input: tc.input })
      }
    }

    // Stream the reasoning turn rather than issuing a single blocking
    // request. A non-streaming call holds an idle socket for the entire
    // (potentially many-minute) generation; on flaky networks or past
    // Anthropic's ~10-min non-streaming ceiling that connection gets
    // dropped ("socket connection was closed unexpectedly"). Streaming
    // keeps SSE bytes flowing the whole time. Awaiting the result promises
    // consumes the stream and rejects on a mid-stream error, which the
    // caller's try/catch handles. Shape mirrors the old generateText
    // result so the approval loop and downstream rendering are unchanged.
    const guardedModel =
      this.invokeModel || typeof this.model.model === 'string'
        ? this.model.model
        : wrapLanguageModel({
            model: this.model.model,
            middleware: [
              streamRetryMiddleware({
                maxRetries: this.model.maxRetries,
                ...(this.retryWait ? { wait: this.retryWait } : {}),
              }),
              requestBudgetMiddleware({
                contextWindow: this.model.contextWindow,
                notebook: opts.notebook,
                workingContext: this.workingContext,
                onAdjustment: (adjustment) => {
                  lastAdjustment = adjustment
                  emit({ type: 'context-adjusted', adjustment: withProviderClearing(adjustment, providerCleared) })
                },
                cacheKey: this.cacheKey,
              }),
            ],
          })
    const invoke: ModelInvoker =
      this.invokeModel ??
      (async ({ instructions, messages, sink, abortSignal }) => {
        // The SDK's default onError is console.error — for a message-
        // validation failure that dump embeds the entire message array.
        // Capture instead: once a step has completed, the result promises
        // resolve with partials and this callback is the only surface where
        // a later step's error is observable at all. Tool failures are not
        // errors here — they flow as tool-error parts and never fire this.
        let streamError: unknown
        // The SDK carries prepared messages forward within this invocation.
        // Warn once, after the latest results, preserving the cached prefix.
        // Only response messages enter the next turn's history.
        const warningSteps = Math.min(5, Math.max(1, Math.floor(this.maxSteps / 4)))
        let closingAt: number | undefined
        let closingReason: TurnCut | 'wrap' | undefined
        let piecesAtClosing = 0
        const prepareStep: PrepareStepFunction<ToolSet> = (step) => {
          const base = cacheTailStep(step)
          if (closingAt !== undefined) return base
          if (opts.shouldYield?.()) {
            closingAt = step.stepNumber
            piecesAtClosing = roundPieces
            return {
              ...base,
              toolChoice: 'none',
              messages: [
                ...base.messages,
                {
                  role: 'user' as const,
                  content:
                    'A new user instruction arrived while this response was running. Briefly report the last confirmed result, then finish so the host can deliver that instruction next. Do not make further tool calls in this response. The queued instruction will be delivered automatically; do not ask the user to repeat it.',
                },
              ],
            }
          }
          if (wrapping()) closingReason = 'wrap'
          else if (guard.exhausted) closingReason = 'repetition'
          else if (research?.stalled) closingReason = 'stalled'
          else if (step.stepNumber >= this.maxSteps && !research?.sustained) closingReason = 'steps'
          else {
            if (step.stepNumber > 0 && research?.checkpoint) {
              return { ...base, messages: [...base.messages, researchCheckpoint()] }
            }
            if (!research?.sustained && step.stepNumber > 0 && step.stepNumber === this.maxSteps - warningSteps) {
              return { ...base, messages: [...base.messages, stepWarning(warningSteps)] }
            }
            return base
          }
          closingAt = step.stepNumber
          if (closingReason !== 'wrap') cutShort = closingReason
          research?.writing()
          piecesAtClosing = roundPieces
          // Keep the schemas for prior tool calls, but disable execution during synthesis.
          return {
            ...base,
            toolChoice: 'none',
            messages: [...base.messages, closingMessage(closingReason, this.maxSteps)],
          }
        }
        const closingDone: StopCondition<ToolSet> = (state) =>
          (closingAt !== undefined && state.steps.length > closingAt) || (opts.stopAfterStep?.(state) ?? false)
        const stream = streamText({
          ...this.modelOptions(),
          model: guardedModel,
          abortSignal,
          instructions,
          messages,
          // Discovered notebook tools arrive as untyped records; this SDK
          // boundary is where they become a ToolSet.
          tools,
          toolApproval: opts.toolApproval,
          // prepareStep chooses when to close. A separate SDK step count would
          // silently truncate a progressing search before it could answer.
          stopWhen: closingDone,
          // Each tool step replays the turn so far; re-tailing the cache
          // breakpoint per step keeps that replay a cache read. The same
          // hook turns the last step into the closing one.
          prepareStep,
          onStepEnd,
          // Deltas ride a callback rather than a consumed stream: awaiting
          // the result promises below is what drives this stream, and
          // iterating it here as well would leave two consumers racing the
          // same source.
          onChunk: ({ chunk }) => {
            if (chunk.type === 'text-delta') sink.write(chunk.text)
            else if (chunk.type === 'finish-step') sink.stepEnd()
            else progress.chunk(chunk)
          },
          onError: ({ error }) => {
            streamError ??= error
          },
        })
        try {
          const result = {
            text: await stream.text,
            content: await stream.content,
            steps: await stream.steps,
            responseMessages: await stream.responseMessages,
            error: streamError,
            usage: await stream.totalUsage,
          }
          // Interrupted streams retain partial output without firing onError.
          if (result.error === undefined && (await stream.finishReason) === 'interrupted')
            result.error = new Error('The model response was interrupted before it finished. Ask Sky to continue.')
          if (closingReason) {
            // The SDK withholds calls that violate toolChoice. Keep the completed
            // work and an explicit ending even if the provider tried another call.
            if (ToolChoiceViolationError.isInstance(result.error) && result.error.toolChoice.type === 'none') {
              result.error = undefined
            }
            if (result.error === undefined && roundPieces === piecesAtClosing) {
              const text = closingLine(closingReason)
              sink.write(text)
              result.responseMessages.push({
                role: 'assistant',
                content: text,
                providerOptions: { sky: { hostNotice: true } },
              })
            }
          }
          return result
        } catch (err) {
          // When zero steps completed (e.g. every retry of the first request
          // failed), the SDK rejects all result promises with a generic
          // NoOutputGeneratedError — the real cause (an overloaded 529, an
          // exhausted retry) was only ever surfaced through onError. Prefer
          // the captured error so logs name what actually happened.
          throw streamError ?? err
        }
      })
    let usage = NO_USAGE
    const runRound = async () => {
      abortSignal?.throwIfAborted()
      roundPieces = 0
      const instructions = cachedInstructions(opts.instructions)
      const result = await invoke({
        instructions: this.provider().startsWith('openai') ? withOpenAIBreakpoints(instructions) : instructions,
        messages: withCacheTail(this.messages),
        sink,
        abortSignal,
      })
      if (result.usage) usage = addUsage(usage, tokenUsageOf(result.usage))
      if (this.invokeModel) turnMessages.push(...result.responseMessages)
      if (abortSignal?.aborted) {
        collectToolActivity(result)
        abortSignal.throwIfAborted()
      }
      if (result.error !== undefined) {
        // The partial result still names what executed before the stream
        // died — scan it so the failed turn keeps its tool trail.
        collectToolActivity(result)
        throw result.error
      }
      // A round that streamed nothing (a provider without chunk callbacks,
      // a scripted invoker) still delivers its text through the sink, so
      // no host needs a whole-text fallback of its own.
      if (roundPieces === 0) sink.write(result.text)
      sink.stepEnd()
      return result
    }

    // Record executed tool calls and web-search source URLs from one
    // invocation's result. Approval rounds re-invoke the model, so every
    // result must be scanned — not just the last, which loses whatever
    // ran in earlier rounds. An approved call executes at the start of
    // the continuation and can surface in steps, content parts, or tool
    // response messages depending on the SDK path; the seen set guards
    // the overlap.
    const seenToolCallIds = new Set<string>()
    const seenSourceCallIds = new Set<string>()
    const sourceUrls: string[] = []
    // deno-lint-ignore no-explicit-any
    const recordExecutedTool = (toolName: string, trc: any) => {
      if (trc?.toolCallId) {
        if (deniedCallIds.has(trc.toolCallId) || seenToolCallIds.has(trc.toolCallId)) return
        seenToolCallIds.add(trc.toolCallId)
      }
      const out = trc?.output
      turnTools.push({
        tool: toolName,
        input: toolInputDigest(trc?.input),
        outcome: out !== null && typeof out === 'object' && out.success === false ? 'error' : 'ok',
        tokens: estimateTokens(typeof out === 'string' ? out : JSON.stringify(out ?? '')),
      })
    }
    // deno-lint-ignore no-explicit-any
    const collectToolActivity = (r: any) => {
      for (const step of r.steps ?? []) {
        for (const tr of step.toolResults ?? []) {
          if (
            tr.toolName === 'web_search' &&
            Array.isArray(tr.output) &&
            (!tr.toolCallId || !seenSourceCallIds.has(tr.toolCallId))
          ) {
            if (tr.toolCallId) seenSourceCallIds.add(tr.toolCallId)
            for (const res of tr.output as Array<{ url?: string }>) {
              if (res.url) sourceUrls.push(res.url)
            }
          }
          recordExecutedTool(tr.toolName, tr)
        }
      }
      for (const part of r.content ?? []) {
        if (part.type === 'tool-result') recordExecutedTool(part.toolName, part)
      }
      for (const message of r.responseMessages ?? []) {
        if (message.role !== 'tool') continue
        for (const part of Array.isArray(message.content) ? message.content : []) {
          if (part.type === 'tool-result') recordExecutedTool(part.toolName, part)
        }
      }
    }

    // Rebuild a failed turn from completed exchanges only. The approval loop
    // pushes unfinished calls mid-turn; retaining those without matching
    // results would invalidate the next request.
    const historyMark = this.messages.length

    try {
      let result = await runRound()
      // The first step of the first round is the request the context was
      // assembled for; its count is what the window saw.
      const firstStep = result.steps?.[0]?.usage
      const requestTokens = firstStep ? realInputOf(tokenUsageOf(firstStep)) : undefined

      // Handle tool approval requests (e.g., slack_cli_post-self with needsApproval).
      // A policy function that answered 'approved' leaves a request+response PAIR
      // inline and the call already executed — only requests without a response
      // are pending and pause the turn.
      // deno-lint-ignore no-explicit-any
      const pendingApprovals = (content: any[] | undefined) => {
        // deno-lint-ignore no-explicit-any
        const answered = new Set(
          (content ?? [])
            .filter((part: any) => part.type === 'tool-approval-response')
            .map((part: any) => part.approvalId),
        )
        // deno-lint-ignore no-explicit-any
        return (content ?? []).filter(
          (part: any) => part.type === 'tool-approval-request' && !answered.has(part.approvalId),
        )
      }
      const deniedTools = new Set<string>()
      let approvalRound = 0
      let approvalRoundsExhausted = false
      while (pendingApprovals(result.content).length > 0) {
        if (++approvalRound > this.maxApprovalRounds) {
          approvalRoundsExhausted = true
          break
        }

        // deno-lint-ignore no-explicit-any
        this.messages.push(...(result.responseMessages as any))

        const approvalRequests = pendingApprovals(result.content)
        const approvals: Array<{
          type: 'tool-approval-response'
          approvalId: string
          approved: boolean
          reason?: string
        }> = []

        for (const request of approvalRequests) {
          // deno-lint-ignore no-explicit-any
          const { approvalId, toolCall } = request as any
          progress.start(toolCall.toolCallId, toolCall.toolName, 'waiting', toolCall.input)

          // A wrap request can arrive while the provider prepares an approval.
          if (wrapping() || deniedTools.has(toolCall.toolName)) {
            progress.end(toolCall.toolCallId, toolCall.toolName, { error: 'Tool call was declined.' })
            recordDeniedTool(toolCall)
            approvals.push({
              type: 'tool-approval-response',
              approvalId,
              approved: false,
              reason: wrapping()
                ? 'The user asked to wrap up without more tools.'
                : `User already denied ${toolCall.toolName} this turn. Do not request it again this turn.`,
            })
            continue
          }

          collectToolActivity(result)
          const decision = await withTiming({ kind: 'wait', name: 'tool:approval' }, () =>
            untilAborted(
              () =>
                this.approvalHandler({
                  toolName: toolCall.toolName,
                  input: toolCall.input,
                  ...(abortSignal ? { abortSignal } : {}),
                }),
              abortSignal,
            ),
          )
          abortSignal?.throwIfAborted()
          if (decision.approved && decision.input) {
            // The SDK executes the call from history on continuation. Update that
            // exact call, not just the separate approval-request representation.
            let replaced = false
            this.messages = this.messages.map((message) => {
              if (message.role !== 'assistant' || !Array.isArray(message.content)) return message
              return {
                ...message,
                content: message.content.map((part) => {
                  if (
                    part.type !== 'tool-call' ||
                    part.toolCallId !== toolCall.toolCallId ||
                    part.toolName !== toolCall.toolName
                  )
                    return part
                  replaced = true
                  return { ...part, input: decision.input }
                }),
              }
            })
            if (!replaced) throw new Error('The edited tool call is no longer available. Nothing was sent.')
            toolCall.input = decision.input
          }
          if (!decision.approved) {
            progress.end(toolCall.toolCallId, toolCall.toolName, {
              error: decision.reason ?? 'Tool call was declined.',
            })
            deniedTools.add(toolCall.toolName)
            recordDeniedTool(toolCall)
          }
          approvals.push({
            type: 'tool-approval-response',
            approvalId,
            approved: decision.approved,
            reason: decision.reason,
          })
        }

        // deno-lint-ignore no-explicit-any
        this.messages.push({ role: 'tool', content: approvals } as any)

        // Scan this round's result before the continuation replaces it —
        // denials were recorded at the approval prompt; their ids are
        // skipped so nothing double-counts.
        collectToolActivity(result)

        result = await runRound()
      }

      collectToolActivity(result)

      // The last request of the turn and its reply are what the next message starts from.
      const lastStep = result.steps?.at(-1)?.usage
      const last = lastStep ? tokenUsageOf(lastStep) : undefined
      const heldTokens = last ? realInputOf(last) + last.output : undefined

      // Push all response messages (including tool_use/tool_result pairs) to
      // preserve valid conversation history
      // deno-lint-ignore no-explicit-any
      this.messages.push(...(result.responseMessages as any))

      // Terminal event as well as a return value — a host consuming only
      // the stream can close its rendering on this without a second code
      // path for the turn ending.
      progress.finishIncomplete('The turn ended before this tool reported completion.')
      emit({ type: 'turn-complete', toolRecords: turnTools })

      return {
        text: reply,
        sourceUrls,
        toolRecords: turnTools,
        approvalRoundsExhausted,
        usage,
        ...(requestTokens !== undefined ? { requestTokens } : {}),
        ...(heldTokens !== undefined ? { heldTokens } : {}),
        ...(cutShort ? { cutShort } : {}),
        ...(cutShort === 'steps' ? { stepLimit: this.maxSteps } : {}),
      }
    } catch (err) {
      // An action may still be writing when its provider stream fails or is
      // stopped. Wait for its result before persisting the failed turn.
      await Promise.allSettled(executions)
      if (abortSignal?.aborted) {
        progress.finishIncomplete('The response was stopped before this tool reported completion.')
        this.messages.length = historyMark
        const text = stoppedReply(reply)
        const completed = stoppedToolMessages(turnMessages)
        const recorded = new Set(
          completed.flatMap((message) =>
            typeof message.content === 'string'
              ? []
              : message.content.flatMap((part) => (part.type === 'tool-result' ? [part.toolCallId] : [])),
          ),
        )
        for (const [id, messages] of completedExecutions) if (!recorded.has(id)) completed.push(...messages)
        this.messages.push(...completed, {
          role: 'assistant',
          content: text,
          providerOptions: { sky: { hostNotice: true } },
        })
        emit({ type: 'turn-complete', toolRecords: turnTools })
        return { text, sourceUrls, toolRecords: turnTools, usage, approvalRoundsExhausted: false, stopped: true }
      }
      progress.finishIncomplete('The turn failed before this tool reported completion.')
      // Keep completed results and rethrow clamped — raw SDK errors can
      // embed the entire message array, and hosts print and log the message.
      this.messages.length = historyMark
      const completed = stoppedToolMessages(turnMessages)
      const recorded = new Set(
        completed.flatMap((message) =>
          typeof message.content === 'string'
            ? []
            : message.content.flatMap((part) => (part.type === 'tool-result' ? [part.toolCallId] : [])),
        ),
      )
      for (const [id, messages] of completedExecutions) if (!recorded.has(id)) completed.push(...messages)
      this.messages.push(...completed)
      throw new TurnError(truncate(apiErrorMessage(err), MAX_TURN_ERROR_CHARS), turnTools, reply)
    }
  }
}

// -----------------------------------------------------------------------------
// The closing step
// -----------------------------------------------------------------------------

function researchCheckpoint(): ModelMessage {
  return {
    role: 'user',
    content:
      '[Sky] Reassess the latest research against the original request. Answer in full now if you have enough evidence or if the latest results are redundant. Continue only for specific unresolved questions where new evidence could change the answer. Do not narrate this check.',
  }
}

function stepWarning(remaining: number): ModelMessage {
  return {
    role: 'user',
    content: [
      `[Sky] You have at most ${remaining} more tool ${remaining === 1 ? 'round' : 'rounds'} before the final answer.`,
      'Start synthesizing the evidence now. Answer as soon as you have enough.',
      'Use remaining calls only for gaps that could change the answer or actions essential to the request.',
    ].join(' '),
  }
}

/**
 * What the model is told on the closing step — the reason, then the ask —
 * as the last message of the step. It is prompt only: response messages
 * never include it, so the history the next turn sees stays clean.
 */
export function closingMessage(reason: TurnCut | 'wrap', maxSteps: number): ModelMessage {
  const why = {
    steps: `This turn has used its ${maxSteps} tool ${maxSteps === 1 ? 'step' : 'steps'}.`,
    repetition: 'The same tool call was refused three times because it kept returning the same result.',
    stalled: 'The latest research rounds have yielded little new evidence.',
    wrap: 'The user asked you to wrap up the research now and answer the original request.',
  }[reason]
  return {
    role: 'user',
    content: [
      `[Sky] ${why} Do not call any tool now.`,
      'Give the most complete answer you can from the evidence already gathered.',
      'Address each part of the request in the requested format. Lead with your conclusions and cite the sources supporting key findings.',
      'When asked for advice, explain your recommendation, tradeoffs and next steps.',
      'Distinguish verified findings from uncertainty. Identify material gaps and how they affect the answer.',
      'Only claim actions confirmed by their results. Specify any requested actions left undone.',
      'Skip the progress recap and requests to continue.',
    ].join(' '),
  }
}

/** The engine's own last line when the closing step wrote none. */
export function closingLine(reason: TurnCut | 'wrap'): string {
  if (reason === 'wrap' || reason === 'stalled')
    return 'Research ended, but Sky could not write the answer. Ask Sky to summarize the findings already gathered.'
  return reason === 'steps'
    ? 'This turn stopped at its tool-step limit before finishing. Say "continue" to carry on.'
    : 'This turn stopped because a tool call kept repeating with the same result. Say "continue" to carry on.'
}
