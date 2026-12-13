import { assert, test } from '#test'
import { polishSections, sanitizePolishedBody } from './polishSections.ts'
import type { BodySection } from './splitSections.ts'

test('sanitizePolishedBody cleans wrappers and guards against truncation or hallucination', () => {
  const longOriginal = Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ')
  assert({
    given: 'a fenced response with an echoed heading and extra blank lines',
    should: 'strip the fence and heading and normalize spacing',
    actual: sanitizePolishedBody('```markdown\n## Sleep\n\nI slept well.\n\n\nWalking helped.\n```', 'I slept well.'),
    expected: { body: 'I slept well.\n\nWalking helped.' },
  })
  assert({
    given: 'empty, overly compressed, or wildly expanded outputs',
    should: 'reject them so the original section is kept',
    actual: [
      'reason' in sanitizePolishedBody('   ', longOriginal),
      'reason' in sanitizePolishedBody('Too short summary.', longOriginal),
      'reason' in sanitizePolishedBody(Array.from({ length: 90 }, (_, i) => `extra${i}`).join(' '), longOriginal),
      'body' in sanitizePolishedBody(Array.from({ length: 42 }, (_, i) => `clean${i}`).join(' '), longOriginal),
    ],
    expected: [true, true, true, true],
  })
})

test('polishSections edits sections in parallel, falls back per section on errors, and honors abort', async () => {
  const input: BodySection[] = [
    { heading: 'Sleep', body: 'Well, um, I slept really well last night.', words: 8 },
    { heading: 'Atlas', body: 'Jane Doe, uh, helped me with Atlas today.', words: 8 },
    { heading: 'Walk', body: 'I went for a walk and felt rested.', words: 8 },
  ]
  const outcome = await polishSections(input, undefined, {
    concurrency: 2,
    edit: async (body) => {
      if (body.includes('Atlas')) throw new Error('Synthetic provider timeout')
      return body.replace(/Well, um, /, '').replace(/really /, '')
    },
  })
  assert({
    given: 'three sections where one polish call fails',
    should: 'keep polished text for the rest and fall back to the original for the failed one',
    actual: [outcome.fallbackCount, outcome.sections.map((section) => [section.heading, section.body, section.words])],
    expected: [
      1,
      [
        ['Sleep', 'I slept well last night.', 5],
        ['Atlas', 'Jane Doe, uh, helped me with Atlas today.', 8],
        ['Walk', 'I went for a walk and felt rested.', 8],
      ],
    ],
  })

  const controller = new AbortController()
  controller.abort(new Error('Cancelled by user'))
  let aborted = false
  try {
    await polishSections(input, controller.signal, { edit: async (body) => body })
  } catch {
    aborted = true
  }
  assert({
    given: 'an aborted signal',
    should: 'rethrow instead of silently falling back',
    actual: aborted,
    expected: true,
  })
})
