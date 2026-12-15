import type { ProofreadConfig } from '#shared/config/types.ts'
import { assert, test } from '#test'
import { createProofreadRoutes } from './mod.ts'

const post = (app: ReturnType<typeof createProofreadRoutes>, url: string, body: unknown) =>
  app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

test('proofread routes enforce input/DoS caps and invoke no engine when switched off in Settings', async () => {
  const asked: string[] = []
  const switches: ProofreadConfig = { spelling: false, grammar: false }
  const app = createProofreadRoutes({
    spelling: {
      check: async (texts) => {
        asked.push('spelling')
        return texts.map(() => [{ start: 0, end: 3, suggestions: ['the'] }])
      },
      addWord: async () => {},
    },
    grammar: {
      check: async () => {
        asked.push('grammar')
        return [{ start: 3, end: 6, replacement: 'were' }]
      },
    },
    settings: () => switches,
  })

  // Off in Settings: zero calls to spelling or grammar engines
  const offSpelling = await (await post(app, '/spelling', { texts: ['teh plan'] })).json()
  const offGrammar = await (await post(app, '/grammar', { text: 'We was ready.' })).json()
  const askedWhileOff = [...asked]

  // On in Settings: DoS/type limits rejected before calling engines, valid calls pass through
  switches.spelling = true
  switches.grammar = true
  const [notAList, tooMany, tooLong, notText, noWord] = await Promise.all([
    post(app, '/spelling', { texts: 'teh plan' }),
    post(app, '/spelling', { texts: Array.from({ length: 501 }, () => 'a') }),
    post(app, '/spelling', { texts: ['a'.repeat(10_001)] }),
    post(app, '/grammar', { text: ['We was ready.'] }),
    post(app, '/words', {}),
  ])
  const askedAfterInvalid = [...asked]

  const onSpelling = await (await post(app, '/spelling', { texts: ['teh plan'] })).json()
  const onGrammar = await (await post(app, '/grammar', { text: 'We was ready.' })).json()

  assert({
    given:
      'switches off, oversized/malformed payloads (501 paragraphs, 10,001 chars), then valid requests with switches on',
    should:
      'skip engines while off, reject invalid/DoS payloads with 400 without calling engines, and run live once enabled',
    actual: [
      offSpelling,
      offGrammar,
      askedWhileOff,
      [notAList.status, tooMany.status, tooLong.status, notText.status, noWord.status],
      askedAfterInvalid,
      onSpelling,
      onGrammar,
      asked,
    ],
    expected: [
      { findings: [[]] },
      { fixes: [], skipped: true },
      [],
      [400, 400, 400, 400, 400],
      [],
      { findings: [[{ start: 0, end: 3, suggestions: ['the'] }]] },
      { fixes: [{ start: 3, end: 6, replacement: 'were' }] },
      ['spelling', 'grammar'],
    ],
  })
})
