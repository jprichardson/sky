import { assert, test } from '#test'
import { heardFromWorker, reach } from './reach.ts'

test('a page takes the worker’s word on whether the Mac is in reach', () => {
  let told = 0
  const off = reach.subscribe(() => told++)
  try {
    heardFromWorker({ sky: 'reach', away: true })
    heardFromWorker({ sky: 'reach', away: true })
    assert({
      given: 'the worker saying twice that the Mac is out of reach',
      should: 'hold that, and tell the screen once',
      actual: [reach.away(), told],
      expected: [true, 1],
    })

    heardFromWorker({ type: 'something else' })
    heardFromWorker('away')
    heardFromWorker(null)
    assert({
      given: 'other things posted to the page',
      should: 'leave the word as it was',
      actual: [reach.away(), told],
      expected: [true, 1],
    })

    heardFromWorker({ sky: 'reach', away: false })
    assert({
      given: 'the worker saying the Mac is back',
      should: 'hold that, and tell the screen',
      actual: [reach.away(), told],
      expected: [false, 2],
    })
  } finally {
    off()
  }
})
