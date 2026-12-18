import { spyOn } from 'bun:test'
import { assert, test } from '#test'
import { slackConnection } from './agentSlack.ts'
import { reviewSlackMessage, slackReplyOptions } from './send.ts'

test('Slack Enterprise replies keep the selected account when the source is a verified team permalink', async () => {
  const org = 'https://atlas.enterprise.slack.com'
  const team = 'https://studio.slack.com'
  const sender = 'U0SELF0001'
  const peer = 'U0JANE0001'
  const enterprise = 'E0ATLAS001'
  const parent = { ts: '1739447467.000123', user: peer, text: 'Can you check the plan?' }
  const path = (id: string) => `/archives/${id}/p1739447467000123`
  const teamAuth = { user_id: sender, enterprise_id: enterprise, team_id: 'T0STUDIO01', url: team }
  const credentials = spyOn(slackConnection, 'credentials').mockImplementation(async (selector) => ({
    workspace: selector === team ? team : org,
    token: selector === team ? 'team' : 'org',
  }))
  let source = parent
  const unexpected: string[] = []
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const { origin, pathname } = new URL(String(input))
    const form = init!.body as URLSearchParams
    const channel = form.get('channel')
    const ok = (body: object) => Response.json({ ok: true, ...body })
    if (form.get('token') !== (origin === team ? 'team' : 'org')) unexpected.push('wrong account')
    if (pathname === '/api/auth.test')
      return ok(
        origin === team ? teamAuth : { user_id: sender, enterprise_id: enterprise, team_id: enterprise, url: org },
      )
    if (pathname === '/api/conversations.replies' && form.get('ts') === parent.ts && channel)
      return ok({ messages: [origin === team ? source : parent] })
    if (pathname === '/api/conversations.info' && channel)
      return ok({
        channel: channel.startsWith('D') ? { id: channel, is_im: true, user: peer } : { id: channel, name: 'atlas' },
      })
    if (pathname === '/api/users.info') return ok({ user: { id: peer, real_name: 'Jane Doe' } })
    unexpected.push(pathname)
    throw new Error('Unexpected Slack call')
  }) as typeof fetch)
  try {
    for (const [kind, to] of [
      ['dm', 'D0JANE0001'],
      ['channel', 'C0ATLAS001'],
    ] as const) {
      const replyTo = team + path(to)
      const options = await slackReplyOptions(undefined, replyTo)
      const review = await reviewSlackMessage('draft', { kind, to, replyTo }, 'I will check.')
      assert({
        given: `a ${kind} link from a team in the same Grid organization`,
        should: 'verify the same root on both connections and return the selected account’s canonical link',
        actual: [
          options.workspace,
          'recipient' in options && options.recipient.kind,
          options.messages[0]?.url,
          review.workspace,
          review.thread?.url,
        ],
        expected: [org, kind, org + path(to), org, org + path(to)],
      })
    }
    const rejected = async (workspace = team) =>
      slackReplyOptions(undefined, workspace + path('C0ATLAS001')).then(
        () => false,
        () => true,
      )
    const unknown = await rejected('https://other.slack.com')
    teamAuth.enterprise_id = 'E0OTHER001'
    const foreign = await rejected()
    teamAuth.enterprise_id = enterprise
    teamAuth.user_id = peer
    const differentUser = await rejected()
    teamAuth.user_id = sender
    source = { ...parent, text: 'Unrelated message' }
    assert({
      given: 'an unverified host, another organization, another sender or a different message at the same timestamp',
      should: 'block all four without any writes',
      actual: [unknown, foreign, differentUser, await rejected(), unexpected],
      expected: [true, true, true, true, []],
    })
  } finally {
    requests.mockRestore()
    credentials.mockRestore()
  }
})
