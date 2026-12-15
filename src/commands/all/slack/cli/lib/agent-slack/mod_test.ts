import { readTextFileSync } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { parseAuthTest, parseWhoami } from './auth.ts'
import collectChannelIds from './collectChannelIds.ts'
import collectSubteamIds from './collectSubteamIds.ts'
import collectUserIds from './collectUserIds.ts'
import { identifyAgentSlackFiles } from './files.ts'
import messageFixture from './fixtures/agent-slack-message-get-connect-dm.json' with { type: 'json' }
import parseLaterList from './parseLaterList.ts'

test('identifyAgentSlackFiles recovers documented provider IDs at the wire boundary', () => {
  assert({
    given: 'provider IDs, current download names, an error receipt, and an arbitrary filename',
    should: 'preserve or recover only documented provider identities',
    actual: identifyAgentSlackFiles([
      { id: 'F0SOURCE', path: '/tmp/arbitrary.pdf' },
      { path: '/tmp/slack-downloads/F0ATLAS.pdf' },
      { path: '/tmp/slack-downloads/F0FAILED.download-error.txt', error: 'Unavailable' },
      { path: '/tmp/photo.png' },
    ])?.map((file) => file.id),
    expected: ['F0SOURCE', 'F0ATLAS', 'F0FAILED', undefined],
  })
})

test('mention collectors extract and deduplicate user, channel, and subteam IDs', () => {
  assert({
    given: 'messages with authors, @mentions, W-prefixed Grid IDs, channel/subteam mentions, and empty messages',
    should: 'extract each ID kind cleanly without cross-bleeding or duplicates',
    actual: {
      fixtureAuthor: collectUserIds([messageFixture.message]),
      users: collectUserIds([
        { author: { user_id: 'U0123LOCALX' }, content: 'cc @U0123LOCALX @U0456CONNEX @W0123GRIDXY' },
        { author: { user_id: 'U0456CONNEX' } },
        {},
      ]).sort(),
      channels: collectChannelIds([
        { content: 'is <#C0123ATLASX> or <#C0123ATLASX|atlas-team> and <#C0456ORIONX>?' },
        { content: 'hey @U0123ABCDEF' },
        {},
      ]).sort(),
      subteams: collectSubteamIds([
        { content: 'cc <!subteam^S0123TEAMAB> and <!subteam^S0456TEAMCD|@atlas-core>' },
        { content: '<!subteam^S0123TEAMAB> @U0123ABCDEF <#C0123ATLASX> @here' },
        {},
      ]).sort(),
    },
    expected: {
      fixtureAuthor: ['U0123LOCALX'],
      users: ['U0123LOCALX', 'U0456CONNEX', 'W0123GRIDXY'],
      channels: ['C0123ATLASX', 'C0456ORIONX'],
      subteams: ['S0123TEAMAB', 'S0456TEAMCD'],
    },
  })
})

test('parseLaterList reads fixture items, split counts, to-do fields, and rejects malformed payloads', () => {
  const fixturePath = new URL('./fixtures/agent-slack-later-list.json', import.meta.url).pathname
  const fromFixture = parseLaterList(readTextFileSync(fixturePath))
  const split = parseLaterList(
    JSON.stringify({
      counts: { in_progress: 162, saved: 69, todo: 93, overdue: 2, total: 3853 },
      items: [{ channel_id: 'C0ATLAS', ts: '1.1', item_type: 'message', todo_state: 'to_do', date_due: 500 }],
    }),
  )
  assert({
    given: 'the later-list fixture, split counts, and malformed inputs',
    should: 'parse valid items/counts, drop incomplete items, and return null on invalid JSON/shapes',
    actual: {
      fixture: [
        fromFixture?.items.length,
        fromFixture?.items[0].channel_name,
        fromFixture?.items[0].message?.thread_ts,
        fromFixture?.counts.in_progress,
        fromFixture?.items[1].date_saved,
      ],
      split: [split?.counts, split?.items[0]?.todo_state, split?.items[0]?.date_due],
      malformed: [
        parseLaterList('nope'),
        parseLaterList('[]'),
        parseLaterList('{"items":[{"ts":"1.2"}]}')?.items.length,
      ],
    },
    expected: {
      fixture: [2, 'atlas-rollout', '1699990000.000050', 2, 1700259200],
      split: [{ in_progress: 162, saved: 69, todo: 93, overdue: 2, total: 3853 }, 'to_do', 500],
      malformed: [null, null, 0],
    },
  })
})

test('parseAuthTest and parseWhoami parse valid credentials, errors, and workspace lists', () => {
  const okJson = JSON.stringify({
    ok: true,
    url: 'https://atlas.slack.com/',
    team: 'Atlas Corp',
    user: 'jane',
    team_id: 'T01234567',
    user_id: 'U01234567',
  })
  const whoamiJson = JSON.stringify({
    version: 1,
    updated_at: '2026-01-01T00:00:00.000Z',
    default_workspace_url: 'https://atlas.slack.com',
    workspaces: [
      { workspace_url: 'https://atlas.slack.com', workspace_name: 'Atlas Corp', auth_type: 'browser' },
      { workspace_url: 'https://atlas-guilds.slack.com', workspace_name: 'Atlas Guilds', auth_type: 'browser' },
    ],
  })
  assert({
    given: 'auth test outputs and whoami outputs spanning valid, error, partial, and garbage payloads',
    should: 'extract structured auth/workspace data or clear error states',
    actual: {
      auth: [
        parseAuthTest(okJson, ''),
        parseAuthTest('invalid_auth\n', ''),
        parseAuthTest('', 'no workspaces configured\n'),
        parseAuthTest('{"ok": false, "error": "invalid_auth"}', ''),
        parseAuthTest('', ''),
      ],
      whoami: [
        parseWhoami(whoamiJson),
        parseWhoami('{"workspaces": [{"workspace_url": "https://atlas.slack.com"}]}'),
        parseWhoami('command not found'),
      ],
    },
    expected: {
      auth: [
        { ok: true, url: 'https://atlas.slack.com/', team: 'Atlas Corp', user: 'jane', userId: 'U01234567' },
        { ok: false, error: 'invalid_auth' },
        { ok: false, error: 'no workspaces configured' },
        { ok: false, error: 'invalid_auth' },
        { ok: false, error: 'unknown_error' },
      ],
      whoami: [
        {
          defaultWorkspaceUrl: 'https://atlas.slack.com',
          workspaceUrls: ['https://atlas.slack.com', 'https://atlas-guilds.slack.com'],
        },
        { defaultWorkspaceUrl: undefined, workspaceUrls: ['https://atlas.slack.com'] },
        undefined,
      ],
    },
  })
})
