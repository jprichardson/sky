import { open } from 'node:fs/promises'
import * as path from 'node:path'
import type { ChatEngineEvent } from '#shared/models/Chat/ChatEngine/mod.ts'
import { turnLimitOf } from '#universal/ai/turnLimit.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import type { McpToolResult } from '../mcp/client.ts'
import { BROWSER_TOOL_NAMES, type ToolCaller } from '../mcp/tools.ts'
import { readSignInResult } from '../signIn/outcome.ts'
import { browserOutcome, FINISH_TASK_TOOL } from './outcome.ts'

type Driver = 'reasoning' | 'jev'
type Ending = Parameters<typeof browserOutcome>[0]
type Status = 'ok' | 'failed' | 'blocked'
type Complete = (status: Status, reason?: string) => void

const browserTools = new Set([
  ...BROWSER_TOOL_NAMES,
  'sign_in',
  'sky_show_browser',
  'sky_read_linkedin_profile',
  'browser_tabs',
])
const hostTools = new Set(['wait_for_person', 'read_file', 'save_file', 'capture_profile', FINISH_TASK_TOOL])

// Even a native exception can contain credentials, selectors or page content.
// Only fixed categories may leave this function.
function failure(message: string) {
  if (/intercepts pointer events|covering this control/i.test(message)) return 'covered'
  if (/detached|not attached|no element|not found|changed or disappeared/i.test(message)) return 'page_changed'
  if (/timeout|timed out|did not answer/i.test(message)) return 'browser_timeout'
  if (/closed|disconnected|browser server stopped/i.test(message)) return 'browser_unavailable'
  if (/disabled/i.test(message)) return 'disabled'
  if (/not editable|read.only/i.test(message)) return 'not_editable'
  return 'action_failed'
}

function completeCall(done: Complete, name: string, result: McpToolResult) {
  const kind = (result.structuredContent as { kind?: unknown } | undefined)?.kind
  if (kind === 'authentication_required' || kind === 'protected_field') return done('blocked', kind)
  if (
    kind === 'browser_timeout' ||
    kind === 'browser_recovered' ||
    kind === 'not_editable' ||
    kind === 'text_not_confirmed'
  )
    return done('failed', kind)
  if (!result.isError && name !== 'sign_in') return done('ok')
  const text = result.content
    .flatMap((part) => (part.type === 'text' && 'text' in part && typeof part.text === 'string' ? [part.text] : []))
    .join('\n')
  if (result.isError) return done('failed', failure(text))
  const signed = readSignInResult(text)
  if (!signed) return done('failed', 'invalid_result')
  done(
    signed.status === 'navigated' || signed.status === 'submitted' ? 'ok' : 'blocked',
    signed.reason ?? signed.status,
  )
}

/** Append actions as they happen. Never serialize tool arguments, free text or whole return values. */
export class BrowserTaskTrace {
  private readonly file
  private pending = Promise.resolve()
  private step = 0
  private readonly active = new Map<string, Complete>()

  constructor(taskDir: string, driver: Driver) {
    this.file = open(path.join(taskDir, 'trace.jsonl'), 'wx', 0o600).catch(() => undefined)
    this.write({ kind: 'start', driver })
  }

  private write(record: Record<string, string | number | boolean | undefined>) {
    const line = JSON.stringify({ at: instantNow(), ...record }) + '\n'
    // Keep overlapping calls in order. A logging failure must never interrupt an action or prompt a retry.
    this.pending = this.pending
      .then(async () => {
        await (await this.file)?.appendFile(line)
      })
      .catch(() => {})
  }

  private begin(tool: string): Complete {
    const step = ++this.step
    const start = performance.now()
    this.write({ kind: 'action', step, tool })
    return (status, reason) => {
      this.write({ kind: 'result', step, tool, status, reason, ms: Math.round(performance.now() - start) })
    }
  }

  /** Observe the original worker result before the model adapter flattens it to text. */
  browser(client: ToolCaller): ToolCaller {
    return {
      callTool: async (name, args, options) => {
        const done = this.begin(browserTools.has(name) ? name : 'other')
        try {
          const result = await client.callTool(name, args, options)
          completeCall(done, name, result)
          return result
        } catch (error) {
          done('failed', options?.signal?.aborted ? 'cancelled' : failure(error instanceof Error ? error.message : ''))
          throw error
        }
      },
    }
  }

  /** The engine also runs host tools, including Jev's file checks after the browser closes. */
  hostEvent(event: ChatEngineEvent) {
    if (event.type !== 'tool-execution-start' && event.type !== 'tool-execution-end') return
    const { toolName, toolCallId } = event
    if (!hostTools.has(toolName)) return
    if (event.type === 'tool-execution-start') {
      if (!this.active.has(toolCallId)) this.active.set(toolCallId, this.begin(toolName))
      return
    }
    const done = this.active.get(toolCallId) ?? this.begin(toolName)
    this.active.delete(toolCallId)
    const output = event.output as { continued?: boolean; success?: boolean; captured?: boolean } | undefined
    if (output?.continued === false) done('blocked')
    else if (event.error || typeof output === 'string' || output?.success === false || output?.captured === false)
      done('failed')
    else done('ok')
  }

  async handoff(ask: () => Promise<boolean>): Promise<boolean> {
    const done = this.begin('wait_for_person')
    try {
      const continued = await ask()
      done(continued ? 'ok' : 'blocked')
      return continued
    } catch (error) {
      done('failed')
      throw error
    }
  }

  async end(result: Ending) {
    for (const done of this.active.values()) done('failed', 'interrupted')
    this.active.clear()
    this.write({
      kind: 'end',
      outcome: browserOutcome(result),
      cutShort: turnLimitOf({ cutShort: result.cutShort }).cutShort,
      stopped: result.stopped === true || undefined,
    })
    await this.pending
    await (await this.file)?.close().catch(() => {})
  }
}

/** The CLI owns the trace through the final report. Standalone drivers own theirs. */
export async function withBrowserTrace<T extends Ending>(
  options: { taskDir: string; trace?: BrowserTaskTrace; abortSignal?: AbortSignal },
  driver: Driver,
  run: (trace: BrowserTaskTrace) => Promise<T>,
  ending: (result: T) => Ending = (result) => result,
): Promise<T> {
  if (options.trace) return run(options.trace)
  const trace = new BrowserTaskTrace(options.taskDir, driver)
  let result: T | undefined
  try {
    result = await run(trace)
    return result
  } finally {
    await trace.end(result ? ending(result) : { outcome: 'failed', stopped: options.abortSignal?.aborted })
  }
}
