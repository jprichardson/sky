import { assert, test } from '#test'
import { composerRoom } from './useComposerRoom.ts'

const LINE = 27

test('composerRoom — how tall the message box may grow beside the conversation', () => {
  assert({
    given: 'one line written and 150 of conversation showing',
    should: 'leave the conversation its strip and give the rest to the message, in whole lines',
    // 27 + 150 - 40 = 137, which is five lines and a little of a sixth.
    actual: composerRoom(27, 150, 0, LINE),
    expected: 5 * LINE,
  })
  assert({
    given: 'the same column once four lines are written, the conversation that much shorter',
    should: 'give the same answer, so the box does not chase its own text',
    actual: composerRoom(4 * LINE, 150 - 3 * LINE, 0, LINE),
    expected: 5 * LINE,
  })
  assert({
    given: 'eight lines that already run 64 past the column, the conversation squeezed to nothing',
    should: 'bring the box back to what fits with the strip above it',
    // 216 + 0 - 64 - 40 = 112, four whole lines.
    actual: composerRoom(8 * LINE, 0, 64, LINE),
    expected: 4 * LINE,
  })
  assert({
    given: 'a column with no room at all',
    should: 'still leave three lines to write in',
    actual: composerRoom(LINE, 0, 200, LINE),
    expected: 3 * LINE,
  })
  assert({
    given: 'a tall window',
    should: 'report far more than the eight lines the stylesheet allows, which then decide',
    actual: composerRoom(LINE, 700, 0, LINE) > 8 * LINE,
    expected: true,
  })
})
