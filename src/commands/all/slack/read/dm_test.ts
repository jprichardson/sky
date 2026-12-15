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
import { writeDmRecord } from '../land/lib/dms.ts'
import { slackConnection } from '../lib/agentSlack.ts'
import { writeRoster } from '../pull/lib/roster.ts'
import SlackReadDm from './dm.ts'
import type { SlackConversationResult } from './lib/common.ts'
import { createSlackMemberSearch } from './lib/memberSearch.ts'
import { parseDmInput, slackSuggestions } from './lib/targets.ts'

const workspace = 'https://atlas.slack.com'
const selfId = 'U0SELF0001'
const selfDmId = 'D0SELF0001'
const janeId = 'U0JANE0001'
const janeDmId = 'D0JANE0001'
const jane2Id = 'U0JANE0002'
const jane2DmId = 'D0JANE0002'
const bobId = 'U0BOB00001'
const carolId = 'U0CAROL001'
const groupSmallId = 'G0GROUP001'
const groupLargeId = 'G0GROUP002'

async function withDmSlack(
  respond: (
    url: URL,
    method: string,
    body: URLSearchParams | Record<string, unknown>,
    signal: AbortSignal,
  ) => Response | Promise<Response>,
  run: (scope: {
    call: (input: Record<string, unknown>, signal?: AbortSignal) => ReturnType<typeof runToolCommand>
    requests: { host: string; method: string }[]
  }) => Promise<void>,
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-slack-read-dm-'))
  const testConfig = {
    ...config,
    DIR_STATE_SLACK_DMS: dir,
    SLACK_WORKSPACE: workspace,
  }
  const tasks = new CommandService(CommandContext.test(testConfig))
  const command = spyOn(CommandService.prototype, 'get').mockResolvedValue(SlackReadDm)
  const creds = spyOn(slackConnection, 'credentials').mockResolvedValue({
    workspace,
    token: 'mock-slack-token',
    cookie: 'mock-slack-cookie',
  })
  const failure = spyOn(slackConnection, 'reportFailure').mockResolvedValue(undefined)
  const requests: { host: string; method: string }[] = []
  const fetchSlack = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    if (!init?.signal || init.method !== 'POST') throw new Error(`Unexpected request: ${url.href}`)
    if (url.origin === workspace && init.body instanceof URLSearchParams) {
      const method = url.pathname.slice('/api/'.length)
      requests.push({ host: url.hostname, method })
      return respond(url, method, init.body, init.signal)
    }
    if (url.hostname === 'edgeapi.slack.com' && typeof init.body === 'string') {
      const method = url.pathname
      requests.push({ host: url.hostname, method })
      return respond(url, method, JSON.parse(init.body) as Record<string, unknown>, init.signal)
    }
    throw new Error(`Unexpected URL: ${url.href}`)
  }) as typeof fetch)
  const entry = {
    commandName: SlackReadDm.description.name!,
    toolName: 'slack_read_dm',
    needsApproval: getAIChatToolOptions(SlackReadDm)?.needsApproval,
  }
  try {
    await run({
      call: (input, signal) => runToolCommand(tasks, entry, input, { signal }),
      requests,
    })
  } finally {
    fetchSlack.mockRestore()
    failure.mockRestore()
    creds.mockRestore()
    command.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
}

test('Slack picker ranks recent conversations and omits group DMs and message content', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-slack-suggestions-'))
  try {
    const file = path.join(dir, 'channels.yaml')
    await writeRoster(file, { channels: [{ id: 'C0ATLAS001', name: 'atlas', cursor: '321.000001' }], runs: [] })
    const dms = path.join(dir, 'dms')
    await writeDmRecord(dms, { id: janeDmId, kind: 'dm', label: 'Jane Doe', cursor: '321.000002', docs: [] })
    await writeDmRecord(dms, { id: groupSmallId, kind: 'group', label: 'Launch team', docs: [] })
    assert({
      given: 'a joined channel, a newer one-to-one conversation and a group conversation',
      should: 'list only supported destinations, newest first',
      actual: await slackSuggestions(undefined, file, dms),
      expected: [
        { id: janeDmId, kind: 'dm', label: 'Jane Doe' },
        { id: 'C0ATLAS001', kind: 'channel', label: '#atlas' },
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Slack autocomplete finds new DM recipients by partial name and handle without opening conversations', async () => {
  const people = [
    { id: janeId, real_name: 'Jane Doe', name: 'jdoe' },
    { id: jane2Id, real_name: 'Jane Doe', name: 'jane', deleted: true },
    { id: bobId, real_name: 'Jane Bot', is_bot: true },
    { id: selfId, real_name: 'Jane Example' },
  ]
  for (const grid of [false, true]) {
    await withDmSlack(
      (_url, method) => {
        if (method === 'auth.test')
          return Response.json({ ok: true, user_id: selfId, enterprise_id: grid ? 'E000001' : undefined })
        if (method === 'users.list') return Response.json({ ok: true, members: people })
        if (method === '/cache/E000001/users/search') return Response.json({ ok: true, results: people })
        throw new Error('Unexpected Slack lookup')
      },
      async ({ requests }) => {
        const search = createSlackMemberSearch()
        const signal = new AbortController().signal
        const expected = [{ id: janeId, kind: 'dm', label: 'Jane Doe', detail: '@jdoe' }]
        assert({
          given: grid ? 'an enterprise directory' : 'a standard workspace',
          should: 'offer active human recipients, exclude self and reuse the workspace list',
          actual: [
            await search('Jan', signal),
            await search('@jdo', signal),
            requests.filter((r) => r.method !== 'auth.test').map((r) => r.method),
          ],
          expected: [
            expected,
            expected,
            grid ? ['/cache/E000001/users/search', '/cache/E000001/users/search'] : ['users.list'],
          ],
        })
      },
    )
  }
})

test('Slack draft recipients prefer exact aliases and keep namesakes separate', async () => {
  const people = [
    { id: bobId, real_name: 'Jane Does', name: 'jdoes' },
    { id: janeId, real_name: 'Jane Doe', name: 'jdoe', profile: { display_name: 'Jane D' } },
    { id: jane2Id, real_name: 'Jane Doe', name: 'jane' },
    { id: selfId, real_name: 'Jane Doe', name: 'self' },
  ]
  for (const grid of [false, true]) {
    await withDmSlack(
      (_url, method) => {
        if (method === 'auth.test')
          return Response.json({ ok: true, user_id: selfId, enterprise_id: grid ? 'E000001' : undefined })
        if (method === 'users.list') return Response.json({ ok: true, members: people })
        if (method === '/cache/E000001/users/search') return Response.json({ ok: true, results: people })
        throw new Error('Unexpected Slack lookup')
      },
      async ({ requests }) => {
        const search = createSlackMemberSearch()
        const lookup = (name: string) => search(name, new AbortController().signal, 'recipient')
        for (const name of ['me', 'Jane and Bob', 'Jane, Bob', 'jane@example.com', '#atlas', janeId, janeDmId])
          await lookup(name)
        const first = { id: janeId, kind: 'dm', label: 'Jane Doe', detail: '@jdoe' }
        assert({
          given: grid ? 'a fuzzy enterprise search' : 'a standard directory with namesakes',
          should: 'skip non-person hints, match aliases exactly and return handles for both people with the same name',
          actual: [
            requests.length,
            await lookup('Jan'),
            await lookup('@jdoe'),
            await lookup('Jane D'),
            await lookup(' JANE  DOE '),
          ],
          expected: [0, [], [first], [first], [first, { id: jane2Id, kind: 'dm', label: 'Jane Doe', detail: '@jane' }]],
        })
      },
    )
  }
})

test('Slack draft recipients match abbreviated profiles before selection', async () => {
  const people = [
    { id: janeId, real_name: 'Jane D', name: 'jane' },
    { id: jane2Id, real_name: 'Jane Daniel', name: 'jdaniel' },
    { id: bobId, real_name: 'Jane Smith', name: 'jsmith' },
    { id: carolId, real_name: 'Jane Doe', deleted: true },
    { id: selfId, real_name: 'Jane Doe' },
    { id: 'U0BOT00001', real_name: 'Jane Doe', is_bot: true },
  ]
  for (const grid of [false, true]) {
    const terms: string[] = []
    await withDmSlack(
      (_url, method, body) => {
        if (method === 'auth.test')
          return Response.json({ ok: true, user_id: selfId, enterprise_id: grid ? 'E000001' : undefined })
        if (method === 'users.list') return Response.json({ ok: true, members: people })
        if (method === '/cache/E000001/users/search' && !(body instanceof URLSearchParams)) {
          const term = String(body.query)
          terms.push(term)
          // The directory misses the full name. Individual queries can return overlapping people.
          return Response.json({ results: term.includes(' ') ? [] : people })
        }
        throw new Error('Unexpected Slack lookup')
      },
      async ({ requests }) => {
        const search = createSlackMemberSearch()
        const lookup = (name: string) => search(name, new AbortController().signal, 'recipient')
        const abbreviated = { id: janeId, kind: 'dm', label: 'Jane D', detail: '@jane', likely: true }
        assert({
          given: grid ? 'no results for the full name on Grid' : 'a directory with an abbreviated profile',
          should: 'return the actual Slack ID and handle, never a raw name or an incompatible surname',
          actual: [
            await lookup('Jane Doe'),
            terms.slice(),
            requests.filter(({ method }) => method === 'auth.test').length,
          ],
          expected: [[abbreviated], grid ? ['jane doe', 'jane', 'doe'] : [], 1],
        })
        assert({
          given: 'a close spelling, another compatible initial, a conflicting surname and a mistyped explicit handle',
          should: 'rank and deduplicate the possible matches, skip weak guesses and leave explicit handles exact',
          actual: [await lookup('Jane Daniels'), await lookup('Jane Walker'), await lookup('@jane.doe')],
          expected: [
            [{ id: jane2Id, kind: 'dm', label: 'Jane Daniel', detail: '@jdaniel', likely: true }, abbreviated],
            [],
            [],
          ],
        })
      },
    )
  }
})

test('parseDmInput parses self, person names, group lists, URLs, and IDs', () => {
  assert({
    given: 'self aliases, single and multiple names, DM URLs, IDs, and a non-Slack URL',
    should: 'classify each DM target accurately',
    actual: [
      parseDmInput('self'),
      parseDmInput('myself'),
      parseDmInput('@Jane Doe'),
      parseDmInput('Alice, Bob, and Carol'),
      parseDmInput('Jane & Bob'),
      parseDmInput(`https://atlas.slack.com/archives/${janeDmId}`),
      parseDmInput(janeDmId),
      parseDmInput(janeId),
      parseDmInput('https://example.com/archives/D01234567'),
    ],
    expected: [
      { kind: 'self' },
      { kind: 'self' },
      { kind: 'names', names: ['Jane Doe'] },
      { kind: 'names', names: ['Alice', 'Bob', 'Carol'] },
      { kind: 'names', names: ['Jane', 'Bob'] },
      { kind: 'id', channelId: janeDmId, workspace },
      { kind: 'id', channelId: janeDmId },
      { kind: 'userId', userId: janeId },
      undefined,
    ],
  })
})

test('slack_read_dm reads self-DM, 1:1 DMs, and group DMs with Enterprise Grid edge name resolution', async () => {
  await withDmSlack(
    (_url, method, body) => {
      if (method === 'client.userBoot') {
        return Response.json({
          ok: true,
          self: { id: selfId },
          team: { enterprise_id: 'E0ATLAS0001' },
          ims: [
            { id: selfDmId, user: selfId, is_im: true },
            { id: janeDmId, user: janeId, is_im: true },
            { id: jane2DmId, user: jane2Id, is_im: true },
          ],
          mpims: [
            { id: groupSmallId, is_mpim: true, members: [selfId, janeId, bobId] },
            { id: groupLargeId, is_mpim: true, members: [selfId, janeId, bobId, carolId] },
          ],
        })
      }
      if (method === '/cache/E0ATLAS0001/users/info') {
        return Response.json({
          results: [
            { id: janeId, real_name: 'Jane Doe', name: 'jdoe' },
            { id: jane2Id, real_name: 'Jane Roe', name: 'jroe' },
            { id: bobId, real_name: 'Bob Smith', name: 'bsmith' },
            { id: carolId, real_name: 'Carol Wu', name: 'cwu' },
          ],
        })
      }
      if (method === 'conversations.history') {
        const ch = (body as URLSearchParams).get('channel')
        if (ch === selfDmId) {
          return Response.json({
            ok: true,
            messages: [{ ts: '1700000010.000000', text: 'Draft note to self', user: selfId }],
          })
        }
        if (ch === janeDmId) {
          return Response.json({
            ok: true,
            messages: [{ ts: '1700000020.000000', text: 'Ready for Friday?', user: janeId, reply_count: 1 }],
          })
        }
        if (ch === groupSmallId) {
          return Response.json({
            ok: true,
            messages: [{ ts: '1700000030.000000', text: 'Small group sync', user: bobId }],
          })
        }
        throw new Error(`Unexpected channel ${ch}`)
      }
      if (method === 'conversations.replies') {
        return Response.json({
          ok: true,
          messages: [
            { ts: '1700000020.000000', text: 'Ready for Friday?', user: janeId },
            { ts: '1700000020.000100', thread_ts: '1700000020.000000', text: 'Yes, all set.', user: selfId },
          ],
        })
      }
      if (method === 'users.info') {
        const uid = (body as URLSearchParams).get('user')
        const names: Record<string, string> = {
          [selfId]: 'Owner',
          [janeId]: 'Jane Doe',
          [bobId]: 'Bob Smith',
        }
        return Response.json({ ok: true, user: { id: uid, real_name: names[uid ?? ''] } })
      }
      throw new Error(`Unexpected method ${method}`)
    },
    async ({ call, requests }) => {
      const selfRes = (await call({ dm: 'self' })) as unknown as SlackConversationResult & { success: boolean }
      const janeExact = (await call({ dm: 'Jane Doe' })) as unknown as SlackConversationResult & { success: boolean }
      const ambiguousJane = await call({ dm: 'Jane' })
      const bobGroupOnly = await call({ dm: 'Bob' })
      const smallGroup = (await call({ dm: 'Jane Doe, Bob' })) as unknown as SlackConversationResult & {
        success: boolean
      }
      const byUserId = (await call({ dm: janeId })) as unknown as SlackConversationResult & { success: boolean }

      assert({
        given: 'a workspace with a self-DM, two Janes in 1:1 DMs, and two group DMs',
        should: 'read self-DM, exact 1:1 DM, exact-sized group DM, user ID, and refuse ambiguous matches with IDs',
        actual: {
          readOnly: getAIChatToolOptions(SlackReadDm)?.needsApproval === false,
          self: [selfRes.success, selfRes.channelId, selfRes.channelName, selfRes.messages[0]?.text],
          janeExact: [
            janeExact.success,
            janeExact.channelId,
            janeExact.messages[0]?.text,
            janeExact.messages[0]?.replies?.map((r) => r.text),
          ],
          ambiguous:
            ambiguousJane.success === false &&
            String(ambiguousJane.error).includes(`DM with Jane Doe (${janeDmId})`) &&
            String(ambiguousJane.error).includes(`DM with Jane Roe (${jane2DmId})`),
          bobGroupOnly:
            bobGroupOnly.success === false &&
            String(bobGroupOnly.error).includes('Group DMs including "Bob"') &&
            String(bobGroupOnly.error).includes(groupSmallId),
          smallGroup: [smallGroup.success, smallGroup.channelId, smallGroup.messages[0]?.text],
          byUserId: [byUserId.success, byUserId.channelId],
          usedEdgeBatch: requests.some((r) => r.host === 'edgeapi.slack.com'),
        },
        expected: {
          readOnly: true,
          self: [true, selfDmId, 'Self-DM', 'Draft note to self'],
          janeExact: [true, janeDmId, 'Ready for Friday?', ['Yes, all set.']],
          ambiguous: true,
          bobGroupOnly: true,
          smallGroup: [true, groupSmallId, 'Small group sync'],
          byUserId: [true, janeDmId],
          usedEdgeBatch: true,
        },
      })
    },
  )
})

test('slack_read_dm falls back to auth.test + users.conversations when client.userBoot is disallowed', async () => {
  await withDmSlack(
    (_url, method, body) => {
      if (method === 'client.userBoot') return Response.json({ ok: false, error: 'not_allowed_token_type' })
      if (method === 'auth.test') return Response.json({ ok: true, user_id: selfId })
      if (method === 'users.conversations') {
        const types = (body as URLSearchParams).get('types')
        if (types === 'im') {
          return Response.json({ ok: true, channels: [{ id: selfDmId, user: selfId }] })
        }
        return Response.json({ ok: true, channels: [] })
      }
      if (method === 'conversations.history') {
        return Response.json({ ok: true, messages: [{ ts: '1700000040.000000', text: 'Self note via OAuth' }] })
      }
      throw new Error(`Unexpected method ${method}`)
    },
    async ({ call }) => {
      const result = (await call({ dm: 'self' })) as unknown as SlackConversationResult & { success: boolean }
      assert({
        given: 'a standard OAuth token where client.userBoot returns not_allowed_token_type',
        should: 'locate the self-DM via auth.test and users.conversations and read its history',
        actual: [result.success, result.channelId, result.messages[0]?.text],
        expected: [true, selfDmId, 'Self note via OAuth'],
      })
    },
  )
})
