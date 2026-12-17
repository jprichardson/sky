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
      const id = (init?.body as URLSearchParams).get('user')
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
    const mentions = await reviewSlackMentions('@Jane', credentials, target, undefined)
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
  } finally {
    requests.mockRestore()
  }
})
