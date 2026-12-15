import { assert, test } from '#test'
import { agentSlackEnv } from './agentSlack.ts'
import { slackProfileName } from './authStatus.ts'
import formatSlackTimestamp from './formatSlackTimestamp.ts'
import mapLimit from './mapLimit.ts'
import { mpdmMemberHandles } from './mpdmMembers.ts'
import parseChannelTarget from './parseChannelTarget.ts'
import { looksLikeConversationId, pickChannelByName } from './resolveChannelName.ts'

test('mapLimit preserves input order and bounds concurrency without timers', async () => {
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const orderRun = mapLimit([0, 1, 2], 2, async (idx) => {
    await gates[idx].promise
    return idx * 10
  })
  // Complete item 1 before item 0, then release item 2.
  gates[1].resolve()
  gates[0].resolve()
  gates[2].resolve()
  const ordered = await orderRun

  let running = 0
  let peak = 0
  await mapLimit([1, 2, 3, 4, 5, 6], 2, async () => {
    running++
    peak = Math.max(peak, running)
    await Promise.resolve()
    running--
  })
  assert({
    given: 'out-of-order completions and six tasks with concurrency limit 2',
    should: 'preserve input order and never exceed the concurrency limit',
    actual: [ordered, peak <= 2],
    expected: [[0, 10, 20], true],
  })
})

test('mpdmMemberHandles parses group-DM slugs and rejects regular channels', () => {
  assert({
    given: 'mpdm slugs with/without # and non-mpdm names',
    should: 'extract member handles or return empty array',
    actual: [
      mpdmMemberHandles('mpdm-alice--bob.smith--carol-1'),
      mpdmMemberHandles('#mpdm-alice--bob-12'),
      mpdmMemberHandles('atlas-rollout'),
      mpdmMemberHandles(undefined),
    ],
    expected: [['alice', 'bob.smith', 'carol'], ['alice', 'bob'], [], []],
  })
})

test('formatSlackTimestamp formats UTC and named timezones and falls back on non-numeric input', () => {
  assert({
    given: 'valid Slack epoch strings in UTC/America/Chicago and a non-numeric string',
    should: 'format in the requested zone or return the raw string',
    actual: [
      formatSlackTimestamp('1700000000.000000', 'UTC'),
      formatSlackTimestamp('1700000000.000000', 'America/Chicago'),
      formatSlackTimestamp('not-a-number', 'UTC'),
    ],
    expected: ['2023-11-14 22:13', '2023-11-14 16:13', 'not-a-number'],
  })
})

test('parseChannelTarget reads archive URLs, channel names, and IDs and rejects non-targets', () => {
  assert({
    given: 'archive URLs, message URLs, #names, bare IDs, and non-channel strings',
    should: 'parse structured targets or return undefined',
    actual: [
      parseChannelTarget('https://atlas.slack.com/archives/C0ATLAS0001'),
      parseChannelTarget('https://atlas.enterprise.slack.com/archives/C0ATLAS0001/p1750000000000100')?.channelId,
      parseChannelTarget('#releases'),
      parseChannelTarget('C0ATLAS0001'),
      parseChannelTarget('G0ATLAS0001'),
      parseChannelTarget('releases please'),
      parseChannelTarget('https://atlas.slack.com/client/T0ATLAS/C0ATLAS0001'),
    ],
    expected: [
      { channelId: 'C0ATLAS0001', workspaceUrl: 'https://atlas.slack.com' },
      'C0ATLAS0001',
      { channelName: 'releases' },
      { channelId: 'C0ATLAS0001' },
      { channelId: 'G0ATLAS0001' },
      undefined,
      undefined,
    ],
  })
})

test('agentSlackEnv supplies unattended defaults and lets process.env override', () => {
  const timeoutKey = 'AGENT_SLACK_COMMAND_TIMEOUT_MS'
  const rateKey = 'AGENT_SLACK_RATE_LIMIT_MAX_WAIT_MS'
  const savedTimeout = process.env[timeoutKey]
  const savedRate = process.env[rateKey]
  try {
    delete process.env[timeoutKey]
    delete process.env[rateKey]
    const defaults = agentSlackEnv()
    process.env[timeoutKey] = '5000'
    const overridden = agentSlackEnv()
    assert({
      given: 'unset env vars vs an explicit timeout override',
      should: 'apply unattended defaults and honor environment overrides',
      actual: [defaults[timeoutKey], defaults[rateKey], overridden[timeoutKey]],
      expected: ['120000', '30000', '5000'],
    })
  } finally {
    if (savedTimeout === undefined) delete process.env[timeoutKey]
    else process.env[timeoutKey] = savedTimeout
    if (savedRate === undefined) delete process.env[rateKey]
    else process.env[rateKey] = savedRate
  }
})

test('pickChannelByName and looksLikeConversationId resolve exact names, suggest partials, and distinguish IDs', () => {
  const channels = [
    { id: 'C001', name: 'the-scoreboard' },
    { id: 'C002', name: 'scoreboard-alpha' },
    { id: 'C003', name: 'scoreboard-beta' },
    { id: 'C004', name: 'general' },
  ]
  const partial = pickChannelByName(channels, 'scoreboard')
  assert({
    given: 'exact names, partial matches, misses, and ID vs name strings',
    should: 'match uniquely, return suggestions without guessing, and identify conversation IDs',
    actual: {
      exact: [pickChannelByName(channels, 'general'), pickChannelByName(channels, '#General')],
      partial: partial.kind === 'suggestions' ? partial.channels.map((c) => c.name) : partial.kind,
      miss: pickChannelByName(channels, 'quantum-kayak').kind,
      ids: ['C0946EJFPKL', 'U0946EJFPKL', 'scoreboard', '#general'].map(looksLikeConversationId),
    },
    expected: {
      exact: [
        { kind: 'match', channel: { id: 'C004', name: 'general' } },
        { kind: 'match', channel: { id: 'C004', name: 'general' } },
      ],
      partial: ['the-scoreboard', 'scoreboard-alpha', 'scoreboard-beta'],
      miss: 'none',
      ids: [true, true, false, false],
    },
  })
})

test('slackProfileName resolves display/real names for the authenticated user and absorbs lookup errors', async () => {
  const calls: string[][] = []
  const live = await slackProfileName('U01234567', 'https://atlas.slack.com/', async (args) => {
    calls.push(args)
    return {
      success: true,
      stdout: JSON.stringify({ id: 'U01234567', name: 'account-alias', display_name: 'JD', real_name: 'Jane Doe' }),
    }
  })
  const fallbacks = await Promise.all(
    [
      { display_name: ' Jane ', real_name: 'Jane Doe' },
      { display_name: ' ', real_name: ' Jane Doe ' },
      { name: 'account-alias' },
      { id: 'U99999999', display_name: 'Someone Else' },
    ].map((profile) =>
      slackProfileName('U01234567', 'https://atlas.slack.com/', async () => ({
        success: true,
        stdout: JSON.stringify({ id: 'U01234567', ...profile }),
      })),
    ),
  )
  const failures = await Promise.all(
    [
      { success: false, stdout: 'missing_scope' },
      { success: true, stdout: 'not JSON' },
      { success: true, stdout: 'null' },
      null,
    ].map((result) =>
      slackProfileName('U01234567', 'https://atlas.slack.com/', async () => {
        if (!result) throw new Error('Network unavailable')
        return result
      }),
    ),
  )
  assert({
    given: 'valid profiles, fallbacks, mismatched IDs, and lookup failures',
    should: 'use display/real names for the exact user, pass workspace args, and return undefined on failure',
    actual: { live, calls, fallbacks, failures },
    expected: {
      live: 'JD',
      calls: [['user', 'get', 'U01234567', '--workspace', 'https://atlas.slack.com/']],
      fallbacks: ['Jane', 'Jane Doe', undefined, undefined],
      failures: [undefined, undefined, undefined, undefined],
    },
  })
})
