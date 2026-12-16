import { z } from 'zod'
import { GmailReplySource } from '#lib/messaging/email.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import type { ToolRun } from './mod.ts'

const readResult = z.object({
  success: z.literal(true).optional(),
  account: GmailReplySource.shape.account,
  threadId: GmailReplySource.shape.threadId,
  messages: z.array(z.object({ id: GmailReplySource.shape.threadId, from: z.string() })),
})

const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')

/** Recover a reply written before me_voice kept the source. Only the originating turn can supply a thread. */
export function gmailReplyHint(
  draft: WritingDraftView,
  turns: readonly ConversationMessage[],
  runs: readonly ToolRun[],
): GmailReplySource | undefined {
  const { medium, recipient, gmailReplyTo, instruction } = draft.input
  if (gmailReplyTo) return gmailReplyTo
  if (!/mail/i.test(medium) || !draft.turn) return
  const at = draft.turn * 2 - 1
  const request = turns[at - 1]
  const text = request?.role === 'user' ? request.content : ''
  if (
    !/\b(reply|replying|respond|response|responding|write back|answer)\b/i.test([text, medium, instruction].join('\n'))
  )
    return

  // The Day page includes the source mailbox and thread even when the read result only has a display name.
  const links = [...text.matchAll(/https:\/\/mail\.google\.com\/mail\/\?authuser=([^#\s]+)#all\/([\w-]+)/gi)]
  if (links.length > 1) return
  const link = links[0]
  const source =
    link &&
    GmailReplySource.safeParse({
      account: new URL(link[0]).searchParams.get('authuser'),
      threadId: link[2],
    }).data
  if (link && !source) return
  const matches = new Map<string, GmailReplySource>()
  for (const run of runs) {
    if (run.at !== at || run.status !== 'success' || run.tool !== 'google_email_read') continue
    const read = readResult.safeParse(run.output).data
    if (
      !read ||
      (source && (source.threadId !== read.threadId || normalize(source.account) !== normalize(read.account)))
    )
      continue
    // Pin the message the writer saw, even if someone else follows up before the picker opens.
    const original = read.messages.findLast((row) => normalize(row.from) === normalize(recipient))
    if (!original) continue
    const { account, threadId } = read
    matches.set(JSON.stringify([account, threadId]), { account, threadId, messageId: original.id })
  }
  if (matches.size === 1) return [...matches.values()][0]
  if (matches.size === 0) return source
}
