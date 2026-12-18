import { writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import colors from 'picocolors'
import { createFileTools, READ_FILE_TOOL } from '#commands/lib/chat/fileTools.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { DIR_DAY_ATTACHMENTS, DIR_STATE } from '#config'
import { ExistingBrowserSettingsStore } from '#lib/browser/existing/settings.ts'
import { askWith } from '#lib/browser/jev/decide.ts'
import { runEpilogue } from '#lib/browser/jev/epilogue.ts'
import { jevBrowserOutcome, runJevTask } from '#lib/browser/jev/runJevTask.ts'
import { browserTaskHost } from '#lib/browser/task/host.ts'
import { browserOutcome, type BrowserReport, FINISH_TASK_TOOL } from '#lib/browser/task/outcome.ts'
import { runBrowserTask, WAIT_FOR_PERSON_TOOL } from '#lib/browser/task/runTask.ts'
import { createTaskDir, taskFiles } from '#lib/browser/task/taskDir.ts'
import { BrowserTaskTrace } from '#lib/browser/task/trace.ts'
import { prepareBrowserUploads } from '#lib/browser/task/uploads.ts'
import { PasswordManagerSettingsStore } from '#lib/credentials/passwordManagers.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import { hasKey } from '#shared/ai/keychainAuthFetch.ts'
import { OPENAI_SECRET } from '#shared/ai/llm/openaiProvider.ts'
import { aiModelByProfile, getProfile, resolveProfile, roleProfile } from '#shared/ai/models.ts'
import { readSkyConfigFile } from '#shared/config/loader.ts'
import type { ChatEngineEvent, TurnCut } from '#shared/models/Chat/ChatEngine/mod.ts'
import type { Attachment } from '#shared/models/Markdown/Document/attachment.ts'
import { createSaveFileTool, SAVE_FILE_TOOL } from './lib/saveFileTool.ts'

// browser:task — Sky does something in a real browser window on the
// person's behalf: opens sites, signs in with their help, finds things,
// downloads and checks files. The design lives in lib/browser/docs.
//
// Two drivers. By default a language model reads the page and calls the
// browser tools itself. With the Experimental switch on, TypeSafe's Jev
// picks each move from a table of the page instead, with the reasoning
// model reading, typing and finishing.

/**
 * The model that drives the browser: GPT 6.1 Sol on OpenAI's Ultrafast tier,
 * for speed, since a task waits on it at every move. Without an OpenAI key,
 * the person's reasoning model drives instead.
 */
const BROWSER_PROFILE = 'default-gpt-6.1-sol-ultrafast'
const browserModel = async (secrets: SecretsProvider): Promise<{ profile: string; name: string }> =>
  (await hasKey(secrets, OPENAI_SECRET))
    ? { profile: BROWSER_PROFILE, name: getProfile(BROWSER_PROFILE).label ?? BROWSER_PROFILE }
    : { profile: roleProfile('reasoning'), name: 'your reasoning model' }

/**
 * The Jev driver's language model: the person's reasoning role, one effort
 * rung down. It reads pages and failures for Jev, types into fields, and
 * writes the ending — checks the files, saves them, reports.
 */
const jevLanguageModel = () => resolveProfile(getProfile(roleProfile('reasoning')), { effort: 'medium' })

const params = {
  objective: Arg.string('What to do in the browser, in plain words'),
  uploadFile: Flag.stringArray('Exact files to upload; repeat for multiple files', { optional: true }),
  uploadOrigin: Flag.string('Exact HTTPS destination origin for these uploads', { optional: true }),
}

type Params = InferParams<typeof params>

/** One dim line per browser move, in the person's words rather than the tool's. */
function toolLine(name: string, input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>
  const target = String(o.element ?? o.target ?? '')
  switch (name) {
    case 'browser_navigate':
      return `Opening ${o.url}`
    case 'browser_navigate_back':
      return 'Going back'
    case 'browser_snapshot':
      return 'Looking at the page'
    case 'browser_find':
      return `Finding "${o.text ?? o.regex}"`
    case 'browser_click':
      return `Clicking ${target}`
    case 'browser_type':
      return `Typing into ${target}`
    case 'browser_fill_form':
      return 'Filling in the form'
    case 'browser_press_key':
      return `Pressing ${o.key}`
    case 'browser_select_option':
      return `Choosing ${target}`
    case 'browser_wait_for':
      return o.text ? `Waiting for "${o.text}"` : o.textGone ? `Waiting for "${o.textGone}" to go` : 'Waiting'
    case 'browser_tabs':
      return `Tabs: ${o.action}`
    case 'browser_take_screenshot':
      return 'Taking a screenshot'
    case 'browser_file_upload':
      return `Uploading ${(o.paths as string[] | undefined)?.join(', ') ?? 'a file'}`
    case READ_FILE_TOOL:
      return `Reading ${o.path}`
    case SAVE_FILE_TOOL:
      return `Saving ${o.path} to ${o.to}`
    case WAIT_FOR_PERSON_TOOL:
    case FINISH_TASK_TOOL:
      return ''
    default:
      return `Running: ${name}`
  }
}

export default class BrowserTaskCommand extends Command {
  static override description: CommandDescription = {
    name: 'browser:task',
    description:
      'Do something in a real browser on your behalf: open sites, sign in with your help, find things, download and check files.',
    params,
  }

  async run(request: CommandArgs<Params>): Promise<CommandResult> {
    try {
      return await this.executeTask(request)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return CommandResult.error(error instanceof Error ? error : message, message, {
        outcome: 'failed',
        report: message,
      })
    }
  }

  private async executeTask({ context, args }: CommandArgs<Params>): Promise<CommandResult> {
    const { output, prompt } = context
    const now = context.notebookNow
    const objective = args.objective.trim()
    if (!objective) return CommandResult.fail('Say what to do in the browser, in plain words.', { outcome: 'failed' })
    const uploadRequest =
      browserTaskHost.getStore()?.uploads ??
      (args.uploadFile?.length && args.uploadOrigin ? { paths: args.uploadFile, origin: args.uploadOrigin } : undefined)
    if ((args.uploadFile || args.uploadOrigin) && !uploadRequest)
      return CommandResult.fail('Uploads need both --upload-file and --upload-origin.', { outcome: 'failed' })
    const passwordManagers = await new PasswordManagerSettingsStore(
      path.join(DIR_STATE, 'credentials', 'sources.json'),
    ).read()
    const existingBrowser = await new ExistingBrowserSettingsStore().read()
    const privateSignIn =
      !!existingBrowser ||
      process.platform === 'darwin' ||
      !!uploadRequest ||
      passwordManagers.sources.length > 0 ||
      !!passwordManagers.nativeBrowser

    const task = await createTaskDir(now, objective)
    output.log(colors.dim(`Task folder: ${task.dir}`))
    output.log(
      colors.dim(
        existingBrowser
          ? 'Sky uses your Brave sign-ins in a window of its own and leaves your other windows alone. Brave stays open when the task ends.'
          : privateSignIn
            ? 'Sky opens a private browser for this task. Approve sign-in in the native dialog; the session closes when the task ends.'
            : 'Sky’s browser opens a tab of its own for this task; the window stays open after.',
      ),
    )
    // Jev drives only when the Experimental switch is on.
    // File selection is a reasoning-driver operation; Jev's page-action table has no file chooser move.
    const jev = !uploadRequest && readSkyConfigFile()?.parsed.experimental?.jevBrowser === true
    const driver = await browserModel(context.secrets)
    output.log(
      colors.dim(
        jev
          ? 'Driver: Jev picks the moves; your reasoning model reads, types, and finishes.'
          : `Driver: ${driver.name} reads the page and makes the moves.`,
      ),
    )

    // The streamed reply leaves the line open between deltas; a tool line
    // or a question closes it first.
    let midLine = false
    const savedFiles = new Map<string, string>()
    const savingSources = new Map<string, string>()
    const finalFiles = (files: string[]) => [
      ...new Set([...files.map((file) => savedFiles.get(path.resolve(file)) ?? file), ...savedFiles.values()]),
    ]
    const closeLine = () => {
      if (!midLine) return
      output.write('\n')
      midLine = false
    }
    const onEvent = (event: ChatEngineEvent) => {
      switch (event.type) {
        case 'tool-execution-start': {
          const input = event.input as { path?: string } | undefined
          if (event.toolName === SAVE_FILE_TOOL && typeof input?.path === 'string')
            savingSources.set(event.toolCallId, input.path)
          return
        }
        case 'text-delta': {
          const text = midLine ? event.text : event.text.replace(/^\n+/, '')
          if (!text) return
          output.write(text)
          midLine = !text.endsWith('\n')
          return
        }
        case 'tool-call': {
          const line = toolLine(event.toolName, event.input)
          if (!line) return
          closeLine()
          output.log(colors.dim(line))
          return
        }
        case 'tool-execution-end':
          if (event.toolName === SAVE_FILE_TOOL && !event.error) {
            const result = event.output as { success?: boolean; savedTo?: string }
            const source = savingSources.get(event.toolCallId)
            if (result?.success && result.savedTo && source)
              savedFiles.set(path.resolve(task.filesDir, source), result.savedTo)
          }
          savingSources.delete(event.toolCallId)
          if (!event.error) return
          closeLine()
          output.log(colors.yellow(`  ${event.toolName}: ${event.error}`))
          return
        case 'turn-complete':
          closeLine()
          return
      }
    }

    // The person is needed: say why, then wait at the terminal. Enter means
    // they are done; no one at the keyboard means the task cannot go on. The
    // task's window comes forward only when someone will act in it.
    const onNeedsYou = async (message: string, show?: () => Promise<void>): Promise<boolean> => {
      closeLine()
      output.log('')
      output.log(colors.bold('Sky needs you in the browser window:'))
      output.log(message)
      const host = browserTaskHost.getStore()
      if (host) return host.needsYou(message, show)
      if (!prompt.interactive) {
        output.log(colors.yellow('No one is at the keyboard to help, so the task stops here.'))
        return false
      }
      await show?.()
      const done = await prompt.confirm({ message: 'Done — should Sky look again?', initial: true })
      return done === true
    }

    const attachments: Attachment[] = []
    const finish = async (
      result: BrowserReport & {
        files: string[]
        server?: string
        steps?: number
        cutShort?: TurnCut
        stopped?: boolean
        signInFailure?: string
      },
      error?: Error,
    ) => {
      closeLine()
      const outcome = browserOutcome(result)
      await trace.end(result)
      const { report, server } = result
      const files = finalFiles(result.files)
      await writeFile(
        path.join(task.dir, 'report.md'),
        [
          '---',
          `created: ${now.date}`,
          `updated: ${now.date}`,
          `task: ${JSON.stringify(objective)}`,
          `outcome: ${outcome}`,
          ...(server ? [`browser: ${server}`] : []),
          '---',
          '',
          report.trim(),
          '',
          ...(files.length > 0 ? ['## Files', '', ...files.map((file) => `- ${file}`), ''] : []),
        ].join('\n'),
      )
      output.log('')
      output.log(report)
      if (files.length) {
        output.log(colors.dim('Files:'))
        for (const file of files) output.log(colors.dim(`  ${file}`))
      }
      const data = {
        id: task.id,
        dir: task.dir,
        outcome,
        report,
        files,
        attachments: attachments.map((a) => a.file),
        ...(jev ? { driver: 'jev', steps: result.steps } : {}),
        ...(result.signInFailure ? { signInFailure: result.signInFailure } : {}),
        ...(result.cutShort ? { cutShort: result.cutShort } : {}),
        ...(result.stopped ? { stopped: true } : {}),
      }
      if (error) return CommandResult.error(error, error.message, data)
      return outcome === 'completed'
        ? CommandResult.success(data)
        : CommandResult.fail(`Browser task ${outcome}. See ${path.join(task.dir, 'report.md')}`, data)
    }
    const failed = async (cause: unknown) => {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      const files = await taskFiles(task.filesDir).catch(() => [])
      if (context.signal?.aborted)
        return finish({ outcome: 'partial', stopped: true, report: 'The browser task was stopped.', files })
      return finish(
        { outcome: 'failed', report: `The task failed before it finished.\n\n${error.message}`, files },
        error,
      )
    }
    const tools = {
      ...createFileTools({
        today: now.plainDateTime.plainDate,
        attachmentsRoot: DIR_DAY_ATTACHMENTS,
        cwd: task.filesDir,
        allowedRoot: privateSignIn ? task.filesDir : undefined,
        onAttachments: (files) => attachments.push(...files),
      }),
      ...createSaveFileTool({ filesDir: task.filesDir, cwd: process.cwd() }),
    }

    const trace = new BrowserTaskTrace(task.dir, jev ? 'jev' : 'reasoning')
    if (jev) {
      let language
      let jevResult
      try {
        language = jevLanguageModel()
        jevResult = await runJevTask({
          trace,
          objective,
          ask: askWith(decisionModel('default', { secrets: context.secrets })),
          typingModel: language,
          adviserModel: language,
          readerModel: language,
          taskDir: task.dir,
          filesDir: task.filesDir,
          onNeedsYou,
          privateSignIn,
          // With the person's own Brave, a task works in a window of its own and never takes focus for a move.
          background: true,
          onStep: (line) => output.log(colors.dim(line)),
          abortSignal: context.signal,
        })
      } catch (error) {
        return failed(error)
      }
      // A failed sign-in or unanswered handoff ends the attempt before any more file operations.
      const blocked = jevResult.signInFailure ?? jevResult.handoff
      if (blocked)
        return finish({
          outcome: 'blocked',
          report: blocked,
          files: jevResult.files,
          server: jevResult.server,
          signInFailure: jevResult.signInFailure,
          steps: jevResult.steps.length,
        })
      // Jev stops making moves. The final page reading or file checks must still verify the task.
      let report = jevResult.report
      let outcome = jevBrowserOutcome(jevResult)
      if (jevResult.files.length > 0 && jevResult.outcome !== 'stopped' && !context.signal?.aborted) {
        output.log('')
        output.log(
          colors.dim(
            `Checking ${jevResult.files.length === 1 ? 'the file' : `${jevResult.files.length} files`}, one at a time, then finishing up…`,
          ),
        )
        try {
          const ending = await runEpilogue({
            model: language,
            goal: objective,
            tools,
            history: jevResult.history,
            files: jevResult.files,
            outcome: jevResult.reason ?? jevResult.outcome,
            when: `${now.date} ${now.time}`,
            onEvent: (event) => {
              trace.hostEvent(event)
              onEvent(event)
            },
            abortSignal: context.signal,
          })
          closeLine()
          if (jevResult.outcome === 'done') {
            report = ending.report
            outcome = ending.outcome
          } else {
            report = [jevResult.reason ?? jevResult.report, ending.report].join('\n\n')
          }
        } catch (error) {
          closeLine()
          const message = error instanceof Error ? error.message : String(error)
          output.log(colors.yellow(`The ending failed: ${message}`))
          report = `${jevResult.report}\n\nThe ending failed: ${message}`
          if (jevResult.outcome === 'done') outcome = 'partial'
        }
      }
      const stopped = jevResult.outcome === 'stopped' || context.signal?.aborted
      return finish({
        outcome,
        report,
        files: jevResult.files,
        server: jevResult.server,
        stopped,
        cutShort: jevResult.outcome === 'out_of_steps' ? 'steps' : undefined,
        steps: jevResult.steps.length,
      })
    }

    let result
    try {
      const uploads = uploadRequest
        ? await prepareBrowserUploads(uploadRequest.paths, uploadRequest.origin, task.dir)
        : undefined
      result = await runBrowserTask({
        trace,
        objective,
        uploads,
        model: aiModelByProfile(driver.profile),
        taskDir: task.dir,
        filesDir: task.filesDir,
        when: `${now.date} ${now.time}`,
        tools,
        onNeedsYou,
        privateSignIn,
        background: true,
        onEvent,
        abortSignal: context.signal,
      })
    } catch (error) {
      return failed(error)
    }
    return finish(result)
  }
}
