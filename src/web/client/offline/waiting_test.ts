import { assert, test } from '#test'
import { createWaiting, type WaitingChange, type WaitingFile } from './waiting.ts'

/** The list's file kept in memory, as two tabs of one site share it. */
function memoryFile(text: string | null = null) {
  const file = { text, failing: false }
  const store: WaitingFile = {
    read: async () => file.text,
    write: async (next) => {
      if (file.failing) throw new Error('No room left on this device.')
      file.text = next
    },
  }
  return { file, store }
}

const tick = (id: string, text: string, done = true): WaitingChange => ({
  id,
  ymd: '2030-04-08',
  op: 'tick',
  done,
  row: { list: 'Professional Todos', raw: text, text },
})

test('a kept change is written to the device before the page shows it', async () => {
  const { file, store } = memoryFile()
  const waiting = createWaiting(store)
  let told = 0
  waiting.subscribe(() => told++)
  const first = waiting.put(tick('a', 'Review the Atlas outline'))
  assert({
    given: 'a change just made, before the device has written it',
    should: 'not show it as kept yet',
    actual: [waiting.snapshot(), told],
    expected: [[], 0],
  })
  await first
  await waiting.put(tick('b', 'Draft the release note'))

  assert({
    given: 'two changes kept',
    should: 'show both in the order they were made, tell the page each time, and hold the same list in the file',
    actual: [waiting.snapshot().map((change) => change.id), told, JSON.parse(file.text!).length],
    expected: [['a', 'b'], 2, 2],
  })

  await waiting.amend('a', (change) => ({ ...change, problem: { why: 'changed' } }))
  assert({
    given: 'the first one amended',
    should: 'change it where it stands',
    actual: waiting.snapshot().map((change) => [change.id, change.problem?.why ?? null]),
    expected: [
      ['a', 'changed'],
      ['b', null],
    ],
  })

  await waiting.drop('a')
  await waiting.amend('a', (change) => ({ ...change, problem: undefined }))
  assert({
    given: 'a change dropped, then amended by something that still held it',
    should: 'stay gone',
    actual: waiting.snapshot().map((change) => change.id),
    expected: ['b'],
  })
})

test('the list is read afresh before each change, so two tabs never lose each other’s', async () => {
  const { store } = memoryFile()
  const here = createWaiting(store)
  const there = createWaiting(store)
  await here.put(tick('a', 'Review the Atlas outline'))
  await there.put(tick('b', 'Draft the release note'))

  assert({
    given: 'a change kept in each of two tabs',
    should: 'hold both after the second one is written',
    actual: there.snapshot().map((change) => change.id),
    expected: ['a', 'b'],
  })

  await here.load()
  assert({
    given: 'the first tab reading the list again',
    should: 'show the other tab’s change too',
    actual: here.snapshot().map((change) => change.id),
    expected: ['a', 'b'],
  })
})

test('two tabs cannot both transfer the same refused item to a new day', async () => {
  const { store, file } = memoryFile()
  const here = createWaiting(store, { stamp: true })
  const there = createWaiting(store, { stamp: true })
  await here.put({ ...tick('earlier', 'Read Atlas'), problem: { why: 'summarized' } })
  await there.load()
  await here.amend('earlier', () => tick('first', 'Read Atlas'))
  await there.amend('earlier', () => tick('second', 'Read Atlas'))
  assert({
    given: 'two tabs acting on the same old request ID',
    should: 'keep a single newly versioned request and retire the old one in the same write',
    actual: JSON.parse(file.text!).map((item: WaitingChange) => [item.id, item.version]),
    expected: [['first', 2]],
  })
})

test('a list that cannot be written is not shown as kept', async () => {
  const { file, store } = memoryFile()
  const waiting = createWaiting(store)
  await waiting.put(tick('a', 'Review the Atlas outline'))
  file.failing = true

  assert({
    given: 'a device that refuses the write',
    should: 'say so, and leave the list as it was',
    actual: [
      await waiting.put(tick('b', 'Draft the release note')).then(
        () => 'kept',
        (error: Error) => error.message,
      ),
      waiting.snapshot().map((change) => change.id),
    ],
    expected: ['No room left on this device.', ['a']],
  })
})

test('a file cut short stays available for review and cannot be overwritten', async () => {
  const raw = '[{"id":"a","ymd":"2030-0'
  const waiting = createWaiting(memoryFile(raw).store)
  await waiting.load()
  const blocked = await waiting.put(tick('b', 'Another item')).then(
    () => false,
    () => true,
  )

  assert({
    given: 'a saved list that is not whole',
    should: 'report an issue without replaying or replacing the bytes',
    actual: [waiting.snapshot(), !!waiting.issue(), blocked, await waiting.saved()],
    expected: [[], true, true, raw],
  })
})

test('unknown operations stay on disk beside current and original queue entries', async () => {
  const future = { id: 'a', ymd: '2030-04-08', op: 'other', version: 8, payload: 'retain' }
  const { file, store } = memoryFile(JSON.stringify([future, tick('b', 'Original')]))
  const waiting = createWaiting(store, { stamp: true })
  await waiting.load()
  await waiting.put(tick('c', 'Current'))
  await waiting.drop('a')
  const kept = JSON.parse(file.text!)
  assert({
    given: 'a future change from another worker and an old unversioned tick',
    should: 'keep the unknown operation intact, read the original and version new work',
    actual: [kept[0], waiting.snapshot().map((item) => item.id), kept[2].version, !!waiting.issue()],
    expected: [future, ['b', 'c'], 2, true],
  })
})

test('malformed saved metadata stays on disk without reaching the UI or server', async () => {
  const item = tick('a', 'Describe Atlas')
  const raw = [
    { ...item, version: null },
    { ...item, problem: { why: 'refused', message: {} } },
    { ...item, row: { occurrence: -1, text: 'x', list: 'x', raw: 'x' } },
    { ...item, build: 5 },
  ]
  const waiting = createWaiting(memoryFile(JSON.stringify(raw)).store)
  await waiting.load()
  await waiting.drop('a')
  assert({
    given: 'invalid fields on otherwise recognizable changes',
    should: 'allow a copy to be saved without displaying or deleting those rows',
    actual: [waiting.snapshot(), !!waiting.issue(), await waiting.saved()],
    expected: [[], true, JSON.stringify(raw)],
  })
})

test('a change the Mac has answered leaves the page at once, and the device after', async () => {
  const { file, store } = memoryFile()
  const waiting = createWaiting(store)
  await waiting.put(tick('a', 'Review the Atlas outline'))
  await waiting.put(tick('b', 'Draft the release note'))
  const settled = waiting.settle('a')

  assert({
    given: 'a sent change settled, before the device has written that',
    should: 'already be gone from the page, with the file still to follow',
    actual: [waiting.snapshot().map((change) => change.id), JSON.parse(file.text!).length],
    expected: [['b'], 2],
  })

  await settled
  await waiting.settle('b', tick('b', 'Draft the release note', false))
  assert({
    given: 'the write done, and another change settled into the one that follows from it',
    should: 'hold just that one, on the page and in the file',
    actual: [waiting.snapshot(), JSON.parse(file.text!)],
    expected: [[tick('b', 'Draft the release note', false)], [tick('b', 'Draft the release note', false)]],
  })
})
