import { tmpdir } from 'node:os'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import { assert, test } from '#test'
import { ORIGINAL_DRAFT, writingDraftTestHost } from './draftsTestHelpers.ts'
import { suggestEmailAccount } from './emailAccount.ts'

test('the sender decision uses the current message and its own conversation context', async () => {
  const accounts = ['alex@example.com', 'alex@atlas.example']
  const draft = writingDraftTestHost(tmpdir()).writingDrafts.initial(
    { medium: 'Email', recipient: 'Jane Doe', context: 'Atlas launch', meaning: 'Ask for review.' },
    ORIGINAL_DRAFT,
    'chat:main',
  )
  const requests: {
    state: { mailboxes: unknown[]; conversation: string; recipient: string; context: string; draft: string }
    questions: { sender: { criteria: Record<string, unknown> } }
  }[] = []
  let selected = 'mailbox2'
  let probability = 0.95
  const model = decisionModel('default', {
    secrets: new TestSecretsProvider({ 'typesafe/main': createSecret('test') }),
    fetch: (async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return Response.json({
        model: 'test',
        answers: {
          sender: {
            type: 'choice',
            choice: selected,
            confidence: probability,
            probabilities: { [selected]: probability, unsure: 1 - probability },
          },
        },
        usage: { input_tokens: 60, output_tokens: 0 },
      })
    }) as typeof fetch,
  })
  const suggest = () =>
    suggestEmailAccount(
      model,
      {
        accounts,
        categories: { 'alex@example.com': 'Personal', 'alex@atlas.example': 'Professional' },
        draft: { ...draft, turn: 1 },
        title: 'Atlas',
        turns: [
          { role: 'user', content: 'Write Jane from my work account.' },
          { role: 'assistant', content: 'For jane@atlas.example.' },
          { role: 'user', content: 'Use my personal email for this other letter.' },
        ],
      },
      { sink: () => {} },
    )
  const work = await suggest()
  const { state, questions } = requests[0]!
  assert({
    given: 'a work email followed by an unrelated personal request',
    should: 'offer both mailboxes with their categories and an abstention, excluding later turns',
    actual: [
      work,
      Object.keys(questions.sender.criteria),
      state.mailboxes,
      state.conversation,
      state.recipient,
      state.context,
      state.draft,
    ],
    expected: [
      accounts[1],
      ['mailbox1', 'mailbox2', 'unsure'],
      [
        { id: 'mailbox1', email: accounts[0], category: 'Personal' },
        { id: 'mailbox2', email: accounts[1], category: 'Professional' },
      ],
      'User: Write Jane from my work account.\n\nAI: For jane@atlas.example.',
      'Jane Doe',
      'Atlas launch',
      ORIGINAL_DRAFT,
    ],
  })
  selected = 'mailbox1'
  const personal = await suggest()
  probability = 0.51
  const ambiguous = await suggest()
  probability = 0.99
  selected = 'unsure'
  const unsure = await suggest()
  selected = 'unlisted@example.com'
  assert({
    given: 'a personal mailbox decision, a close call, an abstention and an unlisted address',
    should: 'only preselect a confident choice of a connected sender',
    actual: [personal, ambiguous, unsure, await suggest()],
    expected: [accounts[0], null, null, null],
  })
})
