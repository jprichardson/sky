import { z } from 'zod'

export const mailbox = z.email().max(254)
const gmailId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
export const GmailReplyId = z.strictObject({ threadId: gmailId, messageId: gmailId })
export const GmailReplySource = GmailReplyId.partial({ messageId: true }).extend({ account: mailbox })
export type GmailReplySource = z.infer<typeof GmailReplySource>
export type GmailReply = z.infer<typeof GmailReplyId> & { account: string; to: string; subject: string }
export const recipientFields = ['to', 'cc', 'bcc'] as const
export type RecipientField = (typeof recipientFields)[number]
export type EmailLists = Record<RecipientField, string[]>
export type EmailRecipients = { to: string | string[]; cc?: string[]; bcc?: string[] }

export function emailLists({ to, cc = [], bcc = [] }: EmailRecipients): EmailLists {
  return { to: Array.isArray(to) ? to : [to], cc, bcc }
}

export function addressLabel(to: string | string[]) {
  return Array.isArray(to) ? to.join(', ') : to
}

export function sameRecipients(first: EmailRecipients, second: EmailRecipients) {
  const a = emailLists(first)
  const b = emailLists(second)
  return recipientFields.every(
    (field) => a[field].length === b[field].length && a[field].every((address, i) => address === b[field][i]),
  )
}

/** Ghostwriter often includes a subject above the letter. Only split an explicit first-line header. */
export function emailDraftParts(text: string) {
  const header = text
    .trimStart()
    .match(/^(?:#{1,6}[ \t]+)?(?:\*\*|__)?Subject[ \t]*:(?:\*\*|__)?[ \t]*([^\r\n]+)(?:\r?\n)+([\s\S]+)$/i)
  if (header && header[2]!.trim()) {
    const subject = header[1]!
      .trim()
      .replace(/^(?:\*\*|__)|(?:\*\*|__)$/g, '')
      .trim()
    if (subject) return { subject, body: header[2]! }
  }
  return { subject: '', body: text }
}
