import { tool } from 'ai'
import { z } from 'zod'
import { requireSlackMentions } from '#commands/all/slack/lib/mentions.ts'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import { addressLabel } from '#lib/messaging/email.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import { Destination, reviewMessage, type MessageHost, type ReviewedSend } from '#lib/messaging/send.ts'
import { reviewDraftSend, type DraftSendHost } from '#lib/writingVoice/delivery.ts'
import { WritingDraftId } from '#lib/writingVoice/draftId.ts'
import { WritingVoiceError } from '#lib/writingVoice/types.ts'

const Frame = z.strictObject({
  destination: Destination,
  draftId: WritingDraftId,
  draftRevision: z.number().int().positive(),
})
const Terminal = z.strictObject({ destination: Destination, text: z.string().min(1).max(40_000) })

/** Scoped to one turn. Only a host approval can install an execution, consumed before any await. */
export function createSendMessageTool(host: MessageHost | DraftSendHost) {
  const drafts = 'store' in host ? host : undefined
  const inputSchema: z.ZodType<z.infer<typeof Frame> | z.infer<typeof Terminal>> = drafts ? Frame : Terminal
  const approved = new Map<string, ReviewedSend>()
  return {
    tool: tool({
      description:
        'Send one Slack, Beeper or Gmail message after the owner approves the exact sender, destination and message. Use replyTo for a Slack thread in a DM, group DM or channel, a specific Beeper message or an existing Gmail thread. For Gmail replies, copy the account, threadId and messageId from gmailReplyTo or google_email_read. Only for explicit requests to send. Never retry an uncertain send. ' +
        (drafts
          ? 'Use the current me_voice draftId and draftRevision, including for a new message.'
          : 'Pass the exact Markdown as text, without a surrounding review quote.'),
      inputSchema,
      execute: async (raw, call) => {
        const key = JSON.stringify(inputSchema.parse(raw))
        const prepared = approved.get(key)
        if (!prepared) return { success: false, error: 'No current approval for this message. Nothing was sent.' }
        approved.delete(key)
        try {
          const receipt = await prepared.send(call.abortSignal)
          const review = prepared.review
          return {
            success: true,
            sent: true,
            destination: review.provider === 'gmail' ? review.to : review.label,
            ...receipt,
          }
        } catch (error) {
          return { success: false, retryable: false, error: sendProblem(error) }
        }
      },
    }),
    async prepare(raw: unknown, signal?: AbortSignal) {
      const input = inputSchema.parse(raw)
      const prepared =
        'draftId' in input
          ? await reviewDraftSend(drafts!, input.draftId, input.draftRevision, input.destination, signal)
          : await reviewMessage(host, input.destination, input.text, signal)
      const { review } = prepared
      if (review.provider === 'slack') requireSlackMentions(review.mentions)
      const lines =
        review.provider === 'beeper'
          ? [
              `Send via ${review.network} in Beeper to ${review.label} (${review.detail})?`,
              `Chat ${review.targetId}`,
              `From ${review.sender} (${review.accountID})`,
              ...(review.reply ? [`Reply to ${review.reply.author}: “${review.reply.excerpt}”`] : []),
              '',
              review.text,
            ]
          : review.provider === 'gmail'
            ? [
                `${review.replyTo ? 'Reply in Gmail' : 'Send email'} to ${addressLabel(review.to)}?`,
                ...(review.replyTo ? [gmailThreadUrl(review.account, review.replyTo.threadId)] : []),
                ...(review.cc?.length ? [`Cc: ${addressLabel(review.cc)}`] : []),
                ...(review.bcc?.length ? [`Bcc: ${addressLabel(review.bcc)}`] : []),
                `From ${review.account}`,
                `Subject: ${review.subject}`,
                '',
                review.text,
              ]
            : [
                ...(review.thread
                  ? [
                      `Reply in the Slack thread with ${review.label} (${review.targetId})?`,
                      review.thread.url,
                      `Original message: “${review.thread.excerpt}”`,
                    ]
                  : [`Send in Slack to ${review.label} (${review.targetId})?`]),
                `From ${review.sender} (${review.senderId}) · ${new URL(review.workspace).hostname}`,
                ...(review.mentions ?? []).map(({ token, selected }) =>
                  selected && selected !== 'text'
                    ? `Mention ${token} → ${selected.name} (${selected.id})`
                    : `Literal text: ${token}`,
                ),
                '',
                review.text,
              ]
      let granted = false
      return {
        lines,
        approve: async () => {
          signal?.throwIfAborted()
          if (granted) return
          granted = true
          approved.set(JSON.stringify(input), prepared)
        },
      }
    },
  }
}

export function sendProblem(error: unknown): string {
  if (error instanceof SendError || error instanceof WritingVoiceError) return error.message
  if (error instanceof z.ZodError) return 'Check the destination, subject and current draft. Nothing was sent.'
  return 'Sky could not confirm this action. Check your sent messages before sending again.'
}
