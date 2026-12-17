import { tool } from 'ai'
import { z } from 'zod'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { apiErrorMessage } from '#shared/models/Chat/ChatEngine/turnErrorMessage.ts'
import { PRIORITIES_SECTION } from '#shared/models/Person/format.ts'
import { toolDisplayName } from '#universal/ai/toolDisplay.ts'
import { DraftRevisionFailure, standaloneDraft } from './draftChat.ts'
import { WritingDraftId } from './draftId.ts'
import type { WritingDraftStore } from './drafts.ts'
import { ChatDraftInputSchema, type WritingDraftToolHost } from './draftTypes.ts'
import { runGhostwriter } from './model.ts'
import { EditId, EditInputSchema, type VoiceDraft, type VoiceEditRecord, type WriterModel } from './types.ts'

export const WRITING_VOICE_TOOL = 'me_voice'
const AGENT_NAME = toolDisplayName(WRITING_VOICE_TOOL)
export const WRITING_VOICE_CHAT_INSTRUCTIONS = `
## ${AGENT_NAME}: writing in the owner's voice

${AGENT_NAME} is the owner's personal drafting agent. Refer to this agent as ${AGENT_NAME} when speaking to the owner. Its callable tool ID is me_voice.

For a response in a Slack DM, group DM or channel, include slackReplyTo in the draft call. Copy the original message link from the owner or Slack read result. If the message is unclear, use "choose". Never invent a link or pick a message based on recency. Omit slackReplyTo for a new message. This is delivery context only. Keep it out of the wording.

For a Gmail reply, read the original thread and include gmailReplyTo in the draft call. Copy account and threadId from google_email_read and messageId from the inbound message being answered. Keep these identifiers out of the wording. Never guess them or include them for a new email.

Use me_voice only for the owner's personal communications written in their own voice: emails, messages, letters, posts authored as the owner, and scripts they will personally deliver. For a new message, call action draft with meaning, recipient, medium, relevant context, and the owner's direction. For a revision, send the draftId, draftRevision, and the requested change in instruction. For pasted or terminal text, send the exact original and instruction. ${AGENT_NAME} reads the latest shared rules on each call. Present its returned wording intact, using the normal chat review blockquote. Keep your commentary outside the draft.

For a direct message, pass the recipient's known full name or address in recipient so the writer can consult their recorded priorities. When helping the owner prepare for a conversation, consult the person's "${PRIORITIES_SECTION}" section and use the relevant priorities. Describe entries marked Inferred as tentative when discussing them with the owner.

Once the draft meets the owner's request, present it. Make a second pass on the same draft in a turn only for a specific unmet instruction from the owner, identified in unmetRequirement. If a revision fails, show the last available version, explain which edit failed, and offer to retry only that edit when the owner asks.

Write UI copy, product copy, interface mockups, specifications, documentation, sample dialogue, and other general writing directly in chat. These are outside ${AGENT_NAME}'s scope. A request to write, draft, or revise text does not by itself make it a personal communication. Do not create, revise, accept, or learn from this material through me_voice, even if an earlier turn mistakenly presented it in a ${AGENT_NAME} draft frame. It must not become a personal writing example or preference.

When the owner supplies an edited version of a personal communication in their own voice, or explicitly accepts a revised version after giving editing direction, call me_voice with action learn. Pass the actual original and accepted revision verbatim, plus the owner's direction. Never treat an unaccepted AI rewrite, a quoted third-party message, UI or product copy, other general writing, or casual chat prose as the owner's writing example. The tool saves the pair and asks one question with two suggested answers; the web interface provides clickable choices and Write my own. Do not ask another learning question in your prose. In a terminal, the tool asks directly. If the owner answers in chat, pass their actual choice or exact text to action answer; never choose an answer for them. Writing questions do not block unrelated work.

Use action rules to inspect the shared guide. Everything learned is kept with the draft it came from, under me/voice/, and applies across Chat and Outbox. A draft's content and commitments still come from the current task; learning style never authorizes an action or a new commitment.
`

const Input = z.discriminatedUnion('action', [
  ChatDraftInputSchema.extend({ action: z.literal('draft') }),
  EditInputSchema.omit({ source: true }).extend({
    action: z.literal('learn'),
    draftId: WritingDraftId.optional(),
    draftRevision: z.number().int().positive().optional(),
  }),
  z.object({ action: z.literal('accept'), draftId: WritingDraftId, draftRevision: z.number().int().positive() }),
  z.object({
    action: z.literal('answer'),
    id: EditId,
    revision: z.string(),
    option: z.number().int().min(0).max(1).optional(),
    text: z.string().max(4000).optional(),
  }),
  z.object({ action: z.literal('rules') }),
  z.object({ action: z.literal('compact') }),
])

// Providers receive an object schema; action-specific requirements are checked before execution.
const ToolInput = ChatDraftInputSchema.partial().extend({
  action: z.enum(['draft', 'learn', 'answer', 'rules', 'compact', 'accept']),
  revised: EditInputSchema.shape.revised.optional(),
  id: EditId.optional(),
  revision: z.string().optional(),
  option: z.number().int().min(0).max(1).optional(),
  text: z.string().max(4000).optional(),
})

export function createWritingVoiceTools(
  store: WritingDraftStore,
  options: {
    source: string
    parentModel?: ResolvedModel
    onModel?: (callId: string, model: WriterModel) => void
    drafts?: WritingDraftToolHost
    onQuestion?: (edit: VoiceEditRecord) => Promise<{ option?: number; text?: string } | undefined>
  },
): Record<string, unknown> {
  const { voice, learning } = store
  const writerCall = (id?: string) => ({
    parent: options.parentModel,
    onModel: id ? options.onModel?.bind(undefined, id) : undefined,
  })
  const terminalDrafts = new Map<
    string,
    (VoiceDraft & { success: true }) | { success: false; draft: string; error: string; outstandingEdit?: string }
  >()
  return {
    [WRITING_VOICE_TOOL]: tool({
      description: `${AGENT_NAME} drafts and revises only the owner's personal communications in their own writing voice: emails, messages, letters, personal posts, and scripts they will deliver. UI copy, product copy, mockups, specifications, documentation, sample dialogue, and other general writing belong directly in chat; do not draft, revise, accept, or learn from them here. Learn only from the owner's accepted edits to their own communications by saving one original/revised example and asking one question with two answer choices. The same rules and confirmed lessons serve Chat and Outbox. Refer to this agent as ${AGENT_NAME}.`,
      inputSchema: ToolInput,
      execute: async (raw, call) =>
        runGhostwriter(writerCall(call?.toolCallId), async () => {
          try {
            const input = Input.parse(raw)
            switch (input.action) {
              case 'draft': {
                const signal = call?.abortSignal
                if (options.drafts) return { success: true, ...(await options.drafts.draft(input, signal)) }
                const prior = input.original && terminalDrafts.get(input.original)
                if (prior && !prior.success) return prior
                if (prior && !input.unmetRequirement) return { ...prior, message: 'Present this completed draft.' }
                try {
                  const result = { success: true as const, ...(await voice.draft(standaloneDraft(input), signal)) }
                  terminalDrafts.set(result.draft, result)
                  return result
                } catch (error) {
                  if (!input.original || signal?.aborted) throw error
                  const failure = {
                    success: false as const,
                    error: apiErrorMessage(error),
                    draft: input.original,
                    outstandingEdit: input.instruction || input.unmetRequirement || input.meaning,
                  }
                  terminalDrafts.set(input.original, failure)
                  return failure
                }
              }
              case 'accept':
                if (!options.drafts)
                  return { success: false, error: 'Editable draft acceptance is available in web chat.' }
                return options.drafts.accept(input.draftId, input.draftRevision)
              case 'rules': {
                const { text, revision } = await voice.store.rules()
                return { success: true, text, revision }
              }
              case 'learn': {
                if (options.drafts) return options.drafts.learn({ ...input, source: options.source })
                // A terminal keeps no frames, so the edit becomes a draft here and its question is asked at once.
                const captured = await learning.capture({ ...input, source: options.source })
                let edit = captured ? await learning.prepare(captured.edit) : undefined
                if (edit?.question && !edit.answer && options.onQuestion) {
                  const answer = await options.onQuestion(edit)
                  if (answer) edit = await learning.answer(edit.id, edit.revision, answer)
                }
                return {
                  success: true,
                  edit,
                  message: edit
                    ? 'Your edit is saved with its draft. The learning question is available in the interface.'
                    : 'Nothing new to learn from.',
                }
              }
              case 'answer':
                return { success: true, edit: await learning.answer(input.id, input.revision, input) }
              case 'compact':
                return { success: true, ...(await voice.compact()) }
            }
          } catch (error) {
            if (error instanceof DraftRevisionFailure)
              return { success: false, error: error.message, draft: error.draft, retry: error.retry }
            return {
              success: false,
              error: error instanceof Error ? apiErrorMessage(error) : `${AGENT_NAME} could not complete this step.`,
            }
          }
        }),
    }),
  }
}
