import { readFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { isStepCount, streamText } from 'ai'
import open from 'open'
import colors from 'picocolors'
import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import { aiEffortFlag } from '#commands/lib/aiParams.ts'
import type CommandContext from '#commands/lib/core/CommandContext.ts'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { ArgOrFlag, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { retainGoogleBrowser } from '#lib/google/browserSession.ts'
import { DocSnapshotStore } from '#lib/google/docSnapshots.ts'
import {
  AccountResolutionError,
  DRIVE_FOLDER_MIME,
  GoogleApiError,
  conversionTarget,
  deleteFile,
  importFileAsDoc,
  resolveFileRef,
  workspaceKind,
} from '#lib/google/mod.ts'
import type { DriveFile, ParsedGoogleUrl } from '#lib/google/mod.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import { getProfile, type ModelProfile, resolveProfile } from '#shared/ai/models.ts'
import { readDir, readTextFile } from '#shared/fs/mod.ts'
import { apiErrorMessage } from '#shared/models/Chat/ChatEngine/turnErrorMessage.ts'
import { actionKindRel } from '#shared/nbfs/mod.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { thrownOutcome, TimingSpan } from '#shared/timing/mod.ts'
import { timingSummary } from '#shared/timing/summary.ts'
import { effectiveEffort, effortLabel, type Effort, validateEffort } from '#universal/ai/effort.ts'
import { accountSwitchNote, resolveGoogleClientForNew } from '../lib/resolveClient.ts'
import { missionAccount, missionApprovalKey, missionNeedsApproval, resolveMissionTarget } from './lib/approval.ts'
import { withReadTarget, writeMissionRecords } from './lib/artifact.ts'
import { preserveDocumentCopies } from './lib/documentCopies.ts'
import { IMPORT_EXTENSIONS, MAX_IMPORT_BYTES, resolveImportSource } from './lib/importFile.ts'
import { createMissionWorkspace, missionWorkspaces } from './lib/missionWorkspace.ts'
import { formatTiming, type MissionTiming } from './lib/timing.ts'
import { createAgentTools, createMissionState } from './lib/tools.ts'
import type { MissionFile } from './lib/tools.ts'

const MAX_STEPS = 48

/** Missions use the Ultrafast preset at medium effort unless their flags override it. */
const MISSION_PROFILE = 'default-gpt-6.1-sol-ultrafast'
/**
 * The watchdog counts EVERY stream frame: includeRawChunks surfaces the
 * provider's raw SSE events, so Anthropic's keep-alive pings re-arm it even
 * while the model thinks silently for minutes (deep thinking streams no
 * visible parts, but pings keep flowing). A stretch this long without even a
 * ping means the transport died beyond what the provider's own idle guard
 * (90s × 3 tries) could recover. Abort and report what completed instead of
 * spinning forever.
 */
const STREAM_STALL_MS = 360_000
/** A visibly quiet stream gets a progress line at each multiple of this. */
const HEARTBEAT_MS = 120_000
const MAX_DATA_CHARS = 262_144
const MAX_MISSION_IMAGES = 24
const IMAGE_EXT_RE = /\.(png|jpe?g|gif)$/i

const params = {
  effort: aiEffortFlag(),
  mission: ArgOrFlag.string('What to create or change, with ALL content the document needs', {
    short: 'm',
    required: true,
  }),
  file: Flag.string('Target an existing document or a read-only Drive folder by URL or id', { short: 'f' }),
  import: Flag.string(
    'Local document (.pdf, .docx, .md, .txt) uploaded converted to a Google Doc — the new Doc becomes the mission target',
  ),
  data: Flag.string('Path to a local CSV/text file appended to the mission as data', { short: 'd' }),
  images: Flag.string('Directory of images offered to the mission (backgrounds, logos)', { short: 'i' }),
  account: Flag.string(
    'Google account (email or unique part of it); left out, the account that can open --file, or the work account for something new',
    { short: 'a' },
  ),
  reasoning: Flag.string(
    'Model profile that runs the mission (e.g. default-gpt-6.1-sol-ultrafast, default-sonnet-5.5)',
    {
      long: 'ai-reasoning',
      short: 'r',
      default: () => MISSION_PROFILE,
    },
  ),
  noOpen: Flag.bool('Do not open touched files in the browser', { default: false }),
  readOnly: Flag.bool(
    'The mission only reads and reports: it gets no tool that changes a file, so it runs without asking, even on an existing file',
    { default: false },
  ),
}

type Params = InferParams<typeof params>
type Result = {
  report: string
  files: MissionFile[]
  steps: number
  artifact?: string
  diagnostics?: string
  timing: MissionTiming
  /** The mission's resolved selection, retained even if the preset is later edited. */
  agentModel: {
    provider: ModelProfile['provider']
    model: string
    profile: string
    effort: Effort | null
    serviceTier?: string
  }
  /** The account the mission ran as */
  account: string
  /** Set when another account was tried first and could not open the target file */
  accountNote?: string
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'google:agent': { params: Params; result: Result }
  }
}

@AIChatTool({ needsApproval: true })
export default class GoogleAgentTask extends Command {
  static override description: CommandDescription = {
    name: 'google:agent',
    description:
      'Create or modify Google Docs, Slides and Sheets from a natural-language mission. Include all needed content in the mission itself. A mission that only reads and reports — every tab of a Sheet or a visual review — sets `readOnly` and runs without asking. For a file’s comment discussion, chat can use google_read with comments=true directly. An existing file is worked on as the connected account that can open it; something new is made in the work account unless `account` names another. `account` in the result says which.',
    descriptionLong: [
      'Runs a focused sub-agent that executes one Google Workspace mission end',
      'to end: find/read files, import local documents (PDF, docx) as Docs,',
      'create docs from markdown (visually reviewed as rendered PDF pages),',
      'build styled decks from a short description of every slide, each',
      'checked from its rendered thumbnail, place local images into docs and decks,',
      'read/leave/reply-to comments, suggest tracked edits in Docs, and build',
      'spreadsheets with live formulas, styling and native charts embeddable',
      'into decks as linked charts. Progress streams as it works; touched',
      `files are recorded in the notebook under ${actionKindRel('googleDoc')}/.`,
    ],
    usage: [
      'sky google:agent "Create a doc titled Atlas Q3 Plan with: ..."',
      'sky google:agent "Build a 6-slide deck pitching Atlas: ..."',
      'sky google:agent "Make a budget sheet with a column chart" -d spend.csv',
      'sky google:agent "Photo-background deck pitching Atlas, dark and moody" -i ~/decks/backgrounds',
      'sky google:agent "Tighten the Outlook section" -f <doc-url>',
      'sky google:agent "Review this contract; leave anchored comments on risky clauses" --import ~/deals/atlas-msa.pdf',
      'sky google:agent "Suggest edits fixing passive voice" -f <doc-url>',
      'sky google:agent "List every tab with its full contents" -f <sheet-url> --read-only',
      'sky google:agent "..." -a work',
    ],
    params,
  }

  static async formatApproval(
    input: Record<string, unknown>,
    output: OutputHandler,
    context?: CommandContext,
  ): Promise<void> {
    // The card names the account the mission will run as; one that cannot be told here stops the run too.
    const account = context ? await missionAccount(input, context.secrets).catch(() => undefined) : undefined
    output.log(`  Mission: ${String(input.mission ?? '')}`)
    if (input.file) output.log(`  Target:  ${String(input.file)}`)
    if (input.import) output.log(`  Import:  ${String(input.import)}`)
    const unresolved = input.file ? 'the account that can open the file' : 'your work account'
    output.log(`  Account: ${account ?? (input.account ? String(input.account) : unresolved)}`)
  }

  /**
   * A create-only mission (including an import) or a read-only mission runs
   * without a go; one that can change an existing file asks. A mission whose
   * account cannot be resolved — no connected account opens the file, or the
   * choice for a new one is open — needs no go either: the run stops at that
   * before anything is touched.
   */
  static async needsApprovalFor(input: Record<string, unknown>, context?: CommandContext): Promise<boolean> {
    if (!missionNeedsApproval(input)) return false
    if (!context) return true
    try {
      await missionAccount(input, context.secrets)
      return true
    } catch (err) {
      return !(err instanceof AccountResolutionError)
    }
  }

  /** A go for a targeted mission covers its file id, in every chat from then on. */
  static approvalSessionKey(input: Record<string, unknown>): string | undefined {
    return missionApprovalKey(input)
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output, secrets } = context

    // Keep medium local to the mission default; other profiles inherit their own effort.
    const effort = args.effort ?? (args.reasoning === MISSION_PROFILE ? 'medium' : 'default')
    // An unknown profile or unsupported effort fails before any Google work.
    let missionProfile: ModelProfile
    try {
      missionProfile = getProfile(args.reasoning)
      validateEffort(missionProfile, effort)
    } catch (err) {
      return CommandResult.fail((err as Error).message)
    }
    const serviceTier = (missionProfile.options as { serviceTier?: unknown } | undefined)?.serviceTier
    const agentModel: Result['agentModel'] = {
      provider: missionProfile.provider,
      model: missionProfile.model,
      profile: args.reasoning,
      effort: effort === 'default' ? effectiveEffort(missionProfile) : effort,
      ...(typeof serviceTier === 'string' ? { serviceTier } : {}),
    }
    const { mission, file, account, import: importPath } = args

    if (!mission?.trim()) {
      return CommandResult.fail('Provide a mission, e.g. sky google:agent "Create a doc titled X with ..."')
    }

    if (file && importPath) {
      return CommandResult.fail('Pass either --file (existing Google file) or --import (local document), not both.')
    }

    let target: ParsedGoogleUrl | null = null
    let targetFile: DriveFile | undefined
    if (file) {
      target = resolveFileRef(file)
      if (!target) return CommandResult.fail(`--file is not a Google file URL or id: ${file}`)
    }

    let client
    let accountNote: string | undefined
    try {
      if (target) {
        // Preflight the target before spinning up the agent. Drive answers 404
        // both for "gone" and "wrong account", so the mission runs as whichever
        // connected account can open the file.
        const found = await resolveMissionTarget({ secrets, requested: account, target, readOnly: args.readOnly })
        client = found.client
        targetFile = found.value
        accountNote = accountSwitchNote(found)
      } else {
        // Something new is made in the work account unless one is named.
        client = await resolveGoogleClientForNew({
          secrets,
          requested: account,
          interactive: context.compositionDepth === 0,
        })
      }
    } catch (err) {
      if (err instanceof AccountResolutionError) return CommandResult.fail(err.message)
      throw err
    }

    // Google live-renders remote edits, so an open tab is the mission's
    // preview pane. One tab per file, capped — never a tab storm.
    const openedUrls = new Set<string>()
    const openInBrowser = (url: string | undefined) => {
      if (!url || args.noOpen || openedUrls.has(url) || openedUrls.size >= 3) return
      openedUrls.add(url)
      open(url).catch(() => undefined)
    }

    let importedFrom: string | undefined
    if (importPath) {
      const source = resolveImportSource(importPath)
      if (!source) {
        return CommandResult.fail(`--import handles ${IMPORT_EXTENSIONS} files, got: ${importPath}`)
      }
      let data: Uint8Array
      try {
        data = new Uint8Array(await readFile(source.filePath))
      } catch {
        return CommandResult.fail(`Could not read --import file: ${importPath}`)
      }
      if (data.length > MAX_IMPORT_BYTES) {
        const mb = (n: number) => Math.round(n / (1024 * 1024))
        return CommandResult.fail(
          `--import file is too large for Doc conversion (${mb(data.length)}MB > ${mb(MAX_IMPORT_BYTES)}MB)`,
        )
      }
      importedFrom = path.basename(source.filePath)
      try {
        targetFile = await importFileAsDoc(client, { title: source.title, data, contentType: source.contentType })
      } catch (err) {
        if (err instanceof GoogleApiError) {
          return CommandResult.fail(`Drive could not convert ${importedFrom} to a Google Doc: ${err.message}`)
        }
        throw err
      }
      target = { fileId: targetFile.id }
      output.log(colors.dim(`◦ Imported ${importedFrom} as Google Doc "${targetFile.name}"`))
    }

    let missionData: string | undefined
    if (args.data) {
      try {
        missionData = await readTextFile(args.data)
      } catch {
        return CommandResult.fail(`Could not read --data file: ${args.data}`)
      }
      if (missionData.length > MAX_DATA_CHARS) {
        return CommandResult.fail(`--data file is too large (${missionData.length} chars > ${MAX_DATA_CHARS})`)
      }
    }

    let imagePaths: string[] = []
    if (args.images) {
      const dir = args.images.startsWith('~/') ? path.join(os.homedir(), args.images.slice(2)) : args.images
      try {
        for await (const entry of readDir(dir)) {
          if (entry.isFile && IMAGE_EXT_RE.test(entry.name)) imagePaths.push(path.join(dir, entry.name))
        }
      } catch {
        return CommandResult.fail(`Could not read --images directory: ${args.images}`)
      }
      if (imagePaths.length === 0) {
        return CommandResult.fail(`No PNG/JPEG/GIF files in --images directory: ${args.images}`)
      }
      imagePaths.sort()
      imagePaths = imagePaths.slice(0, MAX_MISSION_IMAGES)
    }

    if (!import.meta.dirname) return CommandResult.error('Cannot locate the agent prompt directory')
    const promptDir = path.join(import.meta.dirname, 'prompts')
    const systemPrompt = await readPromptFile(path.join(promptDir, 'agent.prompt.md'))
    const critiquePrompt = await readPromptFile(path.join(promptDir, 'slide-critique.prompt.md'))
    const deckCritiquePrompt = await readPromptFile(path.join(promptDir, 'deck-critique.prompt.md'))
    const docCritiquePrompt = await readPromptFile(path.join(promptDir, 'doc-critique.prompt.md'))

    const state = createMissionState()
    state.onFileTracked = (missionFile) => openInBrowser(missionFile.url)
    if (targetFile && targetFile.mimeType !== DRIVE_FOLDER_MIME) openInBrowser(targetFile.webViewLink)
    // The imported Doc is a mission artifact even when the agent only reads it.
    if (importedFrom && target && targetFile) {
      state.files.push({
        id: target.fileId,
        title: targetFile.name,
        url: targetFile.webViewLink,
        kind: 'doc',
        action: 'created',
      })
    }
    const log = (line: string) => output.log(colors.dim(`◦ ${line}`))
    const missionMessage = [
      `Mission: ${mission.trim()}`,
      target && targetFile
        ? `Target file id: ${target.fileId} — "${targetFile.name}" (${workspaceKind(targetFile.mimeType) ?? targetFile.mimeType})${target.tabId ? ` — the link names tab ${target.tabId}: the mission concerns that tab (pass this tabId to doc tools)` : ''}${importedFrom ? ` — just created by converting the local file ${importedFrom}; the mission concerns this Doc` : ''}`
        : undefined,
      missionData ? `Supplied data (preserve these values exactly):\n\n${missionData.trim()}` : undefined,
      imagePaths.length > 0
        ? `Images available on disk (stage with upload_image using these exact paths):\n${imagePaths.join('\n')}`
        : undefined,
      `Google account in use: ${client.email}`,
    ]
      .filter(Boolean)
      .join('\n\n')

    if (accountNote) log(accountNote)
    log(`Mission started (${client.email} · ${args.reasoning})`)
    log(
      `Model: ${agentModel.model} · Profile: ${agentModel.profile} · Effort: ${agentModel.effort ? effortLabel(agentModel.effort) : 'Model default'}`,
    )

    const abort = new AbortController()
    const missionSpan = new TimingSpan({ kind: 'generation', name: 'google:mission' })
    const releaseBrowser = retainGoogleBrowser()
    try {
      // Resolve once so visual reviews use the same model, effort and tier as the mission.
      // Four retries let an expensive mission ride out transient provider failures.
      const missionModel = resolveProfile(missionProfile, { maxRetries: 4, effort })
      const snapshots = new DocSnapshotStore(path.join(context.config.DIR_STATE, 'google', 'docs'))
      const tools = createAgentTools({
        client,
        target: target ?? undefined,
        snapshots,
        log,
        state,
        missionModel,
        critiquePrompt,
        deckCritiquePrompt,
        docCritiquePrompt,
      })
      const workspacePrompts = { doc: 'docs.prompt.md', slides: 'slides.prompt.md', sheet: 'sheets.prompt.md' }
      const workspace = await createMissionWorkspace({
        tools,
        initial: missionWorkspaces(
          mission,
          targetFile ? (workspaceKind(targetFile.mimeType) ?? conversionTarget(targetFile.mimeType)) : undefined,
        ),
        commonPrompt: systemPrompt,
        loadPrompt: (kind) => readPromptFile(path.join(promptDir, workspacePrompts[kind])),
        log,
        readOnly: args.readOnly,
      })
      log(
        `Workspace tools: ${workspace.formats.join(', ') || 'shared Drive'} · ${workspace.activeTools().length} enabled`,
      )
      // Streamed for the same reason as ai:chat: long generations hold the
      // socket past Anthropic's non-streaming ceiling on flaky networks.
      const stream = missionSpan.run(() =>
        streamText({
          ...missionModel,
          instructions: workspace.instructions(),
          messages: [{ role: 'user', content: missionMessage }],
          tools: workspace.tools,
          activeTools: workspace.activeTools(),
          stopWhen: isStepCount(MAX_STEPS),
          // A mission replays its whole history on every step; moving the cache
          // breakpoint to the step's last message makes that replay a cache read.
          prepareStep: workspace.prepareStep,
          abortSignal: abort.signal,
          // Raw SSE frames (pings included) feed the stall watchdog, so a long
          // silent think is not mistaken for a dead stream.
          includeRawChunks: true,
        }),
      )
      let stalled = false
      let watchdog: ReturnType<typeof setTimeout> | undefined
      const arm = () => {
        clearTimeout(watchdog)
        watchdog = setTimeout(() => {
          stalled = true
          abort.abort()
        }, STREAM_STALL_MS)
      }
      let report = ''
      let steps = 0
      let finishedSteps = 0
      // The SDK delivers a failed request as an `error` part and then throws a
      // generic "no output" from the text promise; the part is the real reason.
      let modelError: string | undefined
      let lastEvent = 'none'
      let rawSinceVisible = 0
      let lastVisibleAt = Date.now()
      let heartbeatsLogged = 0
      // Deep thinking streams nothing visible for minutes — show life so a
      // long think does not read as a hang.
      const heartbeat = setInterval(() => {
        const quietMs = Date.now() - lastVisibleAt
        const bucket = Math.floor(quietMs / HEARTBEAT_MS)
        if (bucket <= 0) {
          heartbeatsLogged = 0
        } else if (bucket > heartbeatsLogged) {
          heartbeatsLogged = bucket
          log(`Still working — model thinking (${Math.round(quietMs / 60_000)}m quiet)`)
        }
      }, 30_000)
      try {
        arm()
        for await (const part of stream.fullStream) {
          arm()
          // Raw frames (SSE pings and friends) prove the transport is alive;
          // they re-arm the watchdog but are not mission progress.
          if (part.type === 'raw') {
            rawSinceVisible++
            continue
          }
          rawSinceVisible = 0
          lastVisibleAt = Date.now()
          lastEvent = part.type
          if (part.type === 'finish-step') finishedSteps++
          if (part.type === 'error') {
            modelError = apiErrorMessage(part.error)
            log(`Model error: ${modelError}`)
            await logAIError({ source: 'google:agent', stage: 'model-error', message: modelError })
          }
        }
        report = (await stream.text).trim()
        steps = (await stream.steps).length
      } catch (err) {
        if (!stalled) throw modelError ? new Error(`The model request failed: ${modelError}`) : err
        log(`No stream activity for ${STREAM_STALL_MS / 60_000} minutes — mission aborted as stalled`)
        await logAIError({
          source: 'google:agent',
          stage: 'stream-stall',
          message: `no stream activity for ${STREAM_STALL_MS / 60_000} minutes — mission aborted after ${finishedSteps} completed step(s); last visible event: ${lastEvent}; raw frames after it: ${rawSinceVisible}`,
        })
      } finally {
        clearTimeout(watchdog)
        clearInterval(heartbeat)
      }
      // A mission that hits the step cap (or stalls) ends with no final
      // text — the user must still get every file and URL it touched.
      if (!report) {
        const touched = state.files.map(
          (f) => `${f.action === 'created' ? 'Created' : 'Updated'}: ${f.title}${f.url ? ` — ${f.url}` : ''}`,
        )
        report = [
          stalled
            ? `The mission stalled (no stream activity for ${STREAM_STALL_MS / 60_000} minutes) and was aborted. Files touched before the stall:`
            : `The mission ended after ${steps} steps without a final report${steps >= MAX_STEPS ? ' (step limit reached)' : ''}. Files touched:`,
          ...(touched.length > 0 ? touched : ['(none)']),
        ].join('\n')
      }

      const preservation = missionSpan.run(() => new TimingSpan({ kind: 'tool', name: 'preserve_doc_content' }))
      const { documents, issues: contentIssues } = await preservation.run(() =>
        preserveDocumentCopies(client, state.files, state.documentCopies, snapshots),
      )
      preservation.finish(contentIssues.length > 0 ? 'fail' : 'success')

      // The mission's last word on itself: what ran, how long, where the time went.
      missionSpan.finish(stalled ? 'aborted' : modelError ? 'error' : 'success')
      const timing: MissionTiming = { ...timingSummary(missionSpan), profile: args.reasoning, steps }
      log(formatTiming(timing))

      const now = context.notebookNow
      const { artifact, diagnostics, issues } = await writeMissionRecords(
        { date: now.date, time: now.time },
        {
          account: client.email,
          mission: mission.trim(),
          files: state.files,
          report,
          documents,
          contentIssues,
          timing,
          agentModel,
          runId: missionSpan.record.spanId,
        },
        { timeDir: context.config.DIR_TIME, stateDir: context.config.DIR_STATE },
      )
      if (artifact) log(`Recorded in notebook: ${artifact}`)
      for (const issue of [...contentIssues, ...issues]) log(issue)

      output.log('')
      output.log(report.trim())
      // Read-only missions report the target too: a caller (ai:chat) records
      // the files a mission concerned, not just the ones it edited.
      const readTarget =
        target && targetFile
          ? {
              id: target.fileId,
              title: targetFile.name,
              url: targetFile.webViewLink,
              kind: workspaceKind(targetFile.mimeType),
              action: 'read' as const,
            }
          : undefined
      return CommandResult.success({
        report,
        files: withReadTarget(state.files, readTarget),
        steps,
        artifact,
        diagnostics,
        timing,
        agentModel,
        account: client.email,
        ...(accountNote ? { accountNote } : {}),
      })
    } catch (err) {
      missionSpan.finish(thrownOutcome(err))
      return CommandResult.error(err instanceof Error ? err.message : String(err))
    } finally {
      await releaseBrowser()
      // Staged image uploads are only a fetch vehicle — Google copies the
      // bytes at insert time, so the Drive copies must not outlive the mission.
      for (const upload of state.tempUploads) {
        try {
          await deleteFile(client, upload.id)
          log(`Deleted staged image "${upload.name}"`)
        } catch {
          log(`Could not delete staged image "${upload.name}" — remove it from Drive manually`)
        }
      }
    }
  }
}
