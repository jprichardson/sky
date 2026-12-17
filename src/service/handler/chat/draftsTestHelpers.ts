import * as path from 'node:path'
import type { ModelMessage } from 'ai'
import { WritingVoice } from '#lib/writingVoice/agent.ts'
import { WRITING_DRAFT_CHAT_INSTRUCTIONS, writingDraftList, writingDraftTools } from '#lib/writingVoice/draftChat.ts'
import { WritingDraftStore } from '#lib/writingVoice/drafts.ts'
import { reportWriterModel } from '#lib/writingVoice/model.ts'
import { WritingVoiceStore } from '#lib/writingVoice/store.ts'
import { intelligence } from '#lib/writingVoice/testHelpers.ts'
import { createWritingVoiceTools } from '#lib/writingVoice/tools.ts'
import type { VoiceDraftInput, WriterModel } from '#lib/writingVoice/types.ts'
import { ToolProgress } from '#shared/models/Chat/ChatEngine/toolExecution.ts'
import { unsavedDraftsOf } from './drafts.ts'
import { replyThreadTestHost } from './replyThreadsTestHelpers.ts'

export const ORIGINAL_DRAFT = 'Hi Jane,\n\nThe Atlas draft is ready. Please review it with the launch team.\n\nThanks.'
export const EDITED_DRAFT = 'Hi Jane,\n\nThe Atlas draft is ready. Please review it by Friday.\n\nThanks.'
export const WARM_DRAFT =
  'Hi Jane,\n\nThe Atlas draft is ready. I would appreciate your review by Friday.\n\nThanks for your help.'

/** Sky rereads its first draft and asks the writer once more, warmer, in the same turn. */
export function correctedOnce(revision: (result: Record<string, unknown>) => Record<string, unknown>) {
  let corrected = false
  return (result: Record<string, unknown>) => {
    if (corrected) return undefined
    corrected = true
    return {
      action: 'draft',
      instruction: 'Make it warmer.',
      unmetRequirement: 'The requested thank-you for the review is missing.',
      ...revision(result),
    }
  }
}

/** The HTTP routes, tools, writer and persistence are real; only model answers are scripted. */
export function writingDraftTestHost(
  root: string,
  calls: {
    inputs?: VoiceDraftInput[]
    medium?: string
    recipient?: string
    slackReplyTo?: string
    gmailReplyTo?: VoiceDraftInput['gmailReplyTo']
    /** The drafts list each turn was given, empty while the conversation has no draft. */
    briefs?: string[]
    /** What each model request held: the system prompt's parts and the conversation. */
    requests?: { instructions: string[]; messages: ModelMessage[] }[]
    draft?: (input: VoiceDraftInput, signal?: AbortSignal) => string | Promise<string>
    writerModel?: (input: VoiceDraftInput) => WriterModel
    revisionMeaning?: string
    reply?: (text: string) => string
    /** Another me_voice call in the same turn, built from the result before it: Sky correcting its own draft. */
    followUp?: (result: Record<string, unknown>) => Record<string, unknown> | undefined
  } = {},
) {
  const voice = new WritingVoice(new WritingVoiceStore(root, path.join(root, 'voice-state')), {
    ...intelligence,
    draft: async (input, signal) => {
      calls.inputs?.push(input)
      const agentModel = calls.writerModel?.(input)
      if (agentModel) reportWriterModel(agentModel)
      const draft = await (calls.draft?.(input, signal) ??
        (/warmer/i.test(input.instruction ?? '') ? WARM_DRAFT : input.meaning))
      return { draft, ...(agentModel && { agentModel }) }
    },
    question: async (example) => ({
      before: example.original.slice(0, 499),
      after: example.revised.slice(0, 499),
      question: 'What should Sky learn from this change?',
      options: ['Make the requested action explicit.', 'This wording only fits this situation.'],
    }),
  })
  const drafts = new WritingDraftStore(voice, undefined, async () => 'Atlas Review')
  let execute: (input: unknown, call: { toolCallId: string }) => Promise<Record<string, unknown>>
  let currentId: string | undefined
  let currentRevision: number | undefined
  let words = ''
  const host = replyThreadTestHost(root, {
    tools: async (hooks, thread) => {
      const unsaved = () =>
        unsavedDraftsOf(
          thread.id,
          drafts,
          thread.runs,
          thread.started,
        )(hooks.writingDrafts?.list() ?? [], hooks.context.conversation)
      const tools = createWritingVoiceTools(drafts, {
        source: 'chat:fixture',
        onModel: (callId, model) => thread.onEvent({ type: 'tool-model', tool: 'me_voice', callId, model }),
        drafts: writingDraftTools(hooks, drafts, unsaved),
      })
      execute = (tools.me_voice as { execute: typeof execute }).execute
      const list = await writingDraftList(hooks, drafts, await unsaved())
      // The scripted model reads the drafts list as a real one does: the selected draft, else the latest listed.
      const listed = (list ? JSON.parse(list.slice(list.lastIndexOf('\n') + 1)) : { drafts: [] }) as {
        selected?: string
        drafts: { draftId: string; draftRevision?: number; unavailable?: boolean }[]
      }
      const target =
        listed.drafts.find((draft) => draft.draftId === listed.selected && !draft.unavailable) ??
        listed.drafts.findLast((draft) => !draft.unavailable)
      currentId = target?.draftId
      currentRevision = target?.draftRevision
      calls.briefs?.push(list)
      // It also tells the person's words from the drafts list that precedes them in the same message.
      words = hooks.context.conversation.findLast((turn) => turn.role === 'user')?.content ?? ''
      return { tools, toolApproval: {}, instructions: WRITING_DRAFT_CHAT_INSTRUCTIONS, referenceData: list }
    },
    invokeModel: async (args, report) => {
      calls.requests?.push({
        instructions: args.instructions.map((message) => String(message.content)),
        messages: structuredClone(args.messages),
      })
      const direction = words
      const input = {
        action: 'draft',
        medium: calls.medium ?? 'Email',
        recipient: calls.recipient ?? 'Jane Doe',
        instruction: direction,
        ...(currentId
          ? {
              draftId: currentId,
              draftRevision: currentRevision,
              ...(calls.revisionMeaning && { meaning: calls.revisionMeaning }),
            }
          : {
              newDraft: true,
              meaning: ORIGINAL_DRAFT,
              ...(calls.slackReplyTo && { slackReplyTo: calls.slackReplyTo }),
              ...(calls.gmailReplyTo && { gmailReplyTo: calls.gmailReplyTo }),
            }),
      }
      const progress = new ToolProgress(report)
      const call = async (input: Record<string, unknown>, toolCallId: string) => {
        progress.start(toolCallId, 'me_voice', 'running', input)
        const result = await execute(input, { toolCallId })
        progress.end(toolCallId, 'me_voice', { output: result })
        if (!result.success && typeof result.draft !== 'string') throw new Error(String(result.error))
        return { input, toolCallId, result }
      }
      const first = await call(input, `mock-writing-${args.messages.length}`)
      const next = calls.followUp?.(first.result)
      const steps = next ? [first, await call(next, `mock-writing-${args.messages.length}-2`)] : [first]
      const { result } = steps.at(-1)!
      const text =
        calls.reply?.(String(result.draft)) ??
        `Here is the message.\n\n> ${String(result.draft).replaceAll('\n', '\n> ')}\n\nPlease check the timing before sending.`
      args.sink.write(text)
      const responseMessages: ModelMessage[] = [
        ...steps.flatMap(({ input, toolCallId, result }): ModelMessage[] => [
          { role: 'assistant', content: [{ type: 'tool-call', toolName: 'me_voice', toolCallId, input }] },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolName: 'me_voice',
                toolCallId,
                // The model reads the whole result, as a provider receives it.
                output: { type: 'json', value: JSON.parse(JSON.stringify(result)) },
              },
            ],
          },
        ]),
        { role: 'assistant', content: text },
      ]
      return { text, content: [], steps: [], responseMessages }
    },
  })
  return { ...host, writingDrafts: drafts }
}
