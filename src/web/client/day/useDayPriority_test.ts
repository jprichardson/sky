import { assert, test } from '#test'
import type { DayData, DayItem } from './day.tsx'
import { DayPriorityState } from './useDayPriority.ts'

const DAY = '2031-03-17'
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function waitFor(state: DayPriorityState, predicate: () => boolean): Promise<void> {
  if (predicate()) return Promise.resolve()
  return new Promise((resolve) => {
    const off = state.subscribe(() => {
      if (!predicate()) return
      off()
      resolve()
    })
  })
}

const todo = (text: string): DayItem => ({
  text,
  raw: text,
  done: false,
  category: 'Professional',
  time: null,
  link: null,
  list: 'Professional Todos',
})

function makeDay(inputRevision: string, revision?: string): DayData {
  const ref = { ymd: DAY, label: 'Today', meta: 'Mon 03-17', dayRelativePath: `time/${DAY}/day.md` }
  return {
    today: ref,
    day: { ...ref, dateLabel: 'Monday, March 17, 2031' },
    days: [ref],
    due: null,
    section: null,
    chats: [],
    summary: null,
    record: {
      started: '08:00',
      summarized: false,
      mostImportant: [],
      commitments: [],
      todos: [todo('Draft the Atlas brief'), todo('Send the agenda')],
      reminders: [todo('Pause before replying'), todo('Keep the goal in mind')],
      done: [],
      meetings: [],
      events: [],
      videos: [],
      messages: { involved: [], archive: [] },
      notes: [],
      journals: [],
      skipped: 0,
      todoPriority: { source: revision ? 'sky' : 'saved', inputRevision, revision },
    },
  }
}

test('DayPriorityState skips cached revisions, defers during Organize and hidden tabs, and gates loading status', async () => {
  let hidden = false
  const applied: DayData[] = []
  const loadingSeen: boolean[] = []
  const calls: Array<{ ymd: string; group: string; retry: boolean }> = []
  let onRequest: (() => void) | null = null
  let gate: ReturnType<typeof Promise.withResolvers<{ view?: DayData }>> | null = null
  let failNext = false

  const nextCall = () =>
    new Promise<void>((resolve) => {
      onRequest = resolve
    })

  const state = new DayPriorityState({
    settleMs: 5,
    statusAfterMs: 10,
    isHidden: () => hidden,
    request: async (ymd, group, retry) => {
      calls.push({ ymd, group, retry })
      const notify = onRequest
      onRequest = null
      notify?.()
      if (failNext) {
        failNext = false
        throw new Error('Offline')
      }
      if (gate) return await gate.promise
      return { view: makeDay('rev-current', 'rev-current') }
    },
  })
  const unsub = state.subscribe(() => {
    loadingSeen.push(state.snapshot().loading)
  })

  try {
    // 1. Cached ranking (revision === inputRevision): zero fetches, loading never shown.
    state.sync({ day: makeDay('rev-1', 'rev-1'), group: 'todos', paused: false, applyView: (v) => applied.push(v) })
    await wait(20)
    assert({
      given: 'a reloaded day whose ranking revision already matches inputRevision',
      should: 'reuse the saved ranking with zero requests and never flash loading',
      actual: [calls.length, loadingSeen],
      expected: [0, []],
    })

    // 2. Slow model call shows loading after statusAfterMs and clears it on settlement.
    gate = Promise.withResolvers<{ view?: DayData }>()
    state.sync({ day: makeDay('rev-2', 'rev-1'), group: 'todos', paused: false, applyView: (v) => applied.push(v) })
    await waitFor(state, () => state.snapshot().loading)
    const loadingDuringSlow = state.snapshot().loading
    const rankedView = makeDay('rev-2', 'rev-2')
    gate.resolve({ view: rankedView })
    gate = null
    await waitFor(state, () => !state.snapshot().loading)
    assert({
      given: 'an uncached revision whose model call outlasts statusAfterMs',
      should: 'show loading while waiting, apply the returned view, and clear loading once done',
      actual: [calls.length, loadingDuringSlow, state.snapshot().loading, applied.at(-1) === rankedView],
      expected: [1, true, false, true],
    })

    // 3. Organize pause defers priority requests until unpaused.
    state.sync({ day: makeDay('rev-3', 'rev-2'), group: 'todos', paused: true, applyView: (v) => applied.push(v) })
    await wait(20)
    const callsWhileOrganizing = calls.length
    const afterOrganize = nextCall()
    state.sync({ day: makeDay('rev-3', 'rev-2'), group: 'todos', paused: false, applyView: (v) => applied.push(v) })
    await afterOrganize
    assert({
      given: 'a revision change arriving while Organize is active',
      should: 'defer the request while paused and run it once organizing finishes',
      actual: [callsWhileOrganizing, calls.length],
      expected: [1, 2],
    })

    // 4. Hidden tab defers priority requests until the tab becomes visible again.
    hidden = true
    state.sync({ day: makeDay('rev-4', 'rev-3'), group: 'todos', paused: false, applyView: (v) => applied.push(v) })
    await wait(20)
    const callsWhileHidden = calls.length
    hidden = false
    const afterVisible = nextCall()
    state.onVisibilityChange()
    await afterVisible
    assert({
      given: 'a revision change arriving while the tab is hidden',
      should: 'wait for visibilitychange and fetch once the tab becomes visible',
      actual: [callsWhileHidden, calls.length],
      expected: [2, 3],
    })

    // 5. Failure sets failure=true and retry() forces a request with retry: true.
    failNext = true
    state.sync({ day: makeDay('rev-5', 'rev-4'), group: 'todos', paused: false, applyView: (v) => applied.push(v) })
    await waitFor(state, () => state.snapshot().failure)
    const failedState = state.snapshot().failure
    state.retry()
    await waitFor(state, () => !state.snapshot().failure)
    assert({
      given: 'a failed priority check followed by an explicit retry',
      should: 'surface failure, send retry: true on retry(), and clear failure after recovery',
      actual: [failedState, calls.at(-1)?.retry, state.snapshot().failure],
      expected: [true, true, false],
    })
  } finally {
    gate?.resolve({})
    unsub()
    state.cancel()
  }
})
