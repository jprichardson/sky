import { spyOn } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { getAIChatToolOptions } from '#commands/lib/AIChatTool.ts'
import { runToolCommand } from '#commands/lib/chat/notebookTools.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { assert, test } from '#test'
import { slackConnection } from '../lib/agentSlack.ts'
import { writeRoster } from '../pull/lib/roster.ts'
import SlackReadChannel from './channel.ts'
import type { SlackConversationResult } from './lib/common.ts'
import { parseChannelInput } from './lib/targets.ts'

const workspace = 'https://atlas.slack.com'
const channelId = 'C0ATLAS0001'
const otherChannelId = 'C0ATLAS0002'

async function withChannelSlack(
  options: {
    roster?: Array<{ id: string; name: string }>
    respond: (method: string, body: URLSearchParams, signal: AbortSignal) => Response | Promise<Response>
  },
  run: (scope: {
    call: (input: Record<string, unknown>, signal?: AbortSignal) => ReturnType<typeof runToolCommand>
    requests: { method: string; body: URLSearchParams }[]
    failures: () => string[]
  }) => Promise<void>,
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-slack-read-channel-'))
  const rosterPath = path.join(dir, 'channels.yaml')
  if (options.roster) {
    await writeRoster(rosterPath, { channels: options.roster, runs: [] })
  }
  const testConfig = {
    ...config,
    FILE_STATE_SLACK_CHANNELS: rosterPath,
    SLACK_WORKSPACE: workspace,
  }
  const tasks = new CommandService(CommandContext.test(testConfig))
  const command = spyOn(CommandService.prototype, 'get').mockResolvedValue(SlackReadChannel)
  const creds = spyOn(slackConnection, 'credentials').mockResolvedValue({
    workspace,
    token: 'mock-slack-token',
    cookie: 'mock-slack-cookie',
  })
  const failure = spyOn(slackConnection, 'reportFailure').mockResolvedValue(undefined)
  const requests: { method: string; body: URLSearchParams }[] = []
  const fetchSlack = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.origin !== workspace || init?.method !== 'POST' || !(init.body instanceof URLSearchParams) || !init.signal)
      throw new Error(`Unexpected Slack request: ${url.href}`)
    const method = url.pathname.slice('/api/'.length)
    requests.push({ method, body: init.body })
    return options.respond(method, init.body, init.signal)
  }) as typeof fetch)
  const entry = {
    commandName: SlackReadChannel.description.name!,
    toolName: 'slack_read_channel',
    needsApproval: getAIChatToolOptions(SlackReadChannel)?.needsApproval,
  }
  try {
    await run({
      call: (input, signal) => runToolCommand(tasks, entry, input, { signal }),
      requests,
      failures: () => failure.mock.calls.map(([, reason]) => reason),
    })
  } finally {
    fetchSlack.mockRestore()
    failure.mockRestore()
    creds.mockRestore()
    command.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
}

test('parseChannelInput recognizes channel URLs, message links, IDs, and #names', () => {
  assert({
    given: 'channel URLs, app links, deeplinks, bare IDs, names, and a non-Slack URL',
    should: 'parse valid channel targets and reject non-Slack URLs',
    actual: [
      parseChannelInput(`https://atlas.slack.com/archives/${channelId}`),
      parseChannelInput(`https://atlas.slack.com/archives/${channelId}/p1700000000000100`),
      parseChannelInput(`https://app.slack.com/client/T0ATLAS0001/${channelId}`),
      parseChannelInput(`slack://channel?team=T0ATLAS0001&id=${channelId}`),
      parseChannelInput(channelId),
      parseChannelInput('#atlas-eng'),
      parseChannelInput('atlas-eng'),
      parseChannelInput(`https://example.com/archives/${channelId}`),
    ],
    expected: [
      { kind: 'id', channelId, workspace },
      { kind: 'id', channelId, workspace },
      { kind: 'id', channelId, workspace: 'T0ATLAS0001' },
      { kind: 'id', channelId, workspace: 'T0ATLAS0001' },
      { kind: 'id', channelId },
      { kind: 'name', name: 'atlas-eng' },
      { kind: 'name', name: 'atlas-eng' },
      undefined,
    ],
  })
})

test('slack_read_channel defaults to 5 most recent messages with inline thread replies and skips housekeeping', async () => {
  const historyRows = [
    { ts: '1700000007.000000', text: 'Posted modified update for <@U0JOHN0001>.', user: 'U0JANE0001' },
    { ts: '1700000006.000000', subtype: 'channel_join', text: 'joined', user: 'U0JOHN0001' },
    { ts: '1700000005.000000', text: 'Message five', user: 'U0JOHN0001', reply_count: 2 },
    { ts: '1700000004.000000', text: 'Message four', user: 'U0JANE0001' },
    { ts: '1700000003.000000', text: 'Message three', user: 'U0JOHN0001' },
    { ts: '1700000002.000000', text: 'Message two', user: 'U0JANE0001' },
    { ts: '1700000001.000000', text: 'Message one (older)', user: 'U0JOHN0001' },
  ]
  const threadRows = [
    { ts: '1700000005.000000', text: 'Message five', user: 'U0JOHN0001' },
    { ts: '1700000005.000100', thread_ts: '1700000005.000000', text: 'First reply', user: 'U0JANE0001' },
    { ts: '1700000005.000200', thread_ts: '1700000005.000000', text: 'Second reply', user: 'U0JOHN0001' },
  ]
  await withChannelSlack(
    {
      roster: [{ id: channelId, name: 'atlas-eng' }],
      respond(method, body) {
        if (method === 'conversations.history')
          return Response.json({ ok: true, messages: historyRows, has_more: false })
        if (method === 'conversations.replies')
          return Response.json({ ok: true, messages: threadRows, has_more: false })
        if (method === 'users.info') {
          const name = body.get('user') === 'U0JANE0001' ? 'Jane Doe' : 'John Roe'
          return Response.json({ ok: true, user: { id: body.get('user'), profile: { real_name: name } } })
        }
        throw new Error(`Unexpected method ${method}`)
      },
    },
    async ({ call, requests }) => {
      const result = (await call({ channel: '#atlas-eng' })) as unknown as SlackConversationResult & {
        success: boolean
      }
      const threaded = result.messages.find((m) => m.ts === '1700000005.000000')
      const noThreads = (await call({
        channel: '#atlas-eng',
        limit: 2,
        threads: false,
      })) as unknown as SlackConversationResult & { success: boolean }

      assert({
        given: 'a channel with 6 real messages, 1 join event, and a 2-reply thread',
        should:
          'return 5 newest messages in chronological order with inline replies by default, and allow threads=false',
        actual: {
          success: [result.success, noThreads.success],
          readOnly: getAIChatToolOptions(SlackReadChannel)?.needsApproval === false,
          channelName: result.channelName,
          texts: result.messages.map((m) => [m.author, m.text]),
          replies: threaded?.replies?.map((r) => [r.author, r.text]),
          repliesComplete: threaded?.repliesComplete,
          complete: result.complete,
          next: result.next,
          noThreadsCount: noThreads.messages.length,
          noThreadsReplies: noThreads.messages.find((m) => m.ts === '1700000005.000000')?.replies,
          noThreadsReplyCount: noThreads.messages.find((m) => m.ts === '1700000005.000000')?.replyCount,
          bootCalled: requests.some((r) => r.method === 'client.userBoot'),
        },
        expected: {
          success: [true, true],
          readOnly: true,
          channelName: 'atlas-eng',
          texts: [
            ['Jane Doe', 'Message two'],
            ['John Roe', 'Message three'],
            ['Jane Doe', 'Message four'],
            ['John Roe', 'Message five'],
            ['Jane Doe', 'Posted modified update for @John Roe.'],
          ],
          replies: [
            ['Jane Doe', 'First reply'],
            ['John Roe', 'Second reply'],
          ],
          repliesComplete: true,
          complete: false,
          next: { channel: channelId, workspace, before: '1700000002.000000', limit: 5 },
          noThreadsCount: 2,
          noThreadsReplies: undefined,
          noThreadsReplyCount: 2,
          bootCalled: false,
        },
      })
    },
  )
})

test('slack_read_channel resolves channel names via client.userBoot, returns close matches, and falls back to users.conversations', async () => {
  await withChannelSlack(
    {
      respond(method) {
        if (method === 'client.userBoot') {
          return Response.json({
            ok: true,
            channels: [
              { id: channelId, name: 'atlas-eng', is_channel: true },
              { id: otherChannelId, name: 'atlas-ops', is_channel: true },
            ],
          })
        }
        if (method === 'conversations.history') {
          return Response.json({
            ok: true,
            messages: [{ ts: '1700000010.000000', text: 'Latest from ops', user: 'U0JANE0001' }],
          })
        }
        if (method === 'users.info') return Response.json({ ok: true, user: { profile: { real_name: 'Jane Doe' } } })
        throw new Error(`Unexpected method ${method}`)
      },
    },
    async ({ call }) => {
      const exact = (await call({ channel: 'atlas-ops' })) as unknown as SlackConversationResult & { success: boolean }
      const ambiguous = await call({ channel: 'atlas' })
      assert({
        given: 'an uncached workspace with two similarly named channels',
        should: 'resolve exact matches via client.userBoot and return suggestions with IDs for near matches',
        actual: {
          exactSuccess: exact.success,
          exactChannel: [exact.channelId, exact.channelName],
          exactText: exact.messages[0]?.text,
          ambiguousOk: ambiguous.success,
          ambiguousMentionsBoth:
            String(ambiguous.error).includes(`#atlas-eng (${channelId})`) &&
            String(ambiguous.error).includes(`#atlas-ops (${otherChannelId})`),
        },
        expected: {
          exactSuccess: true,
          exactChannel: [otherChannelId, 'atlas-ops'],
          exactText: 'Latest from ops',
          ambiguousOk: false,
          ambiguousMentionsBoth: true,
        },
      })
    },
  )

  await withChannelSlack(
    {
      respond(method) {
        if (method === 'client.userBoot') return Response.json({ ok: false, error: 'not_allowed_token_type' })
        if (method === 'users.conversations') {
          return Response.json({
            ok: true,
            channels: [{ id: channelId, name: 'atlas-eng' }],
          })
        }
        if (method === 'conversations.history') {
          return Response.json({ ok: true, messages: [{ ts: '1700000011.000000', text: 'OAuth fallback ok' }] })
        }
        throw new Error(`Unexpected method ${method}`)
      },
    },
    async ({ call }) => {
      const result = (await call({ channel: 'atlas-eng' })) as unknown as SlackConversationResult & { success: boolean }
      assert({
        given: 'a standard OAuth token where client.userBoot is disallowed',
        should: 'fall back to users.conversations and read the channel',
        actual: [result.success, result.channelId, result.messages[0]?.text],
        expected: [true, channelId, 'OAuth fallback ok'],
      })
    },
  )
})

test('slack_read_channel keeps newer threads intact when one thread exceeds the page budget', async () => {
  const hugeReply1 = {
    ts: '1700000001.000100',
    thread_ts: '1700000001.000000',
    text: 'Long detail. '.repeat(2500),
    user: 'U0JANE0001',
  }
  const hugeReply2 = {
    ts: '1700000001.000200',
    thread_ts: '1700000001.000000',
    text: 'More detail. '.repeat(2500),
    user: 'U0JANE0001',
  }
  const shortReply = {
    ts: '1700000002.000100',
    thread_ts: '1700000002.000000',
    text: 'Short confirmation.',
    user: 'U0JOHN0001',
  }

  await withChannelSlack(
    {
      respond(method, body) {
        if (method === 'conversations.history') {
          return Response.json({
            ok: true,
            messages: [
              { ts: '1700000002.000000', text: 'Recent post', user: 'U0JANE0001', reply_count: 1 },
              { ts: '1700000001.000000', text: 'Huge thread post', user: 'U0JANE0001', reply_count: 2 },
            ],
          })
        }
        if (method === 'conversations.replies') {
          const ts = body.get('ts')
          if (ts === '1700000001.000000') {
            return Response.json({
              ok: true,
              messages: [{ ts: '1700000001.000000', text: 'Huge thread post' }, hugeReply1, hugeReply2],
            })
          }
          return Response.json({
            ok: true,
            messages: [{ ts: '1700000002.000000', text: 'Recent post' }, shortReply],
          })
        }
        if (method === 'users.info') return Response.json({ ok: true, user: { profile: { real_name: 'Jane Doe' } } })
        throw new Error(`Unexpected method ${method}`)
      },
    },
    async ({ call }) => {
      const result = (await call({ channel: channelId })) as unknown as SlackConversationResult & { success: boolean }
      const huge = result.messages[0]!
      const recent = result.messages[1]!
      assert({
        given: 'a channel with one oversized thread and one short thread',
        should: 'keep the short thread complete and provide a threadNext cursor for the clipped thread',
        actual: {
          success: result.success,
          recentReplies: recent.replies?.map((r) => r.text),
          recentComplete: recent.repliesComplete,
          hugeRepliesCount: huge.replies?.length,
          hugeComplete: huge.repliesComplete,
          hugeThreadNext: huge.threadNext,
        },
        expected: {
          success: true,
          recentReplies: ['Short confirmation.'],
          recentComplete: true,
          hugeRepliesCount: 1,
          hugeComplete: false,
          hugeThreadNext: {
            thread: `message-slack-${channelId}-1700000001-000000`,
            workspace,
            after: hugeReply1.ts,
          },
        },
      })
    },
  )
})

test('slack_read_channel validates limits and handles permissions and aborts cleanly', async () => {
  const abort = new AbortController()
  let abortNow = false
  await withChannelSlack(
    {
      respond(_method, _body, signal) {
        if (!abortNow) return Response.json({ ok: false, error: 'not_in_channel' })
        abort.abort()
        signal.throwIfAborted()
        throw new Error('Abort did not reach Slack')
      },
    },
    async ({ call, failures }) => {
      const badLimit = await call({ channel: channelId, limit: 0 })
      const tooHigh = await call({ channel: channelId, limit: 51 })
      const denied = await call({ channel: channelId })
      abortNow = true
      const stopped = await call({ channel: channelId }, abort.signal)
      assert({
        given: 'invalid limits, an inaccessible private channel, and an aborted request',
        should: 'reject bad limits, explain permissions, honor Stop, and leave connection state clean',
        actual: {
          badLimit: badLimit.success === false && String(badLimit.error).includes('between 1 and 50'),
          tooHigh: tooHigh.success === false && String(tooHigh.error).includes('between 1 and 50'),
          denied: denied.success === false && String(denied.error).includes('lacks permission'),
          stopped: stopped.error,
          failures: failures(),
        },
        expected: {
          badLimit: true,
          tooHigh: true,
          denied: true,
          stopped: 'Slack read stopped.',
          failures: [],
        },
      })
    },
  )
})

test('slack_read_channel surfaces Block Kit image attachments in roots and replies without raw-block budget bloat', async () => {
  const root = {
    ts: '1700000100.000000',
    text: '.',
    bot_profile: { name: 'Atlas Charts' },
    reply_count: 1,
    blocks: [
      {
        type: 'image',
        slack_file: { id: 'F0CHART0001' },
        image_url: 'https://files.slack.com/files-pri/T0ATLAS0001-F0CHART0001/daily-1.png',
        alt_text: 'Image',
        image_width: 1920,
        image_height: 3600,
        image_bytes: 320000,
      },
      {
        type: 'image',
        slack_file: { id: 'F0CHART0002' },
        image_url: 'https://files.slack.com/files-pri/T0ATLAS0001-F0CHART0002/daily-2.png',
        title: { type: 'plain_text', text: 'Active Users' },
        alt_text: 'Active Users',
        image_bytes: 180000,
      },
      // Large non-image rich_text block must not push subsequent messages out of PAGE_CHARS.
      {
        type: 'rich_text',
        elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'x'.repeat(55_000) }] }],
      },
    ],
  }
  const older = { ts: '1700000090.000000', text: 'Earlier note', user: 'U0JANE0001' }
  const reply = {
    ts: '1700000105.000000',
    thread_ts: root.ts,
    text: '.',
    bot_profile: { name: 'Atlas Charts' },
    blocks: [
      {
        type: 'image',
        slack_file: { id: 'F0CHART0003' },
        image_url: 'https://files.slack.com/files-pri/T0ATLAS0001-F0CHART0003/weekly.png',
        title: { type: 'plain_text', text: 'Weekly Activations' },
        alt_text: 'Weekly Activations',
        image_bytes: 64000,
      },
    ],
  }

  await withChannelSlack(
    {
      roster: [{ id: channelId, name: 'atlas-charts' }],
      respond(method) {
        if (method === 'conversations.history')
          return Response.json({ ok: true, messages: [root, older], has_more: false })
        if (method === 'conversations.replies')
          return Response.json({ ok: true, messages: [root, reply], has_more: false })
        if (method === 'users.info')
          return Response.json({ ok: true, user: { id: 'U0JANE0001', profile: { real_name: 'Jane Doe' } } })
        throw new Error(`Unexpected method ${method}`)
      },
    },
    async ({ call }) => {
      const result = (await call({ channel: '#atlas-charts', limit: 2 })) as unknown as SlackConversationResult & {
        success: boolean
      }
      const chartRoot = result.messages.find((m) => m.ts === root.ts)
      assert({
        given: 'a bot posting dot-only messages with Block Kit images and a huge non-image block',
        should: 'keep older messages in budget and return ready-to-use read_image inputs on root and reply attachments',
        actual: {
          success: result.success,
          count: result.messages.length,
          rootAttachments: chartRoot?.attachments,
          replyAttachments: chartRoot?.replies?.[0]?.attachments,
        },
        expected: {
          success: true,
          count: 2,
          rootAttachments: [
            {
              id: 'F0CHART0001',
              name: 'daily-1.png',
              mediaType: 'image/png',
              bytes: 320000,
              width: 1920,
              height: 3600,
              link: 'https://files.slack.com/files-pri/T0ATLAS0001-F0CHART0001/daily-1.png',
              read_image: { slackFile: 'F0CHART0001', workspace },
            },
            {
              id: 'F0CHART0002',
              name: 'daily-2.png',
              title: 'Active Users',
              mediaType: 'image/png',
              bytes: 180000,
              link: 'https://files.slack.com/files-pri/T0ATLAS0001-F0CHART0002/daily-2.png',
              read_image: { slackFile: 'F0CHART0002', workspace },
            },
          ],
          replyAttachments: [
            {
              id: 'F0CHART0003',
              name: 'weekly.png',
              title: 'Weekly Activations',
              mediaType: 'image/png',
              bytes: 64000,
              link: 'https://files.slack.com/files-pri/T0ATLAS0001-F0CHART0003/weekly.png',
              read_image: { slackFile: 'F0CHART0003', workspace },
            },
          ],
        },
      })
    },
  )
})
