import { pickReplyTarget } from '#commands/all/google/email/draft/lib/replyTarget.ts'
import { mailbox, type GmailReply, type GmailReplySource } from '#lib/messaging/email.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import type { GoogleClient } from './client.ts'
import { getThread } from './gmail.ts'

/** Only Gmail can supply the envelope and RFC headers. Never accept these from the browser or the writing model. */
export async function gmailReply(
  client: GoogleClient,
  source: GmailReplySource,
  recipient?: string,
): Promise<{ reply: GmailReply; inReplyTo: string; references: string }> {
  const { email: account } = client
  const { threadId, messageId } = source
  const unavailable = new SendError(
    'Could not verify the original email in ' + account + '. Check the thread in Gmail. Nothing was sent.',
  )
  if (account.toLowerCase() !== source.account.toLowerCase()) throw unavailable
  const messages = (
    await getThread(client, threadId, { format: 'metadata' }).catch(() => {
      throw unavailable
    })
  ).filter((row) => row.threadId === threadId && !row.labelIds.includes('DRAFT'))
  const incoming = messages.filter(
    (row) =>
      !row.labelIds.includes('SENT') &&
      !row.labelIds.includes('TRASH') &&
      row.from?.address &&
      row.from.address.toLowerCase() !== account.toLowerCase(),
  )
  const name = recipient?.trim().toLowerCase()
  const original = messageId
    ? incoming.find((row) => row.id === messageId)
    : (incoming.findLast((row) => name && [row.from?.name, row.from?.address].some((v) => v?.toLowerCase() === name)) ??
      (new Set(incoming.map((row) => row.from?.address)).size === 1 ? incoming.at(-1) : undefined))
  if (!original) throw unavailable
  const target = pickReplyTarget(messages.slice(0, messages.indexOf(original) + 1), account)
  if (!target?.inReplyTo || !target.references || !/^<[^<>\s]+>$/.test(target.inReplyTo)) throw unavailable
  const addresses = original.replyTo ?? target.to
  const to = addresses[0]?.address
  if (addresses.length !== 1 || !to || !mailbox.safeParse(to).success || to.toLowerCase() === account.toLowerCase())
    throw unavailable
  return {
    reply: { account, threadId, messageId: original.id, to, subject: target.subject },
    inReplyTo: target.inReplyTo,
    references: target.references,
  }
}
