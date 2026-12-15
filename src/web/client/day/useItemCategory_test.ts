import { assert, test } from '#test'
import { ItemCategoryState } from './useItemCategory.ts'

const DAY = '2026-01-27'
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function waitFor(state: ItemCategoryState, predicate: () => boolean): Promise<void> {
  if (predicate()) return Promise.resolve()
  return new Promise((resolve) => {
    const off = state.subscribe(() => {
      if (!predicate()) return
      off()
      resolve()
    })
  })
}

test('ItemCategoryState debounces typing, ignores stale replies, preserves manual choice, and resets on reopen', async () => {
  const calls: string[] = []
  const held = new Map<
    string,
    {
      started: ReturnType<typeof Promise.withResolvers<void>>
      release: ReturnType<typeof Promise.withResolvers<string | null>>
      aborted: boolean
    }
  >()
  const hold = (text: string) => {
    const gate = {
      started: Promise.withResolvers<void>(),
      release: Promise.withResolvers<string | null>(),
      aborted: false,
    }
    held.set(text, gate)
    return gate
  }
  const answers: Record<string, string | null> = {
    'Water the plants': 'Personal',
    'Prepare the Atlas proposal': 'Professional',
    'Sort the storage closet': null,
  }
  const state = new ItemCategoryState(async (_ymd, text, signal) => {
    calls.push(text)
    const gate = held.get(text)
    if (gate) {
      signal.addEventListener('abort', () => {
        gate.aborted = true
      })
      gate.started.resolve()
      return await gate.release.promise
    }
    return text in answers ? answers[text] : 'Professional'
  }, 15)

  try {
    // 1. Empty draft + continuous typing -> no request until debounce settles, classifies only latest text.
    state.update({ text: '', opened: true, busy: false, ymd: DAY })
    await wait(25)
    state.update({ text: 'Water', opened: true, busy: false, ymd: DAY })
    state.update({ text: 'Water the plants', opened: true, busy: false, ymd: DAY })
    const beforePause = [...calls]
    await waitFor(state, () => state.snapshot().category === 'Personal' && state.snapshot().status === 'idle')
    assert({
      given: 'an empty draft followed by continuous typing and a pause',
      should: 'skip empty drafts and classify only the latest words once the pause completes',
      actual: [beforePause, calls, state.snapshot()],
      expected: [[], ['Water the plants'], { category: 'Personal', status: 'idle' }],
    })

    // 2. Stale reply arriving after a newer reply is discarded.
    state.update({ text: '', opened: false, busy: false, ymd: DAY })
    state.update({ text: '', opened: true, busy: false, ymd: DAY })
    const oldGate = hold('Plan the family picnic')
    state.update({ text: 'Plan the family picnic', opened: true, busy: false, ymd: DAY })
    await oldGate.started.promise
    const newerGate = hold('Prepare the Atlas proposal')
    state.update({ text: 'Prepare the Atlas proposal', opened: true, busy: false, ymd: DAY })
    await newerGate.started.promise
    newerGate.release.resolve('Professional')
    await waitFor(state, () => state.snapshot().status === 'idle')
    // Simulate the older Personal answer resolving after the newer Professional answer.
    oldGate.release.resolve('Personal')
    await wait(10)
    assert({
      given: 'an older Personal reply resolving after the newer Professional reply',
      should: 'abort the older request and retain Professional for the latest words',
      actual: [oldGate.aborted, state.snapshot()],
      expected: [true, { category: 'Professional', status: 'idle' }],
    })

    // 3. Manual choice during a pending request blocks further automatic suggestions for this item.
    const manualGate = hold('Review the Atlas budget')
    state.update({ text: 'Review the Atlas budget', opened: true, busy: false, ymd: DAY })
    await manualGate.started.promise
    state.chooseCategory('Personal')
    manualGate.release.resolve('Professional')
    await wait(5)
    const callsBeforeMoreTyping = calls.length
    state.update({ text: 'Review the Atlas budget notes', opened: true, busy: false, ymd: DAY })
    await wait(25)
    assert({
      given: 'a manual category chosen during a pending request, followed by more typing',
      should: 'abort the pending request, keep Personal, and make no further suggestion calls',
      actual: [manualGate.aborted, state.snapshot(), calls.length],
      expected: [true, { category: 'Personal', status: 'idle' }, callsBeforeMoreTyping],
    })

    // 4. Reopening resets manual choice; null category reports unavailable while leaving Professional intact.
    state.update({ text: '', opened: false, busy: false, ymd: DAY })
    state.update({ text: '', opened: true, busy: false, ymd: DAY })
    state.update({ text: 'Sort the storage closet', opened: true, busy: false, ymd: DAY })
    await waitFor(state, () => state.snapshot().status === 'unavailable')
    assert({
      given: 'a fresh draft whose category service returns null',
      should: 'reset the prior manual choice to Professional and mark status unavailable',
      actual: state.snapshot(),
      expected: { category: 'Professional', status: 'unavailable' },
    })

    // 5. Clearing text while a request is in flight discards the late reply.
    state.update({ text: '', opened: false, busy: false, ymd: DAY })
    state.update({ text: '', opened: true, busy: false, ymd: DAY })
    const clearGate = hold('Plan the family picnic')
    state.update({ text: 'Plan the family picnic', opened: true, busy: false, ymd: DAY })
    await clearGate.started.promise
    state.update({ text: '', opened: true, busy: false, ymd: DAY })
    clearGate.release.resolve('Personal')
    await wait(10)
    assert({
      given: 'draft text cleared while its classification is in flight',
      should: 'discard the late reply and keep the default category',
      actual: [clearGate.aborted, state.snapshot()],
      expected: [true, { category: 'Professional', status: 'idle' }],
    })

    // 6. Closing draft before debounce fires (or reminder with opened: false) makes no request.
    const callsBeforeClose = calls.length
    state.update({ text: 'Water the plants', opened: true, busy: false, ymd: DAY })
    state.update({ text: 'Water the plants', opened: false, busy: false, ymd: DAY })
    await wait(25)
    assert({
      given: 'a draft closed before debounce settles and a reminder with opened=false',
      should: 'cancel the pending suggestion with zero requests',
      actual: calls.length,
      expected: callsBeforeClose,
    })
  } finally {
    for (const gate of held.values()) gate.release.resolve(null)
    state.cancel()
  }
})
