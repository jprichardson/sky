import { Buffer } from 'node:buffer'
import { z } from 'zod'
import { resolveGmailClientForNew } from '#commands/all/google/email/lib/resolveGmailClient.ts'
import {
  addressLabel,
  emailLists,
  GmailReplyId,
  mailbox,
  type EmailRecipients,
  type GmailReplySource,
} from '#lib/messaging/email.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import type { MessageHost } from '#lib/messaging/send.ts'
import { AccountResolutionError } from './accounts.ts'
import type { GoogleClient } from './client.ts'
import { renderEmailHtml } from './emailHtml.ts'
import { createDraft, draftUrl, GMAIL_API_URL, matchesGmailAccount } from './gmail.ts'
import { gmailThreadUrl } from './gmailLinks.ts'
import { buildMimeMessage } from './mime.ts'
import { gmailReply } from './reply.ts'

export const EmailDestination = z.object({
  account: mailbox.optional().describe('Connected Gmail address to send from. Omit for the work account.'),
  replyTo: GmailReplyId.optional().describe(
    'For a reply, use the original Gmail thread and message IDs with the exact account.',
  ),
  to: z.union([mailbox, z.array(mailbox).min(1)]).describe('One verified address or a list of To addresses.'),
  cc: z.array(mailbox).optional().describe('Visible copies.'),
  bcc: z.array(mailbox).optional().describe('Blind copies. Never include these addresses in the message body.'),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(300)
    // OpenAI rejects Unicode property escapes in tool schemas. Keep this check local to Zod.
    .refine((subject) => !/\p{Cc}/u.test(subject), 'Remove control characters from the email subject.'),
})
export type EmailDestination = z.infer<typeof EmailDestination>
export const GmailDraftDestination = EmailDestination.extend({
  kind: z.literal('gmail'),
  account: mailbox,
  subject: EmailDestination.shape.subject.or(z.literal('')),
}).strict()
export type EmailReview = EmailRecipients & {
  provider: 'gmail'
  account: string
  subject: string
  text: string
  replyTo?: z.infer<typeof GmailReplyId>
}

async function mailboxClient(host: MessageHost, purpose: 'send' | 'draft', requested?: string) {
  try {
    const client = await resolveGmailClientForNew({ secrets: host.secrets, requested, interactive: false })
    if (
      !mailbox.safeParse(client.email).success ||
      (requested && client.email.toLowerCase() !== requested.toLowerCase())
    )
      throw new SendError('The selected Gmail account changed. Nothing was sent. Choose the sending account again.')
    if (purpose === 'send') await host.permissions.require({ provider: 'gmail', email: client.email })
    return client
  } catch (error) {
    if (error instanceof SendError) throw error
    const why =
      error instanceof AccountResolutionError ? error.message : 'Check Gmail in Settings → Connections → Google.'
    throw new SendError(`Could not use ${requested ?? 'the sending account'}. Nothing was sent. ${why}`)
  }
}

export async function reviewEmail(
  host: MessageHost,
  destination: EmailDestination,
  text: string,
  purpose: 'send' | 'draft' = 'send',
): Promise<EmailReview> {
  const { account, to, cc, bcc, subject, replyTo } = (
    purpose === 'send' ? EmailDestination : GmailDraftDestination
  ).parse(destination)
  if (replyTo && !account) throw new SendError('Choose the Gmail account that holds this conversation.')
  const addresses = Object.values(emailLists({ to, cc, bcc }))
    .flat()
    .map((address) => address.toLowerCase())
  if (new Set(addresses).size !== addresses.length)
    throw new SendError('An address appears more than once. Keep each recipient in just one of To, Cc or Bcc.')
  if (!text.trim() || text.length > 40_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))
    throw new SendError('Check the email body. Use up to 40,000 characters without control characters.')
  const client = await mailboxClient(host, purpose, account)
  if (replyTo) await replyHeaders(client, { replyTo, subject, to })
  if (purpose === 'send') renderEmailHtml(text, { sending: true })
  return {
    provider: 'gmail',
    account: client.email,
    ...(replyTo && { replyTo }),
    to,
    ...(cc?.length && { cc }),
    ...(bcc?.length && { bcc }),
    subject,
    text,
  }
}

async function verifiedMailbox(host: MessageHost, purpose: 'send' | 'draft', account: string) {
  const client = await mailboxClient(host, purpose, account)
  try {
    if (!(await matchesGmailAccount(client))) throw new Error('Wrong account')
    return client
  } catch {
    throw new SendError(
      `Could not verify ${account}. Nothing was sent. Reconnect it in Settings → Connections → Google.`,
    )
  }
}

export async function resolveGmailReply(host: MessageHost, source: GmailReplySource, recipient: string) {
  const client = await verifiedMailbox(host, 'draft', source.account)
  return (await gmailReply(client, source, recipient)).reply
}

/** A reviewed reply must still name the same sender and subject when it reaches Gmail. */
async function replyHeaders(
  client: GoogleClient,
  { replyTo, subject, to }: Pick<EmailReview, 'replyTo' | 'subject' | 'to'>,
) {
  if (!replyTo) return
  const { reply, inReplyTo, references } = await gmailReply(client, { account: client.email, ...replyTo })
  if (reply.subject !== subject || reply.to.toLowerCase() !== emailLists({ to }).to[0]?.toLowerCase())
    throw new SendError(
      'The recipient or subject does not match the original Gmail message. Check the thread. Nothing was sent.',
    )
  return { inReplyTo, references }
}

function messageInput(review: EmailReview, purpose: 'send' | 'draft') {
  const { account, subject, text } = review
  const { to, cc, bcc } = emailLists(review)
  const recipient = (address: string) => ({ address: mailbox.parse(address) })
  return {
    from: { address: mailbox.parse(account) },
    to: to.map(recipient),
    cc: cc.map(recipient),
    bcc: bcc.map(recipient),
    subject,
    html: renderEmailHtml(text, { sending: purpose === 'send' }),
  }
}

export async function saveGmailDraft(host: MessageHost, review: EmailReview, signal?: AbortSignal) {
  const client = await verifiedMailbox(host, 'draft', review.account)
  const input = { ...messageInput(review, 'draft'), ...(await replyHeaders(client, review)) }
  signal?.throwIfAborted()
  try {
    // A lost response can already have created a draft in Gmail. Don't create a second copy.
    const draft = await createDraft(client, input, { threadId: review.replyTo?.threadId, retryTransient: false })
    return { id: draft.id, url: draftUrl(review.account, draft.messageId) }
  } catch {
    throw new SendError(
      `Gmail could not confirm the draft for ${addressLabel(review.to)}. Check Drafts in ${review.account} before trying again. Nothing was sent.`,
      true,
    )
  }
}

/** One new message with reviewed fields. Generic Google requests still reject all send URLs and retry transient errors. */
export async function sendEmail(host: MessageHost, review: EmailReview, signal?: AbortSignal) {
  const { account } = review
  const to = addressLabel(review.to)
  const client = await verifiedMailbox(host, 'send', account)
  const token = await client.accessToken().catch(() => {
    throw new SendError(`Reconnect ${account} in Settings → Connections → Google. Nothing was sent.`)
  })
  const mime = buildMimeMessage({ ...messageInput(review, 'send'), ...(await replyHeaders(client, review)) })
  const raw = Buffer.from(mime, 'utf8').toString('base64url')
  await host.permissions.require({ provider: 'gmail', email: account })
  const uncertain = new SendError(
    `Gmail did not confirm delivery to ${to}. Check Sent in ${account} before sending again.`,
    true,
  )
  if (signal?.aborted) throw new SendError('Email canceled before sending.')
  try {
    const timeout = AbortSignal.timeout(30_000)
    const response = await fetch(`${GMAIL_API_URL}/messages/send`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw, threadId: review.replyTo?.threadId }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if ([400, 401, 403, 404, 413, 429].includes(response.status))
      throw new SendError(
        `Gmail refused the email from ${account} to ${to} (${response.status}). Nothing was sent. Check the address and Gmail access.`,
      )
    if (!response.ok) throw uncertain
    const result = z
      .object({ id: z.string().regex(/^[a-zA-Z0-9_-]+$/), threadId: z.string().regex(/^[a-zA-Z0-9_-]+$/) })
      .parse(await response.json())
    return { ...result, url: gmailThreadUrl(account, result.threadId) }
  } catch (error) {
    if (error instanceof SendError) throw error
    throw uncertain
  }
}
