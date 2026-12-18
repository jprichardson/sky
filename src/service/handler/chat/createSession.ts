/**
 * The service's wiring of a chat session: the same producers, prompt,
 * tools, and filing policy as ai:chat, built from an in-process
 * CommandService. A tool call that needs the person's go is put to the
 * page as a card, through the routes, and the turn waits for the answer —
 * the same protocol the terminal runs with a prompt. What a tool prints
 * as it works goes to the page too, line by line, where the terminal
 * would print it.
 */

import * as path from 'node:path'
import { generateText, tool } from 'ai'
import { z } from 'zod'
import { gatherContext } from '#commands/all/ai/_lib/gatherContext.ts'
import { harvestFileRefs, SessionBlessings } from '#commands/all/ai/chat/lib/approvals.ts'
import { ApprovalBlocked } from '#commands/lib/AIChatTool.ts'
import { calendarDraftRefusal } from '#commands/lib/chat/calendarScheduling.ts'
import { FileGrants } from '#commands/lib/chat/fileGrants.ts'
import { createGmailTrashBatchTool } from '#commands/lib/chat/gmailTrashBatch.ts'
import { ImageReader } from '#commands/lib/chat/imageReader.ts'
import { LIVE_CHAT_INSTRUCTIONS } from '#commands/lib/chat/liveChats.ts'
import { createChatFileTools } from '#commands/lib/chat/localFileTools.ts'
import { createMemoryTools } from '#commands/lib/chat/memoryTools.ts'
import {
  createNotebookTools,
  createToolApprovalConfig,
  getApprovalFormatter,
  getApprovalSessionKey,
  withoutBlankStrings,
} from '#commands/lib/chat/notebookTools.ts'
import { createPeopleByOrgTool } from '#commands/lib/chat/peopleByOrg.ts'
import { contextProducers } from '#commands/lib/chat/producers.ts'
import { createReadChatTool } from '#commands/lib/chat/readChat.ts'
import { CHAT_READING } from '#commands/lib/chat/readingDefaults.ts'
import { createSendMessageTool, sendProblem } from '#commands/lib/chat/sendMessage.ts'
import { renderChatSystemPrompt } from '#commands/lib/chat/systemPrompt.ts'
import { createWebTools } from '#commands/lib/chat/webTools.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import { commandNameToToolName } from '#commands/lib/jsonSchema.ts'
import { EventOutput, type OutputEvent } from '#commands/lib/output/EventOutput.ts'
import { CalendarSchedulerClient } from '#lib/calendarScheduler/client.ts'
import { createDecisionChat } from '#lib/decisionWizard/chat.ts'
import { legalReviewBrief, legalReviewContext } from '#lib/legalReview/chat.ts'
import { createLegalReviewer } from '#lib/legalReview/runtime.ts'
import { observeMade } from '#lib/made/observe.ts'
import { madeFolder } from '#lib/made/place.ts'
import { madeDir, MadeStore } from '#lib/made/store.ts'
import { SendPermissions } from '#lib/messaging/permissions.ts'
import { summarizeTranscript } from '#lib/notebook/enrich/summarize.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { WRITING_DRAFT_CHAT_INSTRUCTIONS, writingDraftList, writingDraftTools } from '#lib/writingVoice/draftChat.ts'
import { createWritingDrafts } from '#lib/writingVoice/runtime.ts'
import { createWritingVoiceTools } from '#lib/writingVoice/tools.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import {
  aiModel,
  getAllProfiles,
  getProfile,
  getRoles,
  newChatEffort,
  PROFILES,
  resolveProfile,
  roleProfile,
  toolModel,
} from '#shared/ai/models.ts'
import { ratioFor } from '#shared/ai/tokenRatio.ts'
import type * as ConfigModule from '#shared/config.ts'
import { readSkyConfigFile } from '#shared/config/loader.ts'
import { exists } from '#shared/fs/mod.ts'
import { logger } from '#shared/log.ts'
import { contextPreflight, type Preflight, type PreflightState } from '#shared/models/Chat/ChatContext/preflight.ts'
import ChatSession from '#shared/models/Chat/ChatSession/mod.ts'
import {
  chatAutosaveFilename,
  isThreadSnapshot,
  listChatAutosaves,
  readChatPrompt,
} from '#shared/models/Chat/ChatStore/autosave.ts'
import { chatLogDirOf } from '#shared/models/Chat/ChatStore/logFile.ts'
import type { ResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import { buildChatTranscript, CHAT_ENRICH } from '#shared/models/Chat/enrich.ts'
import { fetchNow, isAIChatPath, parseTimePath } from '#shared/nbfs/mod.ts'
import truncate from '#shared/strings/truncate.ts'
import type { ChatPlan } from '#universal/ai/chatPlan.ts'
import { effectiveEffort, effortLevels, isEffortOverride, optionsWithoutEffort } from '#universal/ai/effort.ts'
import { readingCap } from '#universal/ai/readingBudget.ts'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { profileLabel, PROVIDER_LABEL, ROLE_LABEL } from '../settings/mod.ts'
import { approvalCard } from './approvalCard.ts'
import { calendarApprovalPrompt, restoreAnsweredApprovals } from './calendarApproval.ts'
import { unsavedDraftsOf } from './drafts.ts'
import { chatFileContext } from './files.ts'
import { prepareChatImageResult } from './images.ts'
import { interruptedOf } from './interrupted.ts'
import type {
  AskApproval,
  ChatRoutesOptions,
  ChatSessionFactory,
  ChatSettingsHost,
  ModelChoice,
  ThreadPrefs,
  ThreadRestore,
  ToolOutputEvent,
} from './mod.ts'
import { storedModelConfig } from './modelSettings.ts'
import { PLAN_INSTRUCTIONS } from './plan.ts'
import { readSession } from './readSession.ts'
import { chatSourceLinks, sourceChatHref } from './sourceLinks.ts'
import { taskAdmission } from './taskAdmission.ts'
import { createTaskTools } from './taskTools.ts'
import { restoreToolRuns } from './toolRuns.ts'

/**
 * The reading budget a model gets: all its window leaves once the prompt, the tools and the
 * reply have their room. Nobody chooses it. A profile that declares no window reads the
 * fixed default, since there is nothing to measure against.
 */
export function webReadingBudget(contextWindow: number | undefined): number {
  return readingCap(contextWindow) ?? CHAT_READING.contextTokens
}

/**
 * The two parts of what a web chat is told besides the conversation. The standing instructions are
 * the same text for the whole chat, so every provider can keep them cached. Whatever changes while
 * the chat runs, such as the live plan, a linked legal review, the drafts list or the decision a chat
 * is about, is reference data: it rides with the person's message when it has changed.
 */
export function webChatPromptParts(parts: {
  liveChats: boolean
  plan: ChatPlan | null | undefined
  legalReview: string
  drafts: string
  decision: { instructions: string; reference: string } | null
}): { instructions: string; referenceData?: string } {
  const instructions = [
    PLAN_INSTRUCTIONS,
    parts.liveChats ? LIVE_CHAT_INSTRUCTIONS : '',
    WRITING_DRAFT_CHAT_INSTRUCTIONS,
    parts.decision?.instructions ?? '',
  ]
  const referenceData = [
    parts.plan
      ? `Current live plan (reference data; read_plan has the latest revision and tool evidence):\n${JSON.stringify(parts.plan)}`
      : '',
    parts.legalReview,
    parts.drafts,
    parts.decision?.reference ?? '',
  ]
  const joined = referenceData.filter(Boolean).join('\n\n')
  return { instructions: instructions.filter(Boolean).join('\n\n'), ...(joined ? { referenceData: joined } : {}) }
}

/** What a web thread reads: the defaults every host shares, and as much as its model holds. */
export function webReading(contextWindow: number | undefined): {
  days: number
  contextTokens: number
  summaryBaseline: boolean
} {
  return {
    days: CHAT_READING.days,
    contextTokens: webReadingBudget(contextWindow),
    summaryBaseline: CHAT_READING.summaryBaseline,
  }
}

/**
 * The experimental preflight, when the switch is on: Jev judges whether a
 * message needs the notebook before the turn reads it. The switch is read
 * fresh per message, so flipping it on the Experimental page applies to
 * the next one; the client is built once per thread, keyed from the
 * keychain on its first request.
 */
function contextPreflightFor(secrets: SecretsProvider, currentPlan: () => ChatPlan | null | undefined): Preflight {
  let judge: Preflight | undefined
  return (message, recent, state) => {
    if (readSkyConfigFile()?.parsed.experimental?.contextPreflight !== true) return Promise.resolve(null)
    judge ??= contextPreflight(decisionModel('default', { secrets }))
    return judge(message, recent, { ...state, task: preflightTaskContext(currentPlan()) })
  }
}

/** The routing check needs known resources and pending work, not the plan's full evidence history. */
export function preflightTaskContext(plan: ChatPlan | null | undefined): PreflightState['task'] {
  if (!plan) return undefined
  const unfinished = plan.steps
    .flatMap((step) => (step.items.length ? step.items : [step]))
    .filter((step) => step.status !== 'done' && step.status !== 'skipped')
  return {
    title: truncate(plan.title, 200),
    outcome: truncate(plan.outcome, 600),
    status: plan.status,
    note: truncate(plan.note, 600),
    nextSteps: unfinished.slice(0, 8).map((step) => truncate(step.title, 200)),
    resources: plan.artifacts.slice(-8).map((artifact) => ({
      label: truncate(artifact.label, 160),
      location: truncate(artifact.location, 400),
    })),
  }
}
const logRecovery = logger('chat.recovery')

/** The terminal's bullet on a progress line; the page draws its own marks. */
const BULLET = /^[◦•]\s+/

/** The newest lines a run's summary is drawn from — the end of a long run is what it did. */
const SUMMARY_LINES = 120
/** A summary is a label, not a paragraph. */
const SUMMARY_CHARS = 120
/** A label that takes longer than this is not worth waiting for. */
const SUMMARY_TIMEOUT_MS = 20_000

/** One line on what an ended run did, or null when there is nothing to say. */
export type RunSummarizer = (
  tool: string,
  lines: string[],
  status: 'success' | 'fail' | 'error',
) => Promise<string | null>

/**
 * A small model's one line on a finished run — the label its output folds
 * under on the page. A failure logs and yields nothing; the page shows the
 * run's last line instead.
 */
export async function summarizeToolRun(
  tool: string,
  lines: string[],
  status: 'success' | 'fail' | 'error',
): Promise<string | null> {
  try {
    const result = await generateText({
      ...aiModel('fast', { maxOutputTokens: 64 }),
      abortSignal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
      prompt: `A tool called "${tool.replaceAll('_', ' ')}" just ran inside a chat and ${status === 'success' ? 'finished' : 'failed'}. These are the lines it printed while working, oldest first:

"""
${lines.join('\n')}
"""

Write the one line a person wants in place of all of that, at a glance: what the tool did or found, with the numbers that matter, and how it ended only if it did not end cleanly. At most twelve plain words. No quotes, no trailing period, no preamble, no words like "output" or "summary".`,
    })
    const text = (result.text.trim().split('\n')[0] ?? '').replace(/^["'“”]+|["'“”.]+$/g, '').trim()
    return text ? truncate(text, SUMMARY_CHARS) : null
  } catch (err) {
    await logAIError({
      source: 'chat',
      stage: 'tool-summary',
      message: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/**
 * Command output as tool events. A chat tool is a command run one level
 * under the session's context; whatever it composes runs deeper and
 * speaks for the tool that ran it. Boundaries come from the command
 * service; lines carry the terminal's words minus their colors and
 * bullets. Streamed pieces gather until a line ends, or the run does.
 * When a run ends with more than one line, the summarizer is asked for
 * its one line, reported once it answers; a single line is its own label.
 */
export function toolOutputSink(
  report: (event: ToolOutputEvent) => void,
  summarize?: RunSummarizer,
): (event: OutputEvent) => void {
  let current: string | null = null
  let partial = ''
  let said: string[] = []
  const line = (tool: string, text: string, level: 'log' | 'error' = 'log') => {
    const clean = text.replace(BULLET, '').trimEnd()
    if (!clean.trim()) return
    report({ type: 'tool-line', tool, text: clean, level })
    said.push(clean)
    if (said.length > SUMMARY_LINES) said.shift()
  }
  const flush = (tool: string) => {
    if (partial) line(tool, partial)
    partial = ''
  }
  return (event) => {
    if (event.type === 'command-start') {
      if (event.depth === 1) {
        current = commandNameToToolName(event.command)
        partial = ''
        said = []
        report({ type: 'tool-started', tool: current })
      }
      return
    }
    if (event.type === 'command-end') {
      if (event.depth === 1) {
        const tool = commandNameToToolName(event.command)
        flush(tool)
        report({ type: 'tool-finished', tool, status: event.status })
        current = null
        if (summarize && said.length > 1) {
          void summarize(tool, said, event.status).then((text) => {
            if (text) report({ type: 'tool-summary', tool, text })
          })
        }
        said = []
      }
      return
    }
    // Output before any tool runs is the session's own, not a tool's.
    const tool = event.depth === 1 && event.command ? commandNameToToolName(event.command) : current
    if (!tool) return
    switch (event.type) {
      case 'line':
        line(tool, partial + event.text, event.level)
        partial = ''
        break
      case 'text': {
        partial += event.text
        const pieces = partial.split('\n')
        partial = pieces.pop() ?? ''
        for (const piece of pieces) line(tool, piece)
        break
      }
      case 'stage':
        line(tool, event.detail ? `${event.label} · ${event.detail}` : event.label)
        break
      case 'tick':
        // In-place counts are the terminal's; the page hears the closing one.
        if (event.total === null || event.done >= event.total) {
          line(
            tool,
            `${event.total === null ? event.done : `${event.done} of ${event.total}`}${event.unit ? ` ${event.unit}` : ''}`,
          )
        }
        break
      default:
        break
    }
  }
}

/** Every configuration, yours first, each with the roles it holds — what the picker lists. */
export function modelChoices(): ModelChoice[] {
  const rolesBy = new Map<string, string[]>()
  for (const [role, name] of Object.entries(getRoles())) {
    rolesBy.set(name, [...(rolesBy.get(name) ?? []), ROLE_LABEL[role] ?? role])
  }
  const all = getAllProfiles()
  const choices = Object.entries(all).map(([name, profile]) => ({
    name,
    label: profileLabel(profile),
    provider: PROVIDER_LABEL[profile.provider] ?? profile.provider,
    roles: rolesBy.get(name) ?? [],
    contextWindow: profile.contextWindow,
    effort: { default: effectiveEffort(profile), levels: effortLevels(profile) },
    builtin: name in PROFILES,
    // Presets that differ only in effort share one picker row; a label of its own gets its own row.
    group: JSON.stringify([
      profile.provider,
      profile.model,
      profile.baseUrl,
      profile.contextWindow,
      profile.label,
      Object.entries(optionsWithoutEffort(profile)).sort(([a], [b]) => a.localeCompare(b)),
    ]),
  }))
  const builtin = (choice: ModelChoice) => Number(choice.name in PROFILES)
  return choices.toSorted((a, b) => builtin(a) - builtin(b))
}

/** The web chat's catalog and defaults: ai:chat's Chat role and context ceiling. */
export function createChatSettingsHost(): ChatSettingsHost {
  return {
    get defaultModel() {
      return roleProfile('chat')
    },
    get defaultEffort() {
      return newChatEffort()
    },
    readingBudget: webReadingBudget,
    choices: modelChoices,
    // A logged model id back to a profile name: the thread's own when it is that model, else the first that is.
    profileFor: (model, current) => {
      const all = getAllProfiles()
      if (all[current]?.model === model) return current
      return Object.entries(all).find(([, profile]) => profile.model === model)?.[0]
    },
    tokenRatio: (name, config) => ratioFor((config ?? getAllProfiles()[name])?.model ?? name),
    resolve: (name, effort = 'default', config) => {
      const profile = config ?? getProfile(name)
      return {
        config: structuredClone(profile),
        model: resolveProfile(profile, { effort }),
        profile: {
          model: profile.model,
          preset: name,
          effort: effort === 'default' ? (effectiveEffort(profile) ?? undefined) : effort,
        },
        contextWindow: profile.contextWindow,
        tokenRatio: ratioFor(profile.model),
      }
    },
  }
}

export function createChatHost(config: typeof ConfigModule, env: Record<string, string>): ChatRoutesOptions {
  const writingDrafts = createWritingDrafts(config)
  const sending = {
    permissions: new SendPermissions(config.DIR_STATE),
    secrets: CommandContext.server(config, env).secrets,
  }
  const sourceLinks = chatSourceLinks(path.join(config.DIR_STATE_AI_CHATS, 'source-links'))
  // A chat opened from the decision wizard is told the decision each turn, and its saved file points to it.
  const decisions = createDecisionChat(path.join(config.DIR_USER_DATA, 'future', 'decisions'))
  /** A thread's crash copy: the service's own snapshot, named by the thread id. */
  const snapshotPath = (id: string, startTime: PlainDateTime) =>
    path.join(config.DIR_STATE_AI_CHATS, chatAutosaveFilename(startTime, id))
  /** A saved chat's machine record stays out of the notebook: it has a file here (ChatStore/logFile.ts). */
  const chatLogDir = chatLogDirOf(config.DIR_STATE_AI_CHATS)

  // Which files a thread may run without asking — the notebook-wide ledger
  // every host shares: a go on a file-scoped card and a file a tool created
  // stand for every chat; a pasted file reference blesses for the process.
  const grants = new FileGrants(config.FILE_AI_FILE_GRANTS)
  const blessings = new Map<string, SessionBlessings>()
  const blessingsFor = (id: string): SessionBlessings => {
    let held = blessings.get(id)
    if (!held) blessings.set(id, (held = new SessionBlessings(grants)))
    return held
  }

  const createSession: ChatSessionFactory = async (
    id,
    onEvent,
    prefs,
    ask,
    restore,
    runs = () => [],
    plan,
    liveChats,
  ) => {
    const context = CommandContext.server(config, env)
    const { web_search, ...publicWebTools } = createWebTools()
    const webTools = { ...publicWebTools, ...(env.PERPLEXITY_API_KEY ? { web_search } : {}) }
    const blessed = blessingsFor(id)
    // A go that could not be written down still stands for this process; the log says why.
    const noteGrantFailure = (error: unknown) =>
      logAIError({ source: 'chat', stage: 'file-grant', message: `${id}: ${(error as Error).message}` })
    const tasks = new CommandService(context)
    // The tools' own command service hears its output: every line a tool
    // prints in the terminal goes to the page instead of a buffer nobody
    // reads. The producers keep the quiet one — a gather is not a tool.
    const toolTasks = new CommandService(
      context.fork({ output: new EventOutput(toolOutputSink(onEvent, summarizeToolRun)) }),
    )
    // A restored thread keeps the start it had: its day, and the snapshot it writes.
    const startTime = restore?.startTime ?? context.notebookNow.plainDateTime
    const today = startTime.plainDate
    // Drafts nobody has worked on have no record; the writer's tools see them as the page does.
    const unsavedDrafts = unsavedDraftsOf(id, writingDrafts, runs, startTime.toString())
    const profileName = prefs.profile ?? roleProfile('chat')
    const profile = prefs.modelConfig ?? getProfile(profileName)
    const clock = {
      notebookDate: context.notebookNow.date,
      notebookTime: context.notebookNow.time,
      systemDate: context.systemNow.date,
      systemTime: context.systemNow.time,
      notebookTimezone: context.notebookNow.timezone,
      systemTimezone: context.systemNow.timezone,
    }

    type ReviewTools = {
      messageTool: ReturnType<typeof createSendMessageTool>
      trashBatch: ReturnType<typeof createGmailTrashBatchTool>
    }
    let textReview: ReviewTools
    const prepareApproval = async (
      { messageTool, trashBatch }: ReviewTools,
      toolName: string,
      raw: Record<string, unknown>,
      signal?: AbortSignal,
    ) => {
      if (toolName === 'google_email_trash_batch') {
        const { lines, rows, approve } = await trashBatch.prepare(raw, signal)
        return { card: { toolName, lines, trash: rows }, approve, revise: undefined }
      }
      if (toolName === 'send_message') {
        const { lines, approve } = await messageTool.prepare(raw, signal)
        return { card: { toolName, lines }, approve, revise: undefined }
      }
      const input = withoutBlankStrings(raw)
      const sessionKey = getApprovalSessionKey(toolName)?.(input)
      const calendar =
        toolName === 'calendar_schedule' && input.send
          ? await calendarApprovalPrompt(
              input,
              new CalendarSchedulerClient(`http://localhost:${context.config.PORT_SERVER}`),
            )
          : undefined
      const refused =
        calendar &&
        calendarDraftRefusal(
          runs(),
          calendar.calendar.map((draft) => draft.id),
        )
      if (refused) throw new Error(refused)
      const lines = calendar?.lines ?? (await approvalCard(toolName, input, getApprovalFormatter(toolName), context))
      signal?.throwIfAborted()
      const card: Parameters<AskApproval>[0] = {
        toolName,
        lines,
        ...(calendar ? { calendar: calendar.calendar, revision: 0 } : {}),
      }
      return {
        card,
        revise: calendar?.revise,
        approve: async () => {
          signal?.throwIfAborted()
          if (sessionKey)
            await blessed.grant(sessionKey, { via: 'allowed', source: sourceChatHref(id) }).catch(noteGrantFailure)
        },
      }
    }

    // A chat reopened from its file runs under a new thread id; the file is how a decision's chat is known again.
    const filedAt = restore?.resume ? path.relative(config.DIR_BASE, restore.resume.filePath) : undefined
    // A thread brought back after a restart sends what it sent before, counted with the same ratio,
    // so the providers' caches still hold it. Only this thread's own snapshot has a prompt beside it.
    const kept = restore ? await readChatPrompt(snapshotPath(id, startTime)) : undefined

    const imageReader = new ImageReader({
      model: () => toolModel('read_image', session.resolvedModel),
      stateDir: config.DIR_STATE,
      canPersist: () => (session.snapshotHostState?.().saves ?? prefs.saves) !== false,
    })
    const session: ChatSession = new ChatSession({
      today,
      startTime,
      // The thread id keys OpenAI's prompt cache for the conversation's life, restarts included.
      cacheKey: id,
      ...webReading(profile.contextWindow),
      tokenRatio: kept?.tokenRatio ?? ratioFor(profile.model),
      ...(kept ? { prompt: kept } : {}),
      baseDir: config.DIR_BASE,
      timeDir: config.DIR_TIME,
      chatLogDir,
      preflight: contextPreflightFor(context.secrets, () => plan?.plan),
      resume: restore?.resume ?? null,
      // A continued chat seeds from its resume; a snapshot or a branch from the state it was given.
      restore: restore?.resume ? undefined : restore?.state,
      attachments: restore?.attachments,
      parent: restore?.resume ? null : (restore?.parent ?? null),
      model: resolveProfile(profile, { effort: prefs.effort }),
      profile: {
        model: profile.model,
        preset: profileName,
        effort: prefs.effort && prefs.effort !== 'default' ? prefs.effort : (effectiveEffort(profile) ?? undefined),
      },
      producers: contextProducers(tasks),
      ambient: await gatherContext(today, config.DIR_TIME, config.DIR_DATA, CHAT_READING.days, {
        secrets: context.secrets,
        now: { date: clock.notebookDate, time: clock.notebookTime },
      }),
      systemPrompt: async () => {
        const { prompt } = await renderChatSystemPrompt({
          config: config as Record<string, unknown>,
          clock,
          memoryDir: config.DIR_AI_MEMORY,
          secrets: context.secrets,
        })
        const files = chatFileContext(restore?.state.conversation ?? [], config.DIR_DAY_ATTACHMENTS)
        const parent = restore?.parent ?? restore?.resume?.parent
        const thread =
          parent?.kind === 'thread'
            ? 'You are continuing a reply thread attached to an earlier response. The inherited conversation is context for this work. Answer the user and run all needed specialist tools here, in this same thread. Continue refining existing drafts and documents using the earlier review and tool results. Do not create nested conversations or send messages into the parent chat. Keep the current result easy to identify.'
            : ''
        return [prompt, files, thread].filter(Boolean).join('\n\n')
      },
      // Every tool the terminal offers, gated the same way: the decorator's
      // needsApproval is the source of truth for what asks.
      tools: async (hooks) => {
        const { onExternalFiles, onAttachments, onImages } = hooks
        const unsaved = () => unsavedDrafts(hooks.writingDrafts?.list() ?? [], hooks.context.conversation)
        const links = hooks.writingDrafts!
        const trashBatch = createGmailTrashBatchTool(context)
        const messageTool = createSendMessageTool({
          ...sending,
          store: writingDrafts,
          link: links.link,
          find: async (draftId) => {
            const ref = links.list().find((entry) => entry.id === draftId)
            if (!ref) return (await unsaved()).find((draft) => draft.id === draftId)
            const saved = await writingDrafts.get(draftId)
            return saved ? { ...saved, turn: ref.turn } : undefined
          },
        })
        // A second voice delegation can build its tools while the first is still preparing a review.
        // Each approval belongs to the same one-use grant store as the executor that requested it.
        const review = { messageTool, trashBatch }
        textReview = review
        const decision = await decisions.context(id, filedAt)
        return {
          prepareApproval: async (name, input, signal) => {
            const prepared = await prepareApproval(review, name, input, signal)
            return { summary: prepared.card.lines.join('\n'), approve: prepared.approve }
          },
          ...webChatPromptParts({
            liveChats: Boolean(liveChats),
            plan: plan?.plan,
            legalReview: await legalReviewBrief(hooks, config),
            drafts: await writingDraftList(hooks, writingDrafts, await unsaved()),
            decision,
          }),
          tools: {
            ...(plan
              ? createTaskTools({
                  plan,
                  admit: taskAdmission(
                    decisionModel('default', { secrets: context.secrets }),
                    hooks.context.conversation,
                    plan.plan,
                  ),
                  runBrowser: (objective, signal) =>
                    (signal ? toolTasks.withSignal(signal) : toolTasks).run('browser:task', { objective }),
                })
              : {}),
            send_message: messageTool.tool,
            google_email_trash_batch: trashBatch.tool,
            ...createWritingVoiceTools(writingDrafts, {
              parentModel: session.resolvedModel,
              onModel: (callId, model) => onEvent({ type: 'tool-model', tool: 'me_voice', callId, model }),
              source: `chat:${id}`,
              drafts: writingDraftTools(hooks, writingDrafts, unsaved),
            }),
            ...webTools,
            // A browser has no shell directory, so a relative path resolves from home.
            ...createChatFileTools(
              {
                today,
                attachmentsRoot: config.DIR_DAY_ATTACHMENTS,
                cwd: config.DIR_HOME,
                onAttachments,
                notebook: {
                  dir: config.DIR_BASE,
                  onRead: hooks.onReadDocuments,
                  attachmentReads: hooks.attachmentReads,
                },
              },
              imageReader,
            ),
            ...createReadChatTool({ notebookDir: config.DIR_BASE, liveChats }),
            ...createPeopleByOrgTool({
              notebookDir: config.DIR_BASE,
              contextTokens: hooks.researchContext?.contextTokens,
            }),
            ...createMemoryTools({
              memoryDir: config.DIR_AI_MEMORY,
              notebookDir: config.DIR_BASE,
              source: sourceChatHref(id),
              when: () =>
                hooks.context.conversation.findLast((turn) => turn.role === 'user')?.when ??
                context.notebookNow.plainDateTime.toString(),
            }),
            ...(await createNotebookTools(toolTasks, {
              sourceChat: sourceChatHref(id),
              notebookDir: config.DIR_BASE,
              keepIn: madeFolder(config.DIR_DAY_ATTACHMENTS, today),
              onCreatedDocuments: (_toolName, paths) => hooks.onCreatedDocuments(paths),
              calendarHistory: runs,
              researchContext: hooks.researchContext,
              legalReviewContext: legalReviewContext(hooks, config.DIR_DAY_ATTACHMENTS, `chat:${id}`),
              prepareResult: prepareChatImageResult({
                today,
                attachmentsRoot: config.DIR_DAY_ATTACHMENTS,
                onAttachments,
                onImages,
              }),
              onExternalFiles: (_toolName, files) => {
                // A file this thread created is granted for good: editing it
                // again is the same intent that created it. A file it edited
                // lends its name to the grant the go already made.
                for (const file of files) {
                  if (!file.id) continue
                  const details = { title: file.title, kind: file.kind, url: file.url }
                  const record =
                    file.action === 'created'
                      ? blessed.grant(file.id, { via: 'created', source: sourceChatHref(id), ...details })
                      : blessed.describe(file.id, details)
                  record.catch(noteGrantFailure)
                }
                onExternalFiles(files)
              },
            })),
          },
          toolApproval: {
            ...createToolApprovalConfig({
              context: tasks.context,
              isBlessed: (_toolName, key) => blessed.has(key),
            }),
            send_message: 'user-approval',
            google_email_trash_batch: 'user-approval',
          },
        }
      },
      // The card is the tool's own description of the call; the answer is the
      // person's, from the page. A go on a call scoped to a file stands for
      // the file, in every chat.
      approvalHandler: async ({ toolName, input: raw, abortSignal }) => {
        let prepared
        try {
          prepared = await prepareApproval(textReview, toolName, raw as Record<string, unknown>, abortSignal)
        } catch (error) {
          if (error instanceof ApprovalBlocked) return { approved: false, reason: error.message }
          if (toolName !== 'send_message') throw error
          return { approved: false, reason: sendProblem(error) }
        }
        const decision = await ask(prepared.card, prepared.revise)
        if (decision.approved) await prepared.approve(decision.selected)
        return decision
      },
      autosavePath: snapshotPath(id, startTime),
      onSaved: async (saved) => {
        const at = path.relative(config.DIR_BASE, saved.path)
        await sourceLinks.set(id, at)
        // A decision's chat is found again by where it was filed, once its own thread is gone.
        await decisions.filed(id, at).catch(() => {})
      },
      about: () => decisions.rel(id, filedAt),
      onEvent,
    })
    return session
  }

  // The threads the last run left behind: the service's own snapshots (a
  // thread id, never a terminal's pid), read back as the state each held.
  const snapshots = async (): Promise<ThreadRestore[]> => {
    const refs = (await listChatAutosaves(config.DIR_STATE_AI_CHATS)).filter(isThreadSnapshot)
    const restores: ThreadRestore[] = []
    for (const ref of refs) {
      try {
        // A snapshot holds the whole thread, parent turns included; the key says which are inherited.
        const loaded = await readSession(ref.path, { baseDir: config.DIR_BASE, snapshot: true })
        // A snapshot ending on the person's message is a thread the service went down answering.
        const { state, interrupted } = interruptedOf(loaded.state)
        if (state.conversation.length > 0 || interrupted) {
          const { approvals, parent } = loaded
          const recovery = loaded.recovery
          const host = recovery?.host
          const priorModel = state.contextLog.findLast((entry) => entry.settings)?.settings?.model
          const profile =
            typeof host?.profile === 'string'
              ? host.profile
              : Object.entries(getAllProfiles()).find(([, candidate]) => candidate.model === priorModel)?.[0]
          const prefs: ThreadPrefs = {
            modelSettingsLocked: true,
            modelConfig: storedModelConfig(host?.modelConfig),
            effort: isEffortOverride(host?.effort) ? host.effort : undefined,
            saves: typeof host?.saves === 'boolean' ? host.saves : true,
            ...(profile ? { profile } : {}),
          }
          const saved = typeof host?.saved === 'string' ? await openSaved(host.saved) : null
          restores.push({
            id: ref.session,
            plan: host?.plan,
            queued: host?.queued,
            deliveredInstructions: host?.deliveredInstructions,
            runs: restoreToolRuns(host?.runs),
            answered: restoreAnsweredApprovals(host?.answered),
            startTime: ref.startTime,
            state,
            attachments: loaded.attachments,
            parent,
            interrupted,
            prefs,
            title: typeof host?.title === 'string' ? host.title : null,
            parentId: typeof host?.parentId === 'string' ? host.parentId : null,
            ...(saved
              ? {
                  resume: {
                    ...saved.resume,
                    state,
                    rel: loaded.rel,
                    relationships: loaded.relationships,
                    attachments: loaded.attachments,
                    approvals,
                  },
                }
              : {}),
          })
        }
      } catch (error) {
        // An unreadable snapshot stays for the sweep; it must not stop the others.
        logRecovery.warn('Could not restore chat snapshot {file}: {error}', {
          file: ref.path,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return restores
  }

  // A saved chat by its notebook-relative path, as a thread to continue. The
  // path must be a chat under the time tree; its start is the file's day and
  // the time key its name leads with.
  const openSaved = async (chat: string): Promise<{ resume: ResumeSession; startTime: PlainDateTime } | null> => {
    const abs = path.resolve(config.DIR_BASE, chat)
    const timeRoot = path.resolve(config.DIR_TIME)
    if (!abs.startsWith(`${timeRoot}${path.sep}`) || !isAIChatPath(abs) || !abs.endsWith('.md')) return null
    if (!(await exists(abs))) return null
    const resume = await readSession(abs, { baseDir: config.DIR_BASE, chatLogDir })
    const info = parseTimePath(abs)
    const time = path.basename(abs).match(/^(\d{1,3})-(\d{2})_/)
    const day = info?.kind === 'day' ? info.date.ymd : resume.created
    if (!day) return null
    const startTime = new PlainDateTime(`${day} ${time ? `${time[1]}:${time[2]}` : '00:00'}`)
    return { resume, startTime }
  }

  return {
    createSession,
    calendarClient: new CalendarSchedulerClient(`http://localhost:${config.PORT_SERVER}`),
    sourceLinks,
    selectionStarts: { dir: path.join(config.DIR_STATE_AI_CHATS, 'selection-starts') },
    writingDrafts,
    sending,
    legalReviews: createLegalReviewer(config).store,
    attachmentsRoot: config.DIR_DAY_ATTACHMENTS,
    // A pasted Google file reference is permission to work on that file —
    // for this process; a paste is not a standing grant.
    onMessage: (id, message) => {
      for (const fileId of harvestFileRefs(message)) blessingsFor(id).blessMention(fileId)
    },
    // Sky Made lists what a chat's tools make, with the chat and the words that asked for it.
    made: observeMade({
      store: new MadeStore(madeDir(config.DIR_STATE)),
      notebookDir: config.DIR_BASE,
      now: async () => {
        try {
          return (await fetchNow({ timeDir: config.DIR_TIME })).plainDateTime.toString()
        } catch {
          // A notebook with no started day still has a now.
          return new PlainDateTime().toString()
        }
      },
      clock: () => new ZonedDateTime().epochMilliseconds,
      warn: (message) => logAIError({ source: 'chat', stage: 'made', message }),
    }),
    snapshotPath,
    snapshots,
    openSaved,
    // The shared fast titler can name the opening question before its reply arrives.
    title: (turns) => summarizeTranscript(buildChatTranscript(turns), { kind: CHAT_ENRICH.kind }),
    settings: createChatSettingsHost(),
    endDefaults: {
      autoTag: true,
      autoRel: true,
      writeSummary: true,
      memoryDir: config.DIR_AI_MEMORY,
      people: true,
      logToDay: { category: config.DEFAULT_CATEGORY },
    },
    timeDir: config.DIR_TIME,
    chatLogDir,
    aboutMePath: config.FILE_ABOUT_ME,
  }
}
