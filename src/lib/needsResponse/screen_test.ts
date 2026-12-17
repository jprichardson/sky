import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import { assert, test } from '#test'
import { createNeedsResponseScreen } from './screen.ts'
import type { NeedsResponseCandidate, NeedsResponseKind, NeedsResponseScreenVerdict } from './types.ts'

const ONE_TO_ONE_NOTE = 'A name written with @ is a person being talked about, not the person being addressed.'

const candidate = (kind: NeedsResponseKind): NeedsResponseCandidate => ({
  id: `Slack:${kind}`,
  version: 'v1',
  source: 'Slack',
  medium: 'Slack',
  kind,
  senderName: 'Jane Doe',
  summary: 'Do we know why the Atlas leads keep missing the weekly update?',
  receivedAt: '2025-03-15T11:30:00Z',
  receivedLocal: '2025-03-15 11:30',
  ownerParticipated: true,
  transcript: '',
  unanswered: [
    {
      senderName: 'Jane Doe',
      version: 'v1',
      receivedAt: '2025-03-15T11:30:00Z',
      receivedLocal: '2025-03-15 11:30',
      summary: 'Do we know why the Atlas leads keep missing the weekly update?',
      body: 'Do we know why the Atlas leads keep missing the weekly update?\n\n@Alex Rivera\n\n- Late on Monday\n\n@Maya Lin\n\n- No post last week',
      target: null,
    },
  ],
  target: null,
})

/** A screen whose model answers every question it is asked with the given probabilities. */
function fixture(answers: {
  needs_response: number
  owner_addressed: number
  urgency?: string
  request_message?: string
  [question: string]: number | string | undefined
}) {
  const requests: {
    questions: Record<string, unknown>
    state: { unanswered: { body: string }[]; examplesOwnerMarkedAsNeedingReply?: string[] }
  }[] = []
  const model = decisionModel('default', {
    secrets: new TestSecretsProvider({ 'typesafe/main': createSecret('tsk-test-key') }),
    fetch: (async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as (typeof requests)[number]
      requests.push(request)
      return Response.json({
        model: 'jev-test',
        answers: Object.fromEntries(
          Object.keys(request.questions).map((key) => {
            const value = answers[key as keyof typeof answers] ?? 'normal'
            return [
              key,
              typeof value === 'number'
                ? { type: 'noul', noul: value }
                : {
                    type: 'choice',
                    choice: value,
                    confidence: 1,
                    probabilities: { [value]: 1 },
                  },
            ]
          }),
        ),
        usage: { input_tokens: 100, output_tokens: 0 },
      })
    }) as typeof fetch,
  })
  // The sink keeps test calls out of the real usage log.
  return { requests, screen: createNeedsResponseScreen(model, () => {}) }
}

const asks = (request: { questions: Record<string, unknown> }) => ({
  questions: Object.keys(request.questions),
  saysNamesAreTalkedAbout: JSON.stringify(request.questions).includes(ONE_TO_ONE_NOTE),
})

test('independent requests, interleaved follow-ups and a partial owner reply are grouped in one call', async () => {
  const f = fixture({ needs_response: 1, owner_addressed: 1, m2: 'new', m3: 'm1', answer_m1: 'none', answer_m2: 'r1' })
  const chat = candidate('dm')
  chat.unanswered = [
    'Could you review the Atlas schedule?',
    'Can you approve the travel budget?',
    'Next week is fine for the schedule.',
  ].map((body, i) => ({
    ...chat.unanswered[0],
    body,
    version: `v${i}`,
  }))
  chat.replies = [{ afterVersion: 'v1', repliedAt: '2025-03-15T11:30:00Z', body: 'Travel budget approved.' }]
  const result = await f.screen.group!(chat, 'Sam Owner')
  assert({
    given: 'a reply to the second request before the first gets a follow-up',
    should: 'allow links only to earlier messages and answers only from later replies, keeping local IDs private',
    actual: {
      result,
      questions: f.requests.map((request) => Object.keys(request.questions)),
      localVersionSent: JSON.stringify(f.requests[0].state).includes('v1'),
    },
    expected: {
      result: { parents: [0, 1, 0], answers: [null, 0, null] },
      questions: [['answer_m1', 'm2', 'answer_m2', 'm3']],
      localVersionSent: false,
    },
  })
})

test('the screen counts a one-to-one conversation as addressed to the owner', async () => {
  const f = fixture({ needs_response: 0.7, owner_addressed: 0.1 })
  const verdict = await f.screen.assess({ candidate: candidate('dm'), ownerName: 'Sam Owner', today: '2025-03-15' })

  assert({
    given: 'a one-to-one message that names two other people with @',
    should: 'ask about a reply and its urgency, treating @names as people being talked about',
    actual: { ...asks(f.requests[0]), verdict },
    expected: {
      questions: ['needs_response', 'urgency'],
      saysNamesAreTalkedAbout: true,
      verdict: { needsResponse: 0.7, ownerAddressed: 1, urgency: 'normal' },
    },
  })
})

test('the screen asks every other conversation who is addressed', async () => {
  const kinds: NeedsResponseKind[] = ['group', 'mention', 'thread', 'inbox']
  const f = fixture({ needs_response: 0.7, owner_addressed: 0.1 })
  const verdicts: (NeedsResponseScreenVerdict | null)[] = []
  for (const kind of kinds) {
    verdicts.push(await f.screen.assess({ candidate: candidate(kind), ownerName: 'Sam Owner', today: '2025-03-15' }))
  }

  assert({
    given: 'the same message in a group chat, an @mention, a channel thread, and an email',
    should: 'ask who is addressed without the one-to-one note',
    actual: { asked: f.requests.map(asks), verdicts },
    expected: {
      asked: kinds.map(() => ({
        questions: ['needs_response', 'owner_addressed', 'urgency'],
        saysNamesAreTalkedAbout: false,
      })),
      verdicts: kinds.map(() => ({ needsResponse: 0.7, ownerAddressed: 0.1, urgency: 'normal' })),
    },
  })
})

test('a flexible invitation and its follow-up are screened as one exchange', async () => {
  const f = fixture({ needs_response: 0.85, owner_addressed: 0, urgency: 'low', request_message: 'm2' })
  const chat = candidate('dm')
  const bodies = ['How are things?', 'Let’s find a time to walk the trail next month.', 'No hurry at all.']
  chat.unanswered = bodies.map((body, index) => ({
    ...chat.unanswered[0],
    version: `msg${index}`,
    summary: body,
    body,
  }))
  const examples = ['How about coffee in April?']
  const verdict = await f.screen.assess({ candidate: chat, ownerName: 'Sam Owner', today: '2025-03-15', examples })
  const [request] = f.requests
  assert({
    given: 'a casual question, an invitation and a timing qualifier in the same minute',
    should:
      'ask once about all three, keep a prior correction separate, and identify the invitation even at low urgency',
    actual: {
      calls: f.requests.length,
      bodies: request.state.unanswered.map((message) => message.body),
      examples: request.state.examplesOwnerMarkedAsNeedingReply,
      considersExchange: JSON.stringify(request.questions.needs_response).includes('whole unanswered exchange'),
      verdict,
    },
    expected: {
      calls: 1,
      bodies,
      examples,
      considersExchange: true,
      verdict: { needsResponse: 0.85, ownerAddressed: 1, urgency: 'low', requestVersion: 'msg1' },
    },
  })
})

test('the screen versions one-to-one verdicts apart from the rest', () => {
  const { screen } = fixture({ needs_response: 0.7, owner_addressed: 0.7 })
  const others = (['group', 'mention', 'thread', 'inbox'] as const).map((kind) => screen.version(candidate(kind)))

  assert({
    given: 'one candidate of each kind',
    should: 'give one-to-one conversations their own version and every other kind a shared one',
    actual: { shared: new Set(others).size, oneToOneDiffers: !others.includes(screen.version(candidate('dm'))) },
    expected: { shared: 1, oneToOneDiffers: true },
  })
})
