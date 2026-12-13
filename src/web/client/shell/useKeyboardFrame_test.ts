import { assert, test } from '#test'
import { keyboardCover } from './useKeyboardFrame.ts'

test('keyboardCover — how much of the page a phone keyboard takes', () => {
  assert({
    given: 'a phone page 714 tall with 377 of it visible above the keyboard',
    should: 'report the 337 the keyboard covers',
    actual: keyboardCover(714, 377, 1),
    expected: 337,
  })
  assert({
    given: 'the whole page visible',
    should: 'report no keyboard',
    actual: keyboardCover(714, 714, 1),
    expected: 0,
  })
  assert({
    given: "a browser's own bar sliding in over 80 of the page",
    should: 'not mistake it for a keyboard',
    actual: keyboardCover(754, 674, 1),
    expected: 0,
  })
  assert({
    given: 'a page zoomed to twice its size, so half of it shows, with no keyboard',
    should: 'report no keyboard',
    actual: keyboardCover(800, 400, 2),
    expected: 0,
  })
  assert({
    given: 'the same zoom with a keyboard up',
    should: 'report what the keyboard covers at the page’s own scale',
    actual: keyboardCover(714, 188.5, 2),
    expected: 337,
  })
})
