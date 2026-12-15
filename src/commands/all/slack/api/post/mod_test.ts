import { spyOn } from 'bun:test'
import { WebClient } from '@slack/web-api'
import { withDayNotebook } from '#commands/all/day/_testNotebook.ts'
import { SendPermissions } from '#lib/messaging/permissions.ts'
import { assert, test } from '#test'
import SlackPostTask from './mod.ts'

test('slack:api:post defaults to the verified self DM with sending to others off', async () => {
  await withDayNotebook(async (notebook) => {
    const sender = { provider: 'slack', workspace: 'https://atlas.slack.com', userId: 'U0SELF0001' } as const
    const permissions = new SendPermissions(notebook.context.config.DIR_STATE)
    const opened: unknown[] = []
    const posts: unknown[] = []
    let recipient: string = sender.userId
    const api = spyOn(WebClient.prototype, 'apiCall').mockImplementation(async (method, params) => {
      switch (method) {
        case 'auth.test':
          return { ok: true, user_id: sender.userId, url: sender.workspace }
        case 'conversations.open':
          opened.push(params?.users)
          return { ok: true, channel: { id: 'D0SELF0001' } }
        case 'conversations.info':
          return { ok: true, channel: { id: params?.channel, is_im: true, user: recipient } }
        case 'chat.postMessage':
          posts.push(params?.channel)
          return { ok: true, ts: '1739447467.000123', channel: params?.channel }
        default:
          throw new Error('Unexpected Slack call')
      }
    })
    const post = (channel?: string) =>
      new SlackPostTask().run({ ...notebook, args: { token: 'mock', message: 'Atlas note', channel } })
    try {
      const self = await post()
      recipient = 'U0JANE0001'
      const mismatch = await post()
      const blocked = await post('C0ATLAS001')
      assert({
        given: 'Slack returns only a DM ID, followed by a mismatched recipient and an explicit channel',
        should: 'check the DM recipient and leave sending to others off',
        actual: [self.ok, mismatch.ok, blocked.ok, opened, posts, await permissions.enabled(sender)],
        expected: [true, false, false, [sender.userId, sender.userId], ['D0SELF0001'], false],
      })
      await permissions.set(sender, true)
      const allowed = await post('C0ATLAS001')
      notebook.context.env.AGENT_SLACK_SAFE_MODE = '1'
      const paused = await post()
      assert({
        given: 'the owner enables posting to others and then starts safe mode',
        should: 'allow the channel while enabled and block even Self during safe mode',
        actual: [allowed.ok, paused.ok, opened.length, posts],
        expected: [true, false, 2, ['D0SELF0001', 'C0ATLAS001']],
      })
    } finally {
      api.mockRestore()
    }
  })
})
