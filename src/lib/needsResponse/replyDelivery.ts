import { slackReplyOptions } from '#commands/all/slack/lib/send.ts'
import { resolveGmailReply } from '#lib/google/send.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import type { Destination, MessageHost } from '#lib/messaging/send.ts'
import { reviewDraftSend, type DraftSendHost } from '#lib/writingVoice/delivery.ts'
import type { StoredNeedsResponseEntry as Entry } from './types.ts'

export async function replyDestination(host: MessageHost, entry: Entry, signal?: AbortSignal): Promise<Destination> {
  const t = entry.target
  if (t?.medium === 'Email' && entry.context) {
    const { account, threadId, messageId, to, subject } = await resolveGmailReply(
      host,
      { account: t.account, threadId: t.thread, messageId: entry.context.messageId },
      entry.senderEmail ?? entry.senderName,
    )
    return { kind: 'gmail', account, to, subject, replyTo: { threadId, messageId } }
  }
  if (t?.medium === 'Beeper') return { kind: 'beeper', account: t.account, to: t.chat }
  if (t?.medium === 'Slack') {
    const link = t.permalink ?? t.link
    const result = await slackReplyOptions(undefined, link, signal)
    if (!('recipient' in result))
      throw new SendError('Slack could not verify the conversation. Open the original message to reply.')
    return { kind: result.recipient.kind, to: result.recipient.id, replyTo: link }
  }
  throw new SendError(
    'The original conversation has no verified destination. Copy the draft and open the source to reply.',
  )
}

export async function prepareReply(
  host: DraftSendHost,
  entry: Entry,
  draftId: string,
  revision: number,
  signal?: AbortSignal,
) {
  const destination = await replyDestination(host, entry, signal)
  return reviewDraftSend(host, draftId, revision, destination, signal)
}
