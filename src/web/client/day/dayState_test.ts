import { assert, test } from '#test'
import type { DayData } from './day.tsx'
import { DayState } from './dayState.ts'

const DAY = '2030-04-08'
function view(sequence: number, instance = 'first-service', ymd = DAY): DayData {
  const ref = { ymd, label: 'Monday', meta: 'Mon 04-08', dayRelativePath: null }
  return {
    version: { instance, sequence },
    today: ref,
    day: { ...ref, dateLabel: 'Monday, April 8, 2030' },
    days: [ref],
    due: null,
    section: null,
    chats: [],
    summary: null,
    record: {
      started: null,
      summarized: false,
      mostImportant: [],
      commitments: [],
      todos: [],
      reminders: [],
      done: [],
      meetings: [],
      events: [],
      videos: [],
      messages: { involved: [], archive: [] },
      notes: [],
      journals: [],
      skipped: 0,
    },
  }
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const wait = async () => {
  await tick()
  await tick()
}

test('day reads coalesce, follow changes during a read, and never overwrite a newer save', async () => {
  const reads: ReturnType<typeof Promise.withResolvers<DayData>>[] = []
  const state = new DayState(
    DAY,
    () => {
      const read = Promise.withResolvers<DayData>()
      reads.push(read)
      return read.promise
    },
    0,
  )
  state.start()
  try {
    await wait()
    for (let i = 0; i < 20; i++) state.refresh()
    state.applyView(view(2))
    reads[0].resolve(view(1))
    await wait()
    assert({
      given: 'an old read arriving after a save, with many changes during that read',
      should: 'keep the saved version and issue just one trailing read',
      actual: [state.snapshot()?.version?.sequence, reads.length],
      expected: [2, 2],
    })
    reads[1].resolve(view(4))
    await wait()
    state.applyView(view(3))
    assert({
      given: 'a slow mutation response arriving after a fresher background read',
      should: 'retain the fresher snapshot',
      actual: state.snapshot()?.version?.sequence,
      expected: 4,
    })
    state.notice({ type: 'changed', paths: [], days: ['2030-04-09'] })
    await wait()
    assert({ given: 'another date changed', should: 'leave this date alone', actual: reads.length, expected: 2 })
    for (let i = 0; i < 20; i++) state.notice({ type: 'resume' })
    await wait()
    assert({ given: 'focus and visibility events together', should: 'read once', actual: reads.length, expected: 3 })
    reads[2].resolve(view(5))
  } finally {
    state.stop()
  }
})

test('priority sources on other dates refresh the day, including newly created context files', async () => {
  let reads = 0
  const state = new DayState(
    DAY,
    async () => {
      const next = view(++reads)
      next.record.todoPriority = {
        source: 'sky',
        sources: ['time/previous-day/journal/', 'time/previous-day/summary.md', 'projects/Atlas/brief.md'],
      }
      return next
    },
    0,
  )
  state.start()
  try {
    await wait()
    for (let i = 0; i < 8; i++)
      state.notice({ type: 'changed', paths: ['time/previous-day/journal/Reflection.md'], days: ['2030-04-07'] })
    await wait()
    assert({
      given: 'a burst of saves to a new journal on an earlier day',
      should: 'read the current day once because that folder supplies its priority context',
      actual: reads,
      expected: 2,
    })
    state.notice({ type: 'changed', paths: ['time/previous-day/journal/assets/image.png'], days: ['2030-04-07'] })
    state.notice({ type: 'changed', paths: ['time/previous-day/journal/archive/Old.md'], days: ['2030-04-07'] })
    state.notice({ type: 'changed', paths: ['time/previous-day/unrelated.md'], days: ['2030-04-07'] })
    await wait()
    assert({ given: 'files outside the selected context', should: 'avoid extra reads', actual: reads, expected: 2 })
    state.notice({ type: 'changed', paths: ['time/previous-day/summary.md'], days: ['2030-04-07'] })
    await wait()
    assert({ given: 'a selected earlier summary changes', should: 'read the current day', actual: reads, expected: 3 })
  } finally {
    state.stop()
  }
})

test('a restart accepts its new sequence, rejects old replies, and a failed read preserves the day', async () => {
  let next = view(1)
  let fail = false
  const state = new DayState(
    DAY,
    async () => {
      if (fail) throw new Error('offline')
      return next
    },
    0,
  )
  state.start()
  try {
    await wait()
    state.notice({ type: 'ready', instance: 'first-service' })
    state.applyView(view(50))
    next = view(1, 'second-service')
    state.notice({ type: 'ready', instance: 'second-service' })
    await wait()
    state.applyView(view(99))
    assert({
      given: 'a service restart and a delayed response from the old process',
      should: 'keep the new process snapshot',
      actual: state.snapshot()?.version,
      expected: next.version,
    })
    fail = true
    state.refresh()
    await wait()
    assert({
      given: 'a connection failure',
      should: 'retain readable data',
      actual: state.snapshot()?.version,
      expected: next.version,
    })
    fail = false
    next = view(2, 'second-service')
    state.notice({ type: 'resume' })
    await wait()
    assert({
      given: 'the tab becomes active during retry backoff',
      should: 'refresh promptly instead of waiting for the retry timer',
      actual: state.snapshot()?.version,
      expected: next.version,
    })
    state.applyView(view(2, 'second-service', '2030-04-09'))
    assert({
      given: 'a reply for another day',
      should: 'keep the selected date',
      actual: state.snapshot()?.day.ymd,
      expected: DAY,
    })
    state.stop()
    state.applyView(view(3, 'second-service'))
    assert({
      given: 'a response after navigation',
      should: 'be ignored',
      actual: state.snapshot()?.version,
      expected: next.version,
    })
  } finally {
    state.stop()
  }
})

test('a saved day fills an empty page, marks a day already shown, and gives way once the Mac answers', async () => {
  const reads: ReturnType<typeof Promise.withResolvers<DayData>>[] = []
  const state = new DayState(
    DAY,
    () => {
      const read = Promise.withResolvers<DayData>()
      reads.push(read)
      return read.promise
    },
    0,
  )
  const savedCopy = (sequence: number, asOf: string, instance = 'first-service'): DayData => ({
    ...view(sequence, instance),
    asOf,
    saved: true,
  })
  const shown = () => {
    const day = state.snapshot()
    return { sequence: day?.version?.sequence, asOf: day?.asOf, saved: day?.saved ?? false }
  }
  state.start()
  try {
    await wait()
    reads[0].resolve(savedCopy(7, '2030-04-08 09:00', 'an-earlier-service'))
    await wait()
    assert({
      given: 'a page opened with the Mac out of reach',
      should: 'show the day as last saved, marked as a copy',
      actual: shown(),
      expected: { sequence: 7, asOf: '2030-04-08 09:00', saved: true },
    })

    state.notice({ type: 'ready', instance: 'first-service' })
    await wait()
    reads[1].resolve({ ...view(1), asOf: '2030-04-08 10:00' })
    await wait()
    assert({
      given: 'the Mac answering again, from a service started since',
      should: 'show the day as the Mac has it, with no mark',
      actual: shown(),
      expected: { sequence: 1, asOf: '2030-04-08 10:00', saved: false },
    })

    state.applyView({ ...view(4), asOf: '2030-04-08 10:30' })
    state.refresh()
    await wait()
    reads[2].resolve(savedCopy(1, '2030-04-08 10:00'))
    await wait()
    assert({
      given: 'the Mac going out of reach while the page shows a newer day than the saved copy',
      should: 'keep what the Mac last gave this page, and mark it',
      actual: shown(),
      expected: { sequence: 4, asOf: '2030-04-08 10:30', saved: true },
    })

    state.refresh()
    await wait()
    reads[3].resolve(savedCopy(1, '2030-04-08 10:00'))
    await wait()
    assert({
      given: 'another read that brings the same saved copy',
      should: 'leave the marked day as it is',
      actual: shown(),
      expected: { sequence: 4, asOf: '2030-04-08 10:30', saved: true },
    })

    state.notice({ type: 'resume' })
    await wait()
    reads[4].resolve({ ...view(5), asOf: '2030-04-08 11:00' })
    await wait()
    assert({
      given: 'the Mac answering again',
      should: 'drop the mark with the fresh day',
      actual: shown(),
      expected: { sequence: 5, asOf: '2030-04-08 11:00', saved: false },
    })
  } finally {
    state.stop()
  }
})
