/** Where the stars go: one for each message that got an answer. */

export interface Star {
  x: number
  y: number
  /** Radius of the bright point */
  size: number
}

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** The same numbers in the same order every time, so a star keeps its place from one visit to the next. */
function sequence(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

const TRIES = 12_000
/** After this many misses the sky is full at this spacing, and the next stars may stand closer. */
const CROWDED = 900

/**
 * Scatters stars over an area, clear of what is `taken` and of one another.
 * A star is placed before the next one is thought of, so one more never moves those already there.
 */
export function placeStars(
  count: number,
  area: {
    width: number
    height: number
    gap: number
    seed: number
    /** 1 for a sky that fills a window, less for a small one */
    scale: number
    taken: (x: number, y: number) => boolean
  },
): Star[] {
  const next = sequence(area.seed)
  const stars: Star[] = []
  let gap = area.gap
  let misses = 0
  for (let tries = 0; stars.length < count && tries < TRIES; tries++) {
    const x = next() * area.width
    const y = next() * area.height
    const size = (0.95 + next() ** 2 * 1.35) * area.scale
    if (area.taken(x, y) || stars.some((star) => Math.hypot(star.x - x, star.y - y) < gap)) {
      if (++misses % CROWDED === 0) gap *= 0.8
      continue
    }
    stars.push({ x, y, size })
  }
  return stars
}

export function inBox(box: Box, x: number, y: number, margin = 0): boolean {
  return x > box.left - margin && x < box.right + margin && y > box.top - margin && y < box.bottom + margin
}
