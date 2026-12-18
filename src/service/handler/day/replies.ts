import * as path from 'node:path'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { slackConnection } from '#commands/all/slack/lib/agentSlack.ts'
import { parseSlackPermalink } from '#commands/all/slack/lib/parseMessageLink.ts'
import { requestSlackApi } from '#commands/all/slack/lib/slack-api.ts'
import type { LiveChatAccess } from '#commands/lib/chat/liveChats.ts'
import { SendError, SendPermissions } from '#lib/messaging/permissions.ts'
import { RuleChange } from '#lib/needsResponse/delegation.ts'
import type { GmailInboxClient } from '#lib/needsResponse/gmailInbox.ts'
import { createReplyService, ReplyCommand, type ReplyQueue, type ReplyService } from '#lib/needsResponse/replies.ts'
import { hash } from '#lib/outbox/files.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { createWritingLessons } from '#lib/writingVoice/runtime.ts'
import { WritingVoiceError } from '#lib/writingVoice/types.ts'
import type * as Config from '#shared/config.ts'
import { logger } from '#shared/log.ts'
import { hold } from '../../activity.ts'
import { replyResearch } from './replyContext.ts'

const log = logger('day.replies')

export function serviceReplies(
  config: typeof Config,
  secrets: SecretsProvider,
  gmail: GmailInboxClient,
  queue: ReplyQueue,
  liveChats: LiveChatAccess,
) {
  const replies = createReplyService(queue, {
    store: createWritingLessons(config),
    research: replyResearch(config, gmail, liveChats),
    directory: path.join(config.DIR_STATE, 'needs-response'),
    // A synced notebook must never grant permission to send automatically from a second installation.
    rulesDirectory: path.join(config.DIR_SKY_LOCAL, 'needs-response', hash(config.DIR_STATE)),
    permissions: new SendPermissions(config.DIR_STATE),
    secrets,
    fresh: async (entry, signal) => {
      const target = entry.target
      if (target?.medium === 'Email') {
        const messages = await gmail.getThread(target.account, target.thread, 'metadata')
        const latest = messages.findLast((m) => !m.labelIds.includes('DRAFT'))
        return !!latest && latest.id === entry.context?.latestId
      }
      if (target?.medium === 'Slack' && entry.kind === 'dm' && entry.context?.latestId === entry.context?.messageId) {
        const link = parseSlackPermalink(target.permalink ?? target.link)
        if (!link) return false
        const credentials = await slackConnection.credentials(link.origin)
        const result = await requestSlackApi(
          credentials,
          'conversations.history',
          { channel: link.channelId, limit: 1 },
          signal,
        )
        if (!Array.isArray(result.messages) || result.messages[0]?.ts !== link.rootTs) return false
        const latest = result.messages[0]?.latest_reply
        return (latest ?? link.rootTs) === link.messageTs
      }
      return true
    },
  })
  // Do not hold up scanning, day recovery or a manual refresh while Ghostwriter works.
  let active = false
  return {
    ...replies,
    afterScan: async () => {
      if (active || !(await replies.delegating())) return
      active = true
      const release = hold('delegated replies')
      void replies
        .afterScan()
        .catch(() => log.warn('Delegated replies paused. Review waiting requests in Today.'))
        .finally(() => {
          active = false
          release()
        })
    },
  }
}

const ReplyRequest = z.strictObject({
  id: z.string().min(1).max(4096),
  version: z.string().min(1).max(512),
  command: ReplyCommand,
})
export function registerReplies(app: Hono, replies: ReplyService, checkSameOrigin: (req: Request) => string | null) {
  const route = '/needs-response'
  app.get(route + '/activity', async (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      return c.json(await replies.activity(c.req.query('key')))
    } catch {
      return c.json({ error: 'Could not read today’s response activity. Close this view and try again.' }, 503)
    }
  })
  app.get(route + '/delegation', async (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      return c.json(await replies.settings())
    } catch {
      return c.json({ error: 'Could not read the delegation settings. Try again.' }, 503)
    }
  })
  for (const action of ['reply', 'delegation']) {
    app.post(route + '/' + action, bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
      c.header('Cache-Control', 'no-store')
      const blocked = checkSameOrigin(c.req.raw)
      if (blocked) return c.json({ error: blocked }, 403)
      if (!c.req.header('Content-Type')?.startsWith('application/json'))
        return c.json({ error: 'Expected a JSON request.' }, 400)
      const body: unknown = await c.req.json().catch(() => null)
      try {
        if (action === 'delegation') {
          const result = RuleChange.safeParse(body)
          if (!result.success) return c.json({ error: 'Check your delegation settings and try again.' }, 400)
          return c.json(await replies.settings(result.data))
        }
        const result = ReplyRequest.safeParse(body)
        if (!result.success) return c.json({ error: 'Check the reply and try again. No changes were made.' }, 400)
        const { id, version, command } = result.data
        const release = hold(command.action === 'send' ? 'message send' : 'response draft')
        try {
          return c.json(await replies.run(id, version, command, c.req.raw.signal))
        } finally {
          release()
        }
      } catch (error) {
        if (error instanceof SendError) return c.json({ error: error.message, uncertain: error.uncertain }, 409)
        if (error instanceof WritingVoiceError) return c.json({ error: error.message }, error.status)
        if (
          body &&
          typeof body === 'object' &&
          'command' in body &&
          (body.command as { action?: string } | null)?.action === 'send'
        )
          return c.json(
            { error: 'Delivery is unconfirmed. Check the original conversation before trying again.', uncertain: true },
            503,
          )
        return c.json(
          {
            error:
              action === 'reply'
                ? 'Sky couldn’t complete this step. Check the connection or try again. Nothing was sent.'
                : 'Could not save your delegation settings. Reopen them and try again.',
          },
          503,
        )
      }
    })
  }
}
