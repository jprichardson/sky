import { assert, test } from '#test'
import { inBox, placeStars } from './stars.ts'

const words = { left: 10, top: 10, right: 200, bottom: 60 }
const sky = {
  width: 600,
  height: 130,
  gap: 20,
  seed: 5,
  scale: 1,
  taken: (x: number, y: number) => inBox(words, x, y, 4),
}

test('one more answered message adds a star and leaves the others where they are', () => {
  const twelve = placeStars(12, sky)
  const thirty = placeStars(30, sky)
  assert({
    given: 'twelve stars, then thirty in the same sky',
    should: 'keep the first twelve in place, clear of the words and of one another',
    actual: [
      thirty.slice(0, 12),
      thirty.some((star) => inBox(words, star.x, star.y)),
      thirty.some((a, i) => thirty.some((b, j) => i !== j && Math.hypot(a.x - b.x, a.y - b.y) < 12)),
    ],
    expected: [twelve, false, false],
  })
})

test('a very busy day still fits, and a sky with no room gives up', () => {
  assert({
    given: 'a hundred and fifty answers in a small sky, then a sky that is all words',
    should: 'place them all closer together, and place none',
    actual: [placeStars(150, sky).length, placeStars(5, { ...sky, taken: () => true }).length],
    expected: [150, 0],
  })
})
