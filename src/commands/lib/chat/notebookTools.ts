/**
 * Auto-discover @AIChatTool decorated tasks and generate Vercel AI SDK tools.
 *
 * Reads the on-disk command manifest (built by the command-runner) which already
 * enumerates every command across `commands/all` + `commands.dirs` and stores an
 * `aiChatTool` flag set via runtime `isAIChatTool()` during manifest build. Schemas
 * are derived from task params via the shared jsonSchema module — zero duplication.
 */

import * as path from 'node:path'
import { jsonSchema, tool } from 'ai'
import colors from 'picocolors'
import { getManifest } from '#commands/all/cli/_commandsManifest.ts'
import { getAIChatToolOptions, isAIChatTool } from '#commands/lib/AIChatTool.ts'
import type { ApprovalSessionKeyFn, FormatApprovalFn, NeedsApprovalForFn } from '#commands/lib/AIChatTool.ts'
import type CommandContext from '#commands/lib/core/CommandContext.ts'
import { commandDescriptionToSchema, commandNameToToolName } from '#commands/lib/jsonSchema.ts'
import { Command, CommandService } from '#commands/mod.ts'
import { legalReviewChat, type LegalReviewChatContext } from '#lib/legalReview/chat.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import type { ToolApprovalConfig } from '#shared/models/Chat/ChatEngine/mod.ts'
import { apiErrorMessage } from '#shared/models/Chat/ChatEngine/turnErrorMessage.ts'
import { researchContext, type ResearchContext } from '#shared/models/Chat/researchContext.ts'
import truncate from '#shared/strings/truncate.ts'
import { CalendarSchedulingTurn, type CalendarSchedulingRun } from './calendarScheduling.ts'
import { pdfDraftModelOutput } from './pdfDrafts.ts'

// -----------------------------------------------------------------------------
// Discovery
// -----------------------------------------------------------------------------

async function findAIChatToolFiles(): Promise<string[]> {
  const manifest = await getManifest()
  return [...manifest.commands.core, ...manifest.commands.local, ...manifest.commands.global]
    .filter((c) => c.aiChatTool)
    .map((c) => c.file)
}

// -----------------------------------------------------------------------------
// Tool generation
// -----------------------------------------------------------------------------

export interface DiscoveredTool {
  toolName: string
  commandName: string
  description: string
  needsApproval: boolean
  // deno-lint-ignore no-explicit-any
  commandClass: any
}

/** A question a tool wants the user to settle, with the default it proposes. */
export interface ToolOpenQuestion {
  question: string
  why?: string
  proposed: string
}

/** The user's settled answer to one ToolOpenQuestion. */
export interface ToolQuestionAnswer {
  question: string
  answer: string
}

/**
 * Native question breakout: invoked between a tool's execution and its result
 * reaching the model, so the user answers in-terminal — Enter per question,
 * no chat turns, no context pipeline. Returning undefined leaves the result
 * untouched (the model narrates the questions instead).
 */
export type OnOpenQuestions = (
  toolName: string,
  questions: ToolOpenQuestion[],
) => Promise<ToolQuestionAnswer[] | undefined>

/** An external file a tool touched, named by title and web URL. */
export interface ExternalFileRef {
  title: string
  url: string
  /** The provider's file id, when the tool reports one (a Google fileId today). */
  id?: string
  /** What the tool did to it, when reported: 'created' | 'updated' | 'read'. */
  action?: string
  /** What it is, when reported: a Google 'doc' | 'sheet' | 'slides' today. */
  kind?: string
}

export interface CreateNotebookToolsOptions {
  /** Supplied by the host, so task provenance never depends on a model inventing a URL. */
  sourceChat?: string
  /** Retained scheduling results keep rejected workarounds blocked across turns and recovery. */
  calendarHistory?: () => readonly CalendarSchedulingRun[]
  researchContext?: ResearchContext
  legalReviewContext?: LegalReviewChatContext
  onOpenQuestions?: OnOpenQuestions
  /** The host can retain local artifacts and add browser URLs before the result enters model history. */
  prepareResult?: (commandName: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>
  /**
   * Fires after a tool succeeds with a `files` array naming external
   * artifacts (Google Docs/Sheets/Slides today). The host records them —
   * ai:chat cross-references them in the saved transcript's rel.
   */
  onExternalFiles?: (toolName: string, files: ExternalFileRef[]) => void
  /**
   * A writing tool's result named notebook documents it created (`path`,
   * `paths` or `created` under the notebook's time tree) — the session
   * records them as the chat's own products. Needs `notebookDir`.
   */
  onCreatedDocuments?: (toolName: string, paths: string[]) => void
  /** The notebook root that created-document paths must fall under */
  notebookDir?: string
  /** The host's Stop for this one call: the command sees it as `context.signal`. */
  signal?: AbortSignal
  /**
   * Where the host keeps what this chat makes: the day's own folder for it. A maker saves there
   * unless the call names a place, so nothing is left on the Desktop to be tidied away.
   */
  keepIn?: string
}

/**
 * Point a maker at the folder the host keeps made things in. Each maker names its place its own
 * way: a folder for images and podcasts, a whole path for a PDF. A draft PDF is the model checking
 * its own pages and stays in scratch; a place the call names stands.
 */
function keepWithDay(command: string, args: Record<string, unknown>, dir: string): void {
  if (command === 'ai:image' || command === 'ai:podcast') {
    args.out ??= dir
  } else if (command === 'markdown:pdf' && args.draft !== true && args.output === undefined) {
    if (typeof args.file !== 'string') return
    args.output = path.join(dir, `${path.basename(args.file, path.extname(args.file))}.pdf`)
  }
}

/**
 * Extract a well-formed openQuestions array from a tool result payload.
 * Convention: any AI chat tool may return `openQuestions` in this shape to
 * request the native breakout; malformed shapes are ignored.
 */
function extractOpenQuestions(payload: Record<string, unknown>): ToolOpenQuestion[] | undefined {
  const raw = payload.openQuestions
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const questions: ToolOpenQuestion[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return undefined
    const q = item as Record<string, unknown>
    if (typeof q.question !== 'string' || !q.question.trim()) return undefined
    if (typeof q.proposed !== 'string' || !q.proposed.trim()) return undefined
    questions.push({
      question: q.question,
      why: typeof q.why === 'string' ? q.why : undefined,
      proposed: q.proposed,
    })
  }
  return questions
}

/**
 * Extract well-formed external-file references from a tool result payload.
 * Convention: a tool may return `files` entries with a string `title` and
 * `url` to report the external artifacts it touched; entries without a URL
 * (or a malformed array) are skipped rather than failing the call.
 */
export function extractExternalFiles(payload: Record<string, unknown>): ExternalFileRef[] {
  const raw = payload.files
  if (!Array.isArray(raw)) return []
  const files: ExternalFileRef[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const f = item as Record<string, unknown>
    if (typeof f.title !== 'string' || !f.title.trim()) continue
    if (typeof f.url !== 'string' || !f.url.trim()) continue
    const ref: ExternalFileRef = { title: f.title, url: f.url }
    if (typeof f.id === 'string' && f.id.trim()) ref.id = f.id
    if (typeof f.action === 'string' && f.action.trim()) ref.action = f.action
    if (typeof f.kind === 'string' && f.kind.trim()) ref.kind = f.kind
    files.push(ref)
  }
  return files
}

const discoveredTools: DiscoveredTool[] = []

/**
 * Files already reported as unimportable. ai:chat rebuilds its tools every
 * turn, so without this the same failure would warn on every turn and append
 * a line to the error log each time.
 */
const reportedImportFailures = new Set<string>()

/**
 * Discover @AIChatTool decorated tasks. Returns metadata for each tool
 * without generating AI SDK tool objects.
 */
export async function discoverAIChatTools(): Promise<DiscoveredTool[]> {
  const files = await findAIChatToolFiles()
  const results: DiscoveredTool[] = []

  for (const file of files) {
    try {
      // deno-lint-ignore no-explicit-any
      const mod = (await import(file)) as any
      const TaskClass = mod.default

      if (!TaskClass || !(TaskClass.prototype instanceof Command)) continue
      if (!isAIChatTool(TaskClass)) continue

      const options = getAIChatToolOptions(TaskClass)!
      const desc = TaskClass.description
      if (!desc?.name) continue

      results.push({
        toolName: commandNameToToolName(desc.name),
        commandName: desc.name,
        description: desc.description,
        needsApproval: options.needsApproval ?? true,
        commandClass: TaskClass,
      })
    } catch (err) {
      // The manifest said aiChatTool:true, but the file no longer imports —
      // typically an external group whose `node_modules` went missing, so
      // `@skywrite/*` can't resolve. Swallowing this dropped the tool with no
      // trace at scan time (the manifest was built while it still worked) or
      // at chat time, leaving a session that silently cannot act.
      const message = (err as Error).message
      if (!reportedImportFailures.has(file)) {
        reportedImportFailures.add(file)
        console.warn(colors.yellow(`⚠ [sky] ai:chat tool unavailable: failed to import ${file} — ${message}`))
        await logAIError({
          source: 'ai:chat',
          stage: 'tools:discover',
          message: `Failed to import AI chat tool ${file}: ${message}`,
        })
      }
    }
  }

  return results
}

/**
 * Error strings crossing the tool boundary are clamped: the failure class
 * guarded against below is precisely "an error carrying megabytes".
 */
const MAX_TOOL_ERROR_CHARS = 2000

// This trusted envelope is rebuilt for each user turn. A failed analysis cannot become a new minutes-long
// attempt just because the model rewords focus or splits the same file list. Status and add remain available.
// A request rejected before analysis (a file the tool cannot find) leaves no entry: the corrected call is the
// fix, and blocking it left a turn with no review at all.
const reviewAttempts = new WeakMap<LegalReviewChatContext, { failure?: string }>()

/**
 * Run one tool call: execute the command and shape its CommandResult into
 * the model-facing tool output. The output is embedded raw into the next
 * SDK step's message array and zod-validated as JSON there, so everything
 * returned here must be plain JSON — see the boundary comments inside.
 * Exported as the unit under test; createNotebookTools wires it per tool.
 */
/**
 * A blank string is no value. A model fills the optional string parameters
 * it has nothing to say about with "" — a `file: ""` that reads as a target
 * and asks for a go, a `reasoning: ""` that reads as a profile name and
 * fails the call before it starts. Every tool input passes through here
 * before the approval policy sees it and before the command runs. False,
 * zero and an empty list stay: they say something.
 */
export function withoutBlankStrings(input: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && value.trim() === '') continue
    clean[key] = value
  }
  return clean
}

export async function runToolCommand(
  tasks: CommandService,
  entry: Pick<DiscoveredTool, 'toolName' | 'commandName'> & { needsApproval?: boolean },
  input: Record<string, unknown>,
  options: CreateNotebookToolsOptions = {},
): Promise<Record<string, unknown>> {
  const reviewTurn =
    entry.commandName === 'legal:review' && (withoutBlankStrings(input).action ?? 'review') === 'review'
      ? options.legalReviewContext
      : undefined
  const previous = reviewTurn ? reviewAttempts.get(reviewTurn) : undefined
  if (previous) {
    return {
      success: false,
      status: 'fail',
      retryable: false,
      error: truncate(
        previous.failure
          ? `Legal review already failed in this turn. Do not start another analysis, including with reworded focus or a subset of the files. Use action=status and explain the failure to the user. Earlier error: ${previous.failure}`
          : 'Legal review is already running in this turn. Wait for that result instead of starting another analysis.',
        MAX_TOOL_ERROR_CHARS,
      ),
    }
  }
  if (reviewTurn) reviewAttempts.set(reviewTurn, {})
  const args = withoutBlankStrings(input)
  if (entry.commandName === 'day:items:add') {
    delete args.sourceChat
    if (options.sourceChat) args.sourceChat = options.sourceChat.replaceAll('(', '%28').replaceAll(')', '%29')
  }
  if (options.keepIn) keepWithDay(entry.commandName, args, options.keepIn)
  // A Stop from the host reaches the command through its context signal.
  const scoped = options.signal ? tasks.withSignal(options.signal) : tasks
  const runCommand = () => scoped.run(entry.commandName, args)
  const run = () =>
    entry.commandName === 'ai:research' && options.researchContext
      ? researchContext.run(options.researchContext, runCommand)
      : runCommand()
  // legal:review reports a request it rejected before registering any agreement. Nothing was analyzed, so
  // that failure leaves the turn open for the corrected call; every other failure ends analysis for the turn.
  let rejected = false
  const legalContext = options.legalReviewContext && {
    ...options.legalReviewContext,
    rejected: () => {
      rejected = true
    },
  }
  const reviewFailed = (failure: string) => {
    if (!reviewTurn) return
    if (rejected) reviewAttempts.delete(reviewTurn)
    else reviewAttempts.set(reviewTurn, { failure })
  }
  let result
  try {
    result =
      (entry.commandName === 'legal:review' || entry.commandName === 'legal:annotate') && legalContext
        ? await legalReviewChat.run(legalContext, run)
        : await run()
  } catch (error) {
    reviewFailed(truncate(error instanceof Error ? error.message : String(error), MAX_TOOL_ERROR_CHARS))
    throw error
  }
  if (result.status !== 'success') {
    // Failures cross this boundary as message strings only — never the
    // Error instance. A class instance fails the next step's validation
    // and kills the whole turn (an APICallError even drags the full
    // rejected request body along in requestBodyValues). The command's own
    // message can be a generic label, so the cause rides with it, naming
    // the provider when its model API failed. A message that is only the
    // cause's own is not said twice.
    const label = result.message === result.error?.message ? undefined : result.message
    const detail = [label, result.error && apiErrorMessage(result.error)]
      .filter((m): m is string => Boolean(m))
      .filter((m, i, all) => all.indexOf(m) === i)
      .join(': ')
    const error = truncate(detail || `Failed: ${entry.commandName}`, MAX_TOOL_ERROR_CHARS)
    reviewFailed(error)
    // These failures carry completed effects. Keep the receipts so a retry
    // can inspect already-saved files or the original calendar operation.
    const receipt =
      ['calendar:schedule', 'calendar:update', 'google:email:attachments:download'].includes(entry.commandName) &&
      result.data &&
      typeof result.data === 'object'
        ? (JSON.parse(JSON.stringify(result.data)) as Record<string, unknown>)
        : {}
    return {
      ...receipt,
      success: false,
      // Business-rule 'fail' vs unexpected 'error' — the model reads this.
      status: result.status,
      error,
      ...(reviewTurn ? { retryable: rejected } : {}),
    }
  }

  if (reviewTurn) reviewAttempts.delete(reviewTurn)

  const raw: Record<string, unknown> = { success: true, ...(result.data as Record<string, unknown>) }
  const payload = options.prepareResult ? await options.prepareResult(entry.commandName, raw) : raw

  if (options.onExternalFiles) {
    const files = extractExternalFiles(payload)
    if (files.length > 0) options.onExternalFiles(entry.toolName, files)
  }

  // Only a tool that writes can create a document; a reader's `path` is what it read.
  if (options.onCreatedDocuments && options.notebookDir && entry.needsApproval !== false) {
    const created = createdDocumentPaths(payload, options.notebookDir)
    if (created.length > 0) options.onCreatedDocuments(entry.toolName, created)
  }

  // Tools returning openQuestions get the native breakout: the user
  // settles them here, between execution and the model seeing the
  // result — no chat turns spent on Q&A
  const questions = extractOpenQuestions(payload)
  if (questions && options.onOpenQuestions) {
    const answers = await options.onOpenQuestions(entry.toolName, questions)
    if (answers) {
      payload.answers = answers
      payload.openQuestions = []
    }
  }

  // The success payload crosses the same boundary: anything that is not
  // plain JSON (a class instance, a Date, an undefined array element)
  // fails the SDK's next-step validation just like the Error above. The
  // roundtrip flattens it to plain JSON and drops undefined-valued keys
  // instead of shipping them.
  return JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
}

/**
 * Markdown documents under the notebook's time tree that a tool result names
 * as its own: a `path`, or every entry of `paths` / `created`. Anything else a
 * result carries — attachments, URLs, files it read — is not a created document.
 */
export function createdDocumentPaths(payload: Record<string, unknown>, notebookDir: string): string[] {
  const timeRoot = path.join(path.resolve(notebookDir), 'time') + path.sep
  const candidates = [
    payload.path,
    ...(Array.isArray(payload.paths) ? payload.paths : []),
    ...(Array.isArray(payload.created) ? payload.created : []),
  ]
  const out: string[] = []
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.endsWith('.md')) continue
    const abs = path.resolve(notebookDir, candidate)
    if (abs.startsWith(timeRoot) && !out.includes(abs)) out.push(abs)
  }
  return out
}

/**
 * Discover @AIChatTool decorated tasks and create Vercel AI SDK tools.
 *
 * Filters the on-disk command manifest by `aiChatTool`, then imports each
 * matching file to read its CommandDescription params and decorator options.
 */
export async function createNotebookTools(
  tasks: CommandService,
  options: CreateNotebookToolsOptions = {},
): Promise<Record<string, unknown>> {
  const discovered = await discoverAIChatTools()
  const tools: Record<string, unknown> = {}
  const calendarTurn = new CalendarSchedulingTurn(options.calendarHistory)

  discoveredTools.length = 0

  for (const entry of discovered) {
    const schema = commandDescriptionToSchema(entry.commandClass.description)

    discoveredTools.push(entry)

    tools[entry.toolName] = tool({
      description: entry.description,
      inputSchema: jsonSchema<Record<string, unknown>>(schema),
      // The SDK hands each call the turn's abort signal; the command gets it as its own.
      execute: (input: Record<string, unknown>, call?: { abortSignal?: AbortSignal }) => {
        const run = () => runToolCommand(tasks, entry, input, { ...options, signal: call?.abortSignal })
        return entry.commandName === 'calendar:schedule' ? calendarTurn.run(input, run) : run()
      },
      ...(entry.commandName === 'markdown:pdf' ? { toModelOutput: pdfDraftModelOutput } : {}),
    })
  }

  return tools
}

/**
 * The tool set a host offers when it cannot ask: every discovered tool
 * that declares it needs no approval, and nothing else. Default-deny — a
 * tool that ships later without a declaration is excluded, never exposed
 * to a surface with no approval path.
 */
export async function createAutoApprovedTools(
  tasks: CommandService,
  options: CreateNotebookToolsOptions = {},
): Promise<Record<string, unknown>> {
  const all = await createNotebookTools(tasks, options)
  const allowed = new Set(discoveredTools.filter((t) => t.needsApproval === false).map((t) => t.toolName))
  return Object.fromEntries(Object.entries(all).filter(([name]) => allowed.has(name)))
}

export interface ToolApprovalConfigOptions {
  /** Host context for policies that inspect saved drafts instead of trusting tool arguments. */
  context?: CommandContext
  /**
   * The host's check of a call's stable key (see approvalSessionKey) against
   * what the person already allowed — the file grants ledger, and the files
   * pasted into this process. A blessed call returns 'approved' and executes
   * inline — no prompt, no approval round. Absent, every gated tool
   * statically prompts.
   */
  isBlessed?: (toolName: string, sessionKey: string) => boolean | Promise<boolean>
  /** Fired when a blessed call auto-approves — the host's one status line. */
  onAutoApproved?: (toolName: string, sessionKey: string) => void
}

/**
 * Generation-time approval policy for the discovered tools. AI SDK 7 moved
 * approval off the tool definition (tool-level needsApproval is deprecated)
 * onto the streamText/generateText call; the decorator's needsApproval flag
 * remains the source of truth and is translated here. Call after
 * createNotebookTools(), which populates the registry.
 */
export function createToolApprovalConfig(options: ToolApprovalConfigOptions = {}): ToolApprovalConfig {
  const config: ToolApprovalConfig = {}
  for (const entry of discoveredTools) {
    if (!entry.needsApproval) continue
    config[entry.toolName] = toolApprovalPolicy(
      {
        toolName: entry.toolName,
        sessionKey: entry.commandClass.approvalSessionKey as ApprovalSessionKeyFn | undefined,
        needsApprovalFor: entry.commandClass.needsApprovalFor as NeedsApprovalForFn | undefined,
      },
      options,
    )
  }
  return config
}

/** The statics a gated tool may declare about when it needs a go. */
export interface ToolApprovalStatics {
  toolName: string
  sessionKey?: ApprovalSessionKeyFn
  needsApprovalFor?: NeedsApprovalForFn
}

/**
 * One gated tool's policy: a call the tool itself exempts runs; a call
 * whose key the session blessed runs; everything else asks. A tool with
 * neither static, or a host with no blessings and a tool with no
 * exemption, gets the plain static gate.
 */
export function toolApprovalPolicy(
  tool: ToolApprovalStatics,
  options: ToolApprovalConfigOptions = {},
): ToolApprovalConfig[string] {
  const { isBlessed, onAutoApproved, context } = options
  const { toolName, sessionKey, needsApprovalFor } = tool
  const blessable = Boolean(isBlessed && sessionKey)
  if (!blessable && !needsApprovalFor) return 'user-approval'
  return async (raw) => {
    const input = withoutBlankStrings(raw)
    if (needsApprovalFor && !(await needsApprovalFor(input, context))) return 'approved'
    const key = sessionKey?.(input)
    if (key !== undefined && (await isBlessed?.(toolName, key))) {
      onAutoApproved?.(toolName, key)
      return 'approved'
    }
    return 'user-approval'
  }
}

/** Tools whose approval scopes to a stable per-file key — the ones session blessings can cover. */
export function sessionKeyToolNames(): string[] {
  return discoveredTools
    .filter((t) => t.needsApproval && Boolean(t.commandClass.approvalSessionKey))
    .map((t) => t.toolName)
}

/**
 * Get the formatApproval function for a tool, if the task class defines one.
 */
export function getApprovalFormatter(toolName: string): FormatApprovalFn | undefined {
  const found = discoveredTools.find((t) => t.toolName === toolName)
  if (!found) return undefined
  return found.commandClass.formatApproval as FormatApprovalFn | undefined
}

/**
 * Get the approvalSessionKey function for a tool, if the task class defines
 * one — the key a go on the call stands for, in every chat from then on.
 */
export function getApprovalSessionKey(toolName: string): ApprovalSessionKeyFn | undefined {
  const found = discoveredTools.find((t) => t.toolName === toolName)
  if (!found) return undefined
  return found.commandClass.approvalSessionKey as ApprovalSessionKeyFn | undefined
}
