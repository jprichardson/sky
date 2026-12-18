import type {
  NeedsResponseClear,
  NeedsResponseHost,
  NeedsResponseItem,
  NeedsResponseList,
} from '#lib/needsResponse/mod.ts'
import { replyFixture } from '#lib/needsResponse/replyTestHelpers.ts'
import { assert, test } from '#test'
import { createNeedsResponseRoutes } from './needsResponse.ts'

const SAMPLE: NeedsResponseItem = {
  id: 'Beeper:imessage:!chat-1',
  version: 'v1',
  source: 'iMessage',
  kind: 'dm',
  sender: 'Jane Doe',
  summary: 'Are we still on for 3pm?',
  receivedAt: '2025-03-15T14:00:00Z',
  receivedLocal: '2025-03-15 14:00',
  ageHours: 2,
  points: 100,
  dropsInMinutes: 120,
  personScore: 400,
  priority: 100,
  href: null,
  openInApp: 'beeper',
}

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

test('needsResponse routes enforce CSRF 403, stale version 409, and how normalization', async () => {
  const cleared: NeedsResponseClear[] = []
  const items: NeedsResponseItem[] = []
  const list = (): NeedsResponseList => ({
    items: [...items],
    lastScanAt: '2025-03-15T16:00:00Z',
    todayPoints: 0,
    weekPoints: 0,
  })
  const host: NeedsResponseHost = {
    list: async () => list(),
    missed: async () => [SAMPLE],
    addMissed: async (id, version) => {
      if (id !== SAMPLE.id || version !== SAMPLE.version) return null
      items.push(SAMPLE)
      return list()
    },
    scan: async () => ({
      scannedAt: '2025-03-15T16:00:00Z',
      capturesFound: 0,
      gmailThreadsChecked: 0,
      screened: 0,
      active: 0,
      errors: [],
    }),
    dismiss: async (_id, _version, how = 'dismissed') => {
      cleared.push(how)
      return list()
    },
    undismiss: async () => list(),
    score: async () => ({
      today: { points: 0, replies: 0, quick: 0 },
      week: { points: 0, replies: 0 },
      days: [],
      waits: [],
    }),
    moon: async () => null,
    openInApp: async () => {},
    refreshIfStale: () => {},
  }
  const app = createNeedsResponseRoutes(host)
  const { id, version } = SAMPLE

  const crossMissed = await app.request(
    '/needs-response/missed',
    post({ id, version }, { 'sec-fetch-site': 'cross-site' }),
  )
  const invalidMissed = await app.request('/needs-response/missed', post({ id }))
  const staleMissed = await app.request('/needs-response/missed', post({ id, version: 'old' }))
  const okMissed = await app.request('/needs-response/missed', post({ id, version }))

  const crossDismiss = await app.request(
    '/needs-response/dismiss',
    post({ id, version }, { 'sec-fetch-site': 'cross-site' }),
  )
  await app.request('/needs-response/dismiss', post({ id, version }))
  await app.request('/needs-response/dismiss', post({ id, version, how: 'maybe' }))
  await app.request('/needs-response/dismiss', post({ id, version, how: 'responded' }))

  assert({
    given: 'cross-site, incomplete, stale, and valid missed/dismiss requests with varied how values',
    should: 'enforce 403/400/409 guards and normalize any non-responded how value to dismissed',
    actual: [
      crossMissed.status,
      invalidMissed.status,
      staleMissed.status,
      okMissed.status,
      crossDismiss.status,
      cleared,
    ],
    expected: [403, 400, 409, 200, 403, ['dismissed', 'dismissed', 'responded']],
  })
})

test('Today never takes a reply destination, delegation grant or automatic status from a client message', async () => {
  const f = await replyFixture()
  try {
    const app = createNeedsResponseRoutes(f.host)
    const { id, version } = f.first
    const reply = '/needs-response/reply'
    const request = { id, version, command: { action: 'compose' } }
    const foreign = { Origin: 'https://other.example.com' }
    const rules = await f.service.settings()
    const grant = { revision: rules.revision, contacts: [rules.options[0].key], categories: ['clarify'] }
    const results = await Promise.all([
      app.request(reply, post(request, foreign)),
      app.request('/needs-response/delegation', post(grant, foreign)),
      app.request(reply, post({ ...request, automatic: true })),
      app.request(reply, post({ ...request, command: { action: 'send', to: 'someone@example.com' } })),
      app.request(reply, post({ ...request, version: 'stale' })),
      app.request(reply, post({ ...request, command: { action: 'open' } })),
    ])
    assert({
      given: 'cross-origin requests, tampering and a stale message followed by a valid read',
      should: 'refuse invalid requests without generating, authorizing or sending a reply',
      actual: [results.map((r) => r.status), await f.service.delegating(), f.generated, f.sent],
      expected: [[403, 403, 400, 400, 409, 200], false, [], []],
    })
  } finally {
    await f.dispose()
  }
})
