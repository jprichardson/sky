import { spyOn } from 'bun:test'
import { assert, test } from '#test'
import { extractUserProfile } from '../read/lib/common.ts'
import { findSlackMentions, reviewSlackMentions, slackComposerText } from './mentions.ts'

const credentials = { workspace: 'https://atlas.slack.com', token: 'test' }
const target = { senderId: 'U0SELF0001', targetId: 'C0ATLAS001' }
const jane = extractUserProfile({ id: 'U0JANE0001', real_name: 'Jane Doe', name: 'j.doe' })!
const alex = extractUserProfile({ id: 'U0ALEX0001', real_name: 'Alexander Lane', name: 'lane' })!
const river = extractUserProfile({ id: 'W0RIVER001', real_name: 'River West', profile: { display_name: 'riv_w' } })!

test('Slack mentions resolve by participant without rewriting the draft or looking outside the group', async () => {
  const prose = '**Plan**\r\n\r\n@Alex, check with @Jane and @riv_w.\r\n\r\n- @j.doe, ask @Alex!'
  const literal = [
    'jane@example.com and https://example.com/@Jane',
    '`@Jane` [@Alex](https://example.com/@Alex) \\@Jane',
    '@channel @here @everyone',
    '```ts',
    '@Jane',
    '```',
  ].join('\n')
  const text = prose + '\r\n\r\n' + literal
  const mentions = await reviewSlackMentions(text, credentials, target, {
    profiles: [alex, river, jane],
    complete: true,
  })
  assert({
    given: 'a nickname, a first name, a display name, a handle, repeated prose and literal occurrences',
    should: 'encode only reviewed names as user IDs, retaining Markdown formatting and literal regions',
    actual: [mentions?.map(({ token }) => token), slackComposerText(text, mentions), findSlackMentions(literal)],
    expected: [
      ['@Alex', '@Jane', '@riv_w', '@j.doe'],
      '*Plan*\n\n<@U0ALEX0001>, check with <@U0JANE0001> and <@W0RIVER001>.\n\n- <@U0JANE0001>, ask <@U0ALEX0001>!\n\n' +
        literal
          .replace('[@Alex](https://example.com/@Alex)', '<https://example.com/@Alex|@Alex>')
          .replace('@channel @here @everyone', '`@channel` `@here` `@everyone`'),
      [],
    ],
  })
})

test('Slack consumes complete names per occurrence before grouping repeated mentions', async () => {
  const other = extractUserProfile({ id: 'U0JANE0002', real_name: 'Jane Doe-Smith', name: 'jsmith' })!
  const prose = '**@Jane Doe** and @Jane Doe-Smith, ask @Alex Lane.\r\n\r\n@Jane Doe, thanks. @Jane replied.'
  const mentions = await reviewSlackMentions(prose, credentials, target, {
    profiles: [other, jane, alex],
    complete: true,
  })
  assert({
    given: 'two people with the same first name, a repeated full name, a nickname and an ambiguous first name',
    should: 'use the full name to distinguish them and leave the bare first name open',
    actual: mentions?.map(({ token, offsets, selected }) => [
      token,
      offsets.length,
      selected && selected !== 'text' && selected.id,
    ]),
    expected: [
      ['@Jane Doe', 2, jane.id],
      ['@Jane Doe-Smith', 1, other.id],
      ['@Alex Lane', 1, alex.id],
      ['@Jane', 1, undefined],
    ],
  })
  mentions!.at(-1)!.selected = 'text'
  const expected = '<@U0JANE0001> and <@U0JANE0002>, ask <@U0ALEX0001>.\n\n<@U0JANE0001>, thanks. @Jane replied.'
  assert({
    given: 'the same reviewed message for a draft and a send',
    should: 'replace each whole name exactly once and preserve punctuation and plain text',
    actual: [slackComposerText(prose, mentions), slackComposerText(prose, mentions, 'send')],
    expected: [expected, expected],
  })
})

test('Slack only extends mentions through verified name words within the same prose', async () => {
  const profile = extractUserProfile({
    id: 'U0OTHER001',
    real_name: 'Casey de Silva',
    profile: { display_name: 'Casey O’Neil' },
  })!
  const text = '@Casey de Silva, ask @Casey O’Neil! @Jane Does this work? @Jane\nDoe. @Jane `Doe`. @j.doe Doe.'
  const mentions = await reviewSlackMentions(text, credentials, target, { profiles: [profile, jane], complete: true })
  assert({
    given: 'a compound surname, a display name, a longer word, a newline, code and a handle',
    should: 'keep unrelated words and syntax intact',
    actual: slackComposerText(text, mentions, 'send'),
    expected:
      '<@U0OTHER001>, ask <@U0OTHER001>! <@U0JANE0001> Does this work? <@U0JANE0001>\nDoe. <@U0JANE0001> `Doe`. <@U0JANE0001> Doe.',
  })
})

test('Slack never assumes a name is unique when profile data is incomplete', async () => {
  const other = extractUserProfile({ id: 'U0ALEX0002', real_name: 'Alex Vale', name: 'alex' })!
  const ambiguous = await reviewSlackMentions('@Alex', credentials, target, { profiles: [alex, other], complete: true })
  const incomplete = await reviewSlackMentions('@Alex', credentials, target, { profiles: [alex], complete: false })
  const text = 'Ask <@U0ALEX0001|Old> and @W0RIVER001. <!here>'
  const exact = await reviewSlackMentions(text, credentials, target, { profiles: [alex, river], complete: false })
  assert({
    given: 'colliding names, unavailable profiles and a verified ID with a stale display label',
    should: 'leave uncertain names open, accept the exact IDs and keep broadcasts inert',
    actual: [
      ambiguous?.[0]?.selected,
      ambiguous?.[0]?.candidates.map(({ id }) => id),
      incomplete?.[0]?.selected,
      slackComposerText(text, exact),
      slackComposerText(text, exact, 'send'),
    ],
    expected: [
      undefined,
      [alex.id, other.id],
      undefined,
      'Ask <@U0ALEX0001> and <@W0RIVER001>. `<!here>`',
      'Ask <@U0ALEX0001> and <@W0RIVER001>. &lt;!here>',
    ],
  })
})

test('Slack composer formatting keeps user elements out of styled text spans', async () => {
  const text = '# Plan\n\n**@Alex** *ask <@Jane> today* and ~~@riv_w~~. `@Alex`'
  const mentions = await reviewSlackMentions(text, credentials, target, {
    profiles: [alex, jane, river],
    complete: true,
  })
  assert({
    given: 'mentions within emphasis and a literal example',
    should: 'keep native mention tokens separate from formatted text in the composer',
    actual: [slackComposerText(text, mentions), slackComposerText(text, mentions, 'send')],
    expected: [
      '*Plan*\n*====*\n\n<@U0ALEX0001> _ask_ <@U0JANE0001> _today_ and <@W0RIVER001>. `@Alex`',
      '*Plan*\n\n<@U0ALEX0001> _ask_ <@U0JANE0001> _today_ and <@W0RIVER001>. `@Alex`',
    ],
  })
})

test('Slack requires an explicit choice before using literal text', async () => {
  const text = '@Jane and @U0ALEX0001'
  const mentions = await reviewSlackMentions(text, credentials, target, { profiles: [alex, jane], complete: false })
  let blocked = false
  try {
    slackComposerText(text, mentions)
  } catch (error) {
    blocked = error instanceof Error && error.message.includes('@Jane')
  }
  for (const mention of mentions!) mention.selected = 'text'
  assert({
    given: 'an unresolved name and a raw ID kept as text by the owner',
    should: 'refuse the incomplete review and guard the literal ID against native draft autolinking',
    actual: [blocked, slackComposerText(text, mentions)],
    expected: [true, '@Jane and `@U0ALEX0001`'],
  })
})

test('Slack channel mentions need an identified profile for every participant', async () => {
  let missing = true
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (url: unknown, init?: RequestInit) => {
    const method = new URL(String(url)).pathname
    if (method === '/api/conversations.members')
      return Response.json({ ok: true, members: [target.senderId, alex.id, jane.id] })
    if (method === '/api/users.info') {
      const id = (init!.body as URLSearchParams).get('user')
      const user =
        id === alex.id ? { id, real_name: alex.name } : { id: missing ? undefined : id, real_name: jane.name }
      return Response.json({ ok: true, user })
    }
    throw new Error('Unexpected call')
  }) as typeof fetch)
  try {
    const review = () => reviewSlackMentions('@Alex', credentials, target, undefined)
    const partial = await review()
    missing = false
    assert({
      given: 'a channel profile without an ID followed by a verified roster',
      should: 'only preselect the shortened name when all identities are known',
      actual: [partial?.[0]?.selected, (await review())?.[0]?.selected],
      expected: [undefined, { id: alex.id, name: alex.name, handle: undefined }],
    })
  } finally {
    requests.mockRestore()
  }
})

test('Slack directory fallback only suggests people in a review', async () => {
  const reads: string[] = []
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (url: unknown) => {
    const method = new URL(String(url)).pathname
    reads.push(method)
    if (method === '/api/conversations.members')
      return Response.json({ ok: true, members: [], response_metadata: { next_cursor: 'more' } })
    if (method === '/api/auth.test') return Response.json({ ok: true, user_id: target.senderId })
    if (method === '/api/users.list')
      return Response.json({
        ok: true,
        members: [
          { id: jane.id, real_name: jane.name, name: 'j.doe' },
          { id: 'U0BOT00001', real_name: 'Jane Bot', is_bot: true },
          { id: 'U0PAST0001', real_name: 'Jane Smith', deleted: true },
        ],
      })
    throw new Error('Unexpected call')
  }) as typeof fetch)
  try {
    const text = '@Jane Doe, please check.'
    const mentions = await reviewSlackMentions(text, credentials, target, undefined)
    assert({
      given: 'a paginated channel and a single active workspace match',
      should: 'offer the result without implicitly mentioning anyone',
      actual: [mentions?.[0]?.selected, mentions?.[0]?.candidates, reads],
      expected: [
        undefined,
        [{ id: jane.id, name: jane.name, handle: '@j.doe' }],
        ['/api/conversations.members', '/api/auth.test', '/api/users.list'],
      ],
    })
    mentions![0]!.selected = mentions![0]!.candidates[0]
    const composed = slackComposerText(text, mentions, 'send')
    mentions![0]!.selected = 'text'
    assert({
      given: 'a name found in the directory and an explicit choice',
      should: 'replace the full name or keep the entire original spelling',
      actual: [composed, slackComposerText(text, mentions, 'send')],
      expected: ['<@U0JANE0001>, please check.', text],
    })
  } finally {
    requests.mockRestore()
  }
})
