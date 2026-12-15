import { assert, test } from '#test'
import type { MadeItem } from './items.ts'
import { partAt, sameTrack, trackOf, trackOfRun } from './player.ts'

const PARTS = [
  { title: 'The week in one line', start: 0 },
  { title: 'The hiring call', start: 23.4 },
  { title: 'What slipped', start: 42.5 },
]

function podcast(overrides: Partial<MadeItem> = {}): MadeItem {
  return {
    id: '2026-12-06_091400_Week-49-in-review',
    kind: 'podcast',
    title: 'Week 49 in review',
    detail: '9 min',
    created: '2026-12-06 09:14',
    day: '2026-12-06',
    dayLabel: 'Today',
    time: '09:14',
    ask: 'make me a podcast about my week',
    brief: null,
    chat: { thread: 'thread-1', saved: null, gone: false },
    calls: ['call-1'],
    url: null,
    file: {
      name: '2026-12-06_091400_Week-49-in-review.m4a',
      place: "today's files",
      present: true,
      folder: '/2026-12-06/files/sky-made',
    },
    shown: [0],
    note: null,
    from: [],
    about: [],
    history: [],
    seconds: 542.3,
    parts: PARTS,
    ...overrides,
  }
}

test('a made podcast is something to play while its file is there', () => {
  assert({
    given: 'a podcast whose file is on disk',
    should: 'give its title, where its sound is served, its length, its parts and the call that made it',
    actual: trackOf(podcast()),
    expected: {
      id: '2026-12-06_091400_Week-49-in-review',
      title: 'Week 49 in review',
      src: '/made/_api/file/2026-12-06_091400_Week-49-in-review',
      seconds: 542.3,
      parts: PARTS,
      calls: ['call-1'],
    },
  })
  assert({
    given: 'a podcast whose file is gone, and a PDF',
    should: 'give nothing to play',
    actual: [trackOf(podcast({ shown: [] })), trackOf(podcast({ kind: 'pdf' }))],
    expected: [null, null],
  })
})

test('a chat plays the episode its own run recorded', () => {
  const run = {
    tool: 'ai_podcast',
    status: 'success' as const,
    callId: 'call/1',
    output: { success: true, path: '/tmp/week.m4a', title: 'Week 49 in review', seconds: 58.6, parts: PARTS },
  }
  assert({
    given: 'a finished recording run',
    should: 'play what that call made, by the call, with the title, length and parts the run reported',
    actual: trackOfRun(run),
    expected: {
      title: 'Week 49 in review',
      src: '/made/_api/call/call%2F1',
      seconds: 58.6,
      parts: PARTS,
      calls: ['call/1'],
    },
  })
  assert({
    given: 'a run with one part, one still going, one that failed, one with no call, and another tool',
    should: 'list no parts for the first and give nothing to play for the rest',
    actual: [
      trackOfRun({ ...run, output: { ...run.output, parts: [PARTS[0]] } })?.parts,
      trackOfRun({ ...run, status: null, output: undefined }),
      trackOfRun({ ...run, status: 'error', output: { success: false, error: 'No Gemini API key.' } }),
      trackOfRun({ ...run, callId: undefined }),
      trackOfRun({ ...run, tool: 'ai_image' }),
    ],
    expected: [[], null, null, null, null],
  })
})

test('the list and a chat know the same episode by different names', () => {
  const fromList = trackOf(podcast())!
  const fromChat = trackOfRun({
    tool: 'ai_podcast',
    status: 'success',
    callId: 'call-1',
    output: { path: '/tmp/week.m4a', title: 'Week 49 in review' },
  })!
  const other = trackOf(podcast({ id: 'another', calls: ['call-2'] }))!
  assert({
    given: 'an episode as the list has it, as the chat that made it has it, and another episode',
    should: 'match the first two by the call that made them, and neither with the other',
    actual: [
      sameTrack(fromList, fromChat),
      sameTrack(fromChat, fromList),
      sameTrack(fromList, other),
      sameTrack(fromChat, other),
    ],
    expected: [true, true, false, false],
  })
  assert({
    given: 'two readings of the list for an episode a day note told of, with no call',
    should: 'match by its id',
    actual: sameTrack(trackOf(podcast({ calls: [] }))!, trackOf(podcast({ calls: [] }))!),
    expected: true,
  })
})

test('the part playing is the last one that has started', () => {
  assert({
    given: 'moments before, at and after each start, and a moment just short of a start',
    should: 'name the part each falls in, and count a start reached within a blink as reached',
    actual: [0, 10, 23.4, 23.36, 23.2, 42.5, 500].map((seconds) => partAt(PARTS, seconds)),
    expected: [0, 0, 1, 1, 0, 2, 2],
  })
  assert({ given: 'an episode with no parts', should: 'name none', actual: partAt([], 12), expected: -1 })
})
