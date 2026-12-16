import { randomUUID } from 'node:crypto'
import type { Hono } from 'hono'
import { z } from 'zod'
import { SlackDestination, SlackDraftProblem, slackReplyOptions } from '#commands/all/slack/lib/send.ts'
import { createSlackMemberSearch } from '#commands/all/slack/read/lib/memberSearch.ts'
import { slackSuggestions } from '#commands/all/slack/read/lib/targets.ts'
import { GmailDraftDestination } from '#lib/google/send.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import { Destination } from '#lib/messaging/send.ts'
import { reviewDraftSend, reviewProviderDraft, type DraftSendHost } from '#lib/writingVoice/delivery.ts'
import { WritingDraftId } from '#lib/writingVoice/draftId.ts'
import { WritingVoiceError } from '#lib/writingVoice/types.ts'
import { hold } from '../../activity.ts'
import type { Thread } from './mod.ts'

const Request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('review'), revision: z.number().int().positive(), destination: Destination }),
  z.strictObject({
    action: z.literal('review-slack-draft'),
    revision: z.number().int().positive(),
    destination: SlackDestination.strict(),
  }),
  z.strictObject({
    action: z.literal('review-gmail-draft'),
    revision: z.number().int().positive(),
    destination: GmailDraftDestination,
  }),
  z.strictObject({ action: z.literal('send'), approvalId: z.uuid() }),
  z.strictObject({ action: z.literal('save-slack-draft'), approvalId: z.uuid() }),
  z.strictObject({ action: z.literal('save-gmail-draft'), approvalId: z.uuid() }),
])

const ReplyOptions = z.strictObject({
  to: z.string().regex(/^[DUW][A-Z0-9]{6,}$/),
  link: z.string().trim().min(1).max(2000).optional(),
})

/** Only this thread's most recent preview for a draft can be consumed, once, with no replacement fields. */
export function registerMessageSend(
  app: Hono,
  read: (id: string) => Promise<Thread>,
  drafts: (thread: Thread, id: string) => DraftSendHost,
  host: { accepting: Set<string>; changed: (thread: Thread) => void; drain: (id: string) => void },
) {
  type Pending = { approvalId: string } & (
    | { action: 'send'; prepared: Awaited<ReturnType<typeof reviewDraftSend>> }
    | { action: 'save-slack-draft' | 'save-gmail-draft'; prepared: Awaited<ReturnType<typeof reviewProviderDraft>> }
  )
  const pending = new WeakMap<Thread, Map<string, Pending>>()
  const members = createSlackMemberSearch()
  app.get('/:id/drafts/:draft/slack-destinations', async (c) => {
    try {
      const id = c.req.param('id')
      const thread = await read(id)
      const draft = await drafts(thread, id).find(c.req.param('draft'))
      if (!draft) return c.json({ message: 'Draft not found.' }, 404)
      const query = c.req.query('q')
      const signal = c.req.raw.signal
      const matches = query
        ? await members(query, signal)
        : c.req.query('recipient') === '1'
          ? await members(draft.input.recipient, signal, 'recipient')
          : await slackSuggestions(signal)
      return c.json(matches, 200, { 'Cache-Control': 'no-store' })
    } catch {
      return c.json({ message: 'Could not load Slack conversations. Enter a full name, channel or link.' }, 503)
    }
  })
  app.post('/:id/drafts/:draft/slack-replies', async (c) => {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ message: 'Open the draft in Sky to choose a message.' }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json'))
      return c.json({ message: 'Choose a Slack DM.' }, 400)
    try {
      const id = c.req.param('id')
      const draft = await drafts(await read(id), id).find(c.req.param('draft'))
      if (!draft) return c.json({ message: 'Draft not found.' }, 404)
      const { to, link } = ReplyOptions.parse(await c.req.json())
      const result = await slackReplyOptions(to, link, c.req.raw.signal)
      return c.json(result, 200, { 'Cache-Control': 'no-store' })
    } catch (error) {
      if (error instanceof SendError) return c.json({ message: error.message }, 400)
      return c.json({ message: 'Could not read this Slack DM. Check the connection or paste a message link.' }, 503)
    }
  })
  app.post('/:id/drafts/:draft/send', async (c) => {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ message: 'Open the draft in Sky to send it.' }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json'))
      return c.json({ message: 'Review the draft in Sky before sending.' }, 400)
    let confirming: Pending | undefined
    try {
      const id = c.req.param('id')
      const draft = WritingDraftId.parse(c.req.param('draft'))
      const input = Request.parse(await c.req.json())
      const thread = await read(id)
      if (thread.busy || host.accepting.has(id))
        throw new WritingVoiceError(
          'Sky is still working on this conversation. Wait for it to finish, then review the draft.',
          409,
        )
      const reviews = pending.get(thread) ?? new Map<string, Pending>()
      pending.set(thread, reviews)
      const signal = c.req.raw.signal
      if ('destination' in input) {
        const approvalId = randomUUID()
        const context = drafts(thread, id)
        const pendingReview: Pending =
          input.action !== 'review'
            ? {
                action: input.action === 'review-slack-draft' ? 'save-slack-draft' : 'save-gmail-draft',
                approvalId,
                prepared: await reviewProviderDraft(context, draft, input.revision, input.destination, signal),
              }
            : {
                action: 'send',
                approvalId,
                prepared: await reviewDraftSend(context, draft, input.revision, input.destination, signal),
              }
        reviews.set(draft, pendingReview)
        return c.json({ approvalId, review: pendingReview.prepared.review })
      }
      const selected = reviews.get(draft)
      if (!selected || selected.approvalId !== input.approvalId || selected.action !== input.action)
        throw new WritingVoiceError(
          'This review expired or was already used. Review the draft again before continuing.',
          409,
        )
      confirming = selected
      reviews.delete(draft)
      host.accepting.add(id)
      const release = hold(selected.action === 'send' ? 'message send' : 'message draft')
      try {
        return c.json(
          selected.action === 'send' ? await selected.prepared.send(signal) : await selected.prepared.saveDraft(signal),
        )
      } finally {
        host.accepting.delete(id)
        release()
        host.changed(thread)
        host.drain(id)
      }
    } catch (error) {
      if (error instanceof SendError) {
        // Even a refused send can be the first use that saved the provisional draft.
        return c.json(
          {
            message: error.message,
            draftId: confirming?.prepared.draftId(),
            composerUrl: error instanceof SlackDraftProblem ? error.composerUrl : undefined,
          },
          error.uncertain ? 503 : 400,
        )
      }
      if (error instanceof WritingVoiceError) return c.json({ message: error.message }, error.status)
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return c.json({ message: 'Check the destination, email address and subject. Nothing was sent.' }, 400)
      if (confirming && confirming.action !== 'send')
        return c.json(
          {
            message: `Sky could not confirm the draft. Check Drafts in ${confirming.action === 'save-gmail-draft' ? 'Gmail' : 'Slack'} before trying again. Nothing was sent.`,
            draftId: confirming.prepared.draftId(),
          },
          500,
        )
      return c.json(
        { message: 'Sky could not confirm this action. Check the draft and your sent messages before trying again.' },
        500,
      )
    }
  })
}
