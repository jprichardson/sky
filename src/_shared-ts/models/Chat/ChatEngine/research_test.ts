import { assert, test } from '#test'
import { ResearchTracker } from './research.ts'

test('research tracks actual batches across a requested finish', () => {
  const tracker = new ResearchTracker()
  const calls = Array.from({ length: 5 }, (_, index) => ({ toolName: 'web_search', id: String(index) }))
  for (const call of calls) tracker.start(call.toolName, call.id)
  tracker.start('web_search', '4')
  const first = tracker.snapshot!
  tracker.endStep(
    calls,
    calls.map(({ toolName, id }) => ({ toolName, output: [{ url: `https://example.com/${id}` }] })),
  )
  const after = tracker.snapshot!
  tracker.start('read_file', 'report')
  const stale = tracker.wrapUp('previous')
  const current = tracker.wrapUp(first.id)
  const pending = tracker.snapshot!
  tracker.endStep([{ toolName: 'read_file' }], [{ toolName: 'read_file', output: 'Verified.' }])
  tracker.writing()
  const writing = tracker.snapshot!
  tracker.finish(true)
  const done = tracker.snapshot!
  assert({
    given: 'five parallel lookups, a repeated event and a wrap request during the next read',
    should: 'count each batch once, adjust for new leads and reserve completion for the final answer',
    actual: {
      phases: [first, after, pending, writing, done].map(({ phase, completed, estimated, calls }) => [
        phase,
        completed,
        estimated,
        calls,
      ]),
      accepted: [stale, current, tracker.wrapUp(first.id)],
    },
    expected: {
      phases: [
        ['researching', 0, 2, 5],
        ['researching', 1, 4, 5],
        ['wrapping', 1, 3, 6],
        ['writing', 2, 3, 6],
        ['done', 3, 3, 6],
      ],
      accepted: [false, true, false],
    },
  })
})

test('ordinary actions cannot extend a turn and unsuccessful research never shows as complete', () => {
  const tracker = new ResearchTracker()
  for (let n = 0; n < 10; n++) {
    const toolName = n < 5 ? 'read_chat' : 'write_file'
    tracker.start(toolName, String(n))
    tracker.endStep([{ toolName }], [{ toolName, output: { text: `Report ${n}` } }])
  }
  const active = tracker.snapshot?.phase
  tracker.finish(false)
  assert({
    given: 'a series of reads followed by edits and a stopped reply',
    should: 'keep the ordinary budget and clear the live indicator',
    actual: [active, tracker.sustained, tracker.snapshot],
    expected: ['researching', false, undefined],
  })
})

test('a new message can extend a long search even with overlapping results and changing metadata', () => {
  const tracker = new ResearchTracker()
  const read = (n: number, text: string) => {
    const toolName = 'google_email_read'
    tracker.start(toolName, String(n))
    tracker.endStep([{ toolName }], [{ toolName, output: { success: true, messages: [{ text }], timing: n } }])
  }
  for (let n = 0; n < 40; n++) read(n, `Report ${n}`)
  for (let n = 40; n < 49; n++) read(n, 'Report 39')
  const before = tracker.stalled
  read(49, 'New material')
  const renewed = tracker.stalled
  for (let n = 50; n < 60; n++) read(n, 'New material')
  assert({
    given: 'a genuinely new finding followed by ten copies with different timings',
    should: 'only end the search after a full window without new material',
    actual: [tracker.sustained, before, renewed, tracker.stalled],
    expected: [true, false, false, true],
  })
})
