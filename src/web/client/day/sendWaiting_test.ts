import { assert, test } from '#test'
import { ACK_HEADER } from '../../protocol.ts'
import { createWaiting, type WaitingChange } from '../offline/waiting.ts'
import type { DayData, DayItem } from './day.tsx'
import { createSendQueue, type Sending, sendWaiting } from './sendWaiting.ts'

const DAY = '2030-04-08'
const LIST = 'Professional Todos'

const row = (text: string, more: Partial<DayItem> = {}): DayItem => ({
  text,
  done: false,
  category: 'Professional',
  time: null,
  link: null,
  list: LIST,
  raw: text,
  occurrence: 0,
  revision: `rev-${text}`,
  ...more,
})

function day(todos: DayItem[], summarized = false, reminders: DayItem[] = []): DayData {
  const ref = { ymd: DAY, label: 'Monday', meta: 'Mon 04-08', dayRelativePath: `time/${DAY}/day.md` }
  return {
    today: ref,
    day: { ...ref, dateLabel: 'Monday, April 8, 2030' },
    days: [ref],
    due: null,
    section: null,
    chats: [],
    summary: null,
    record: {
      started: '08:00',
      summarized,
      mostImportant: [],
      commitments: [],
      todos,
      reminders,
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

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

/** A Mac whose answers the test scripts, the changes waiting for it, and what the page was shown. */
async function mac(changes: WaitingChange[], answer: (path: string, body: any) => Response | Promise<Response>) {
  let text: string | null = null
  const waiting = createWaiting({ read: async () => text, write: async (next) => void (text = next) })
  for (const change of changes) await waiting.put(change)
  const asked: Array<{ path: string; body: any }> = []
  const shown: DayData[] = []
  const to: Sending & { now: DayData | null } = {
    waiting,
    now: null,
    post: async (path, body, change) => {
      asked.push({ path, body })
      const response = await answer(path, body)
      if (response.ok) response.headers.set(ACK_HEADER, change.id)
      return response
    },
    read: async () => to.now,
    show: (view) => void shown.push(view),
  }
  return { to, waiting, asked, shown }
}

const tick = (id: string, text: string, done = true): WaitingChange => ({
  id,
  ymd: DAY,
  op: 'tick',
  done,
  row: { list: LIST, raw: text, occurrence: 0, revision: `rev-${text}`, text },
})
const add = (id: string, text: string, done?: boolean): WaitingChange => ({
  id,
  ymd: DAY,
  op: 'add',
  input: { kind: 'todos', text, category: 'Professional' },
  ...(done ? { done } : {}),
})

test('waiting changes go to the Mac in the order they were made, through the day’s own routes', async () => {
  const after = day([row('Review the Atlas outline', { done: true }), row('Book the hotel')])
  const { to, waiting, asked, shown } = await mac(
    [
      tick('a', 'Review the Atlas outline'),
      add('11111111-1111-4111-8111-111111111111', 'Book the hotel'),
      { id: 'c', ymd: DAY, op: 'clear', row: { list: 'Reminders', raw: 'Drink water', text: 'Drink water' } },
    ],
    (path) => json(path.endsWith('/item') ? after : { view: after }),
  )
  await sendWaiting(to)

  assert({
    given: 'a tick, a new row and a cleared reminder waiting, and a Mac that takes each',
    should: 'send each as the page would, with the row’s address or the request’s id',
    actual: asked,
    expected: [
      {
        path: `/day/${DAY}/item`,
        body: {
          list: LIST,
          raw: 'Review the Atlas outline',
          occurrence: 0,
          revision: 'rev-Review the Atlas outline',
          done: true,
        },
      },
      {
        path: `/day/${DAY}/item/add`,
        body: {
          kind: 'todos',
          text: 'Book the hotel',
          category: 'Professional',
          requestId: '11111111-1111-4111-8111-111111111111',
        },
      },
      { path: `/day/${DAY}/item/delete`, body: { list: 'Reminders', raw: 'Drink water' } },
    ],
  })

  assert({
    given: 'every one taken',
    should: 'leave nothing waiting, and show the page each day the Mac answered with',
    actual: [waiting.snapshot(), shown.length],
    expected: [[], 3],
  })
})

test('when the Mac stops answering, what is left keeps waiting', async () => {
  let reachable = true
  const { to, waiting, asked } = await mac(
    [tick('a', 'Review the Atlas outline'), tick('b', 'Draft the release note'), tick('c', 'Send the checklist')],
    () => {
      if (!reachable) throw new TypeError('Failed to fetch')
      reachable = false
      return json(day([]))
    },
  )
  await sendWaiting(to)

  assert({
    given: 'a connection lost after the first change',
    should: 'stop there with the other two still waiting, unmarked',
    actual: [asked.length, waiting.snapshot().map((change) => [change.id, change.problem ?? null])],
    expected: [
      2,
      [
        ['b', null],
        ['c', null],
      ],
    ],
  })

  const trouble = await mac([tick('a', 'Review the Atlas outline')], () => json({ message: 'Bad gateway' }, 502))
  await sendWaiting(trouble.to)
  assert({
    given: 'a server in trouble rather than a refusal',
    should: 'keep the change waiting too',
    actual: trouble.waiting.snapshot().map((change) => [change.id, change.problem ?? null]),
    expected: [['a', null]],
  })
})

test('a refused change is kept and says why, and the rest still go', async () => {
  const changed = day([row('Review the Atlas outline, with the team'), row('Draft the release note', { done: true })])
  const { to, waiting } = await mac(
    [tick('a', 'Review the Atlas outline'), tick('b', 'Draft the release note')],
    (_path, body) =>
      body.raw === 'Review the Atlas outline'
        ? json({ error: 'An item or its notes changed. Review the refreshed day and select again.' }, 409)
        : json(changed),
  )
  to.now = changed
  await sendWaiting(to)

  assert({
    given: 'a tick for a row whose words changed on the Mac, then one the Mac takes',
    should: 'keep the first, marked as changed with the Mac’s words, and send the second',
    actual: waiting.snapshot(),
    expected: [
      {
        ...tick('a', 'Review the Atlas outline'),
        problem: {
          why: 'changed',
          message: 'An item or its notes changed. Review the refreshed day and select again.',
        },
      },
    ],
  })

  const closed = day([row('Review the Atlas outline')], true)
  const summary = await mac([tick('a', 'Review the Atlas outline'), add('b', 'Book the hotel')], () =>
    json({ error: 'This day has a saved summary.', view: closed }, 409),
  )
  await sendWaiting(summary.to)
  assert({
    given: 'a tick and a new row for a day that got its summary',
    should: 'mark both as stopped by the summary',
    actual: summary.waiting.snapshot().map((change) => [change.id, change.problem?.why]),
    expected: [
      ['a', 'summarized'],
      ['b', 'summarized'],
    ],
  })
})

test('a similar looking row cannot confirm a refused change', async () => {
  const already = day([row('Review the Atlas outline', { raw: '~~Review the Atlas outline~~', done: true })])
  const { to, waiting } = await mac(
    [
      tick('a', 'Review the Atlas outline'),
      { id: 'b', ymd: DAY, op: 'clear', row: { list: 'Reminders', raw: 'Drink water', text: 'Drink water' } },
    ],
    () => json({ error: 'no such item — the day changed under the view' }, 404),
  )
  to.now = already
  await sendWaiting(to)

  assert({
    given: 'a tick whose row is already ticked on the Mac, and a clear whose reminder is already gone',
    should: 'retain both refusals for review without a matching receipt',
    actual: waiting.snapshot().map((item) => item.problem?.why),
    expected: ['changed', 'changed'],
  })

  const unknown = await mac([tick('a', 'Review the Atlas outline')], () => json({ error: 'gone' }, 404))
  await sendWaiting(unknown.to)
  assert({
    given: 'a refusal, and a Mac that then cannot be asked what the day holds',
    should: 'keep the change waiting rather than guess',
    actual: unknown.waiting.snapshot().map((change) => [change.id, change.problem ?? null]),
    expected: [['a', null]],
  })
})

test('a queued write requires confirmation for its own ID and day', async () => {
  const change = add('a', 'Review Atlas')
  const view = day([row('Review Atlas')])
  let headers: Record<string, string> = {}
  let response = view
  const { waiting, to, shown } = await mac([change], () => json(view))
  to.post = async () => Response.json({ view: response }, { headers })
  const lengths: number[] = []
  for (const [id, ymd] of [
    ['', DAY],
    ['b', DAY],
    ['a', '2030-04-09'],
    ['a', DAY],
  ]) {
    headers = id ? { [ACK_HEADER]: id } : {}
    response = { ...view, day: { ...view.day, ymd } }
    await sendWaiting(to)
    lengths.push(waiting.snapshot().length)
  }
  assert({
    given: 'a missing acknowledgment, a different ID, a different day, then a matching receipt',
    should: 'retire the edit and show the server answer only after the matching receipt',
    actual: [lengths, shown.length],
    expected: [[1, 1, 1, 0], 1],
  })
})

test('a late reply cannot settle an edit made while the device waited for confirmation', async () => {
  for (const code of [200, 409]) {
    const first = add('a', 'Review Atlas')
    const later = add('a', 'Review Atlas', true)
    const { to, waiting } = await mac([first], () => json(day([])))
    let calls = 0
    to.post = async () => {
      if (calls++) throw new Error('Disconnected')
      await waiting.amend('a', () => later)
      return Response.json({ view: day([]) }, { status: code, headers: { [ACK_HEADER]: 'a' } })
    }
    await sendWaiting(to)
    assert({
      given: `a delayed ${code} for the original addition after another tab marked it done`,
      should: 'preserve the newer change without marking it as confirmed or refused',
      actual: waiting.snapshot(),
      expected: [later],
    })
  }
})

test('confirmation of an addition cannot authorize a tick on an ambiguous row', async () => {
  const duplicate = day([row('Review Atlas'), row('Review Atlas', { occurrence: 1 })])
  const { waiting, to, asked } = await mac([add('a', 'Review Atlas', true)], () => json({ view: duplicate }))
  await sendWaiting(to)
  assert({
    given: 'two indistinguishable rows in the confirmed day after an offline addition',
    should: 'leave the unresolved completion on the device without ticking either row',
    actual: [asked.length, waiting.snapshot()[0]?.problem?.why],
    expected: [1, 'refused'],
  })
})

test('a row ticked before it could be sent is added, then ticked', async () => {
  const made = row('Book the hotel', { occurrence: 1, revision: 'rev-new' })
  const afterAdd = day([row('Book the hotel', { done: true, raw: '~~Book the hotel~~' }), made])
  const { to, waiting, asked } = await mac(
    [add('11111111-1111-4111-8111-111111111111', 'Book the hotel', true)],
    (path) => (path.endsWith('/add') ? json({ view: afterAdd }) : json(afterAdd)),
  )
  await sendWaiting(to)

  assert({
    given: 'a new row that was ticked while it waited, with an older ticked row of the same words on the day',
    should: 'add it, then tick the row the Mac just made, by that row’s own address',
    actual: [asked.map((request) => request.path), asked[1]?.body, waiting.snapshot()],
    expected: [
      [`/day/${DAY}/item/add`, `/day/${DAY}/item`],
      { list: LIST, raw: 'Book the hotel', occurrence: 1, revision: 'rev-new', done: true },
      [],
    ],
  })
})

test('a send waits for another context holding the send lock and coalesces follow-up triggers', async () => {
  let tail = Promise.resolve()
  const sharedLock = <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work)
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  const order: string[] = []
  const tabFinished = Promise.withResolvers<void>()
  const tabSend = createSendQueue(async () => {
    order.push('tab:start')
    await tabFinished.promise
    order.push('tab:end')
  }, sharedLock)

  let workerRuns = 0
  const workerSecondGate = Promise.withResolvers<void>()
  const workerSend = createSendQueue(async () => {
    const run = ++workerRuns
    order.push(`worker:start:${run}`)
    if (run === 1) {
      await workerSecondGate.promise
      throw new Error('transient')
    }
    order.push(`worker:end:${run}`)
  }, sharedLock)

  const tab = tabSend()
  await Promise.resolve()
  // Multiple triggers while the tab still holds the shared lock share one upcoming worker pass.
  const firstWait = workerSend()
  const sharedWait = workerSend()
  tabFinished.resolve()
  await tab
  await Promise.resolve()
  // Multiple triggers arriving once worker pass #1 has started coalesce into one follow-up pass.
  const followUpA = workerSend()
  const followUpB = workerSend()
  workerSecondGate.resolve()
  await Promise.all([firstWait, sharedWait, followUpA, followUpB])

  assert({
    given: 'a closing tab holding the shared send lock while background sync fires, then repeat triggers mid-send',
    should:
      'wait for the lock, run once after the tab releases it, and coalesce mid-send triggers into one follow-up pass',
    actual: [workerRuns, order],
    expected: [2, ['tab:start', 'tab:end', 'worker:start:1', 'worker:start:2', 'worker:end:2']],
  })
})
