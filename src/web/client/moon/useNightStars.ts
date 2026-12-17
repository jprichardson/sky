import { type RefObject, useLayoutEffect, useState } from 'react'
import { type Box, inBox, placeStars, type Star } from './stars.ts'

export interface NightStars {
  /** Over the header, which stays while the page scrolls. From the workspace's corner. */
  header: Star[]
  /** Over the summary's opening, scrolling with it. From the opening's corner. */
  page: Star[]
  /** The moon's middle and width, from the workspace's corner, for the light round it */
  moon: { x: number; y: number; size: number } | null
}

const NONE: NightStars = { header: [], page: [], moon: null }
/** What a star keeps off: the header's controls, a notice, and each block of words as far as its longest line. */
const CONTROLS = '.sky-search-field, .sky-head .sky-title, .sky-head .sky-tabs'
const NOTICE = '.sky-summary-stale'
const WORDS = '.sky-summary-kicker, h1, .sky-summary-story, .sky-summary-sources, .sky-moon-mark-words'

/** A paragraph's own box runs on under the moon beside it; its words do not. */
const wordsOf = (element: Element) => {
  const range = document.createRange()
  range.selectNodeContents(element)
  const lines = [...range.getClientRects()].filter((line) => line.width > 0)
  if (!lines.length) return []
  const left = Math.min(...lines.map((line) => line.left))
  const top = Math.min(...lines.map((line) => line.top))
  const right = Math.max(...lines.map((line) => line.right))
  const bottom = Math.max(...lines.map((line) => line.bottom))
  return [new DOMRect(left, top, right - left, bottom - top)]
}

/**
 * The sky round a day's moon, with a star for each message that got an answer. It reaches from the top of the window
 * to just below the moon, and the stars are placed again when the page changes shape.
 * `reach` is how far from its middle the moon keeps the sky to itself, as a share of its picture's width.
 */
export function useNightStars(
  mark: RefObject<HTMLElement | null>,
  workspace: HTMLElement | null,
  count: number,
  reach: number,
): NightStars {
  const [stars, setStars] = useState(NONE)
  useLayoutEffect(() => {
    const opening = mark.current?.closest<HTMLElement>('.sky-summary-opening')
    const scroller = mark.current?.closest<HTMLElement>('.sky-scroll')
    if (!workspace || !opening || !scroller) return
    const place = () => {
      const art = mark.current?.querySelector('.sky-moon-mark-art')
      if (!mark.current || !art) return
      const frame = workspace.getBoundingClientRect()
      const scrolled = scroller.scrollTop
      const inHeader = (rect: DOMRect): Box => ({
        left: rect.left - frame.left,
        right: rect.right - frame.left,
        top: rect.top - frame.top,
        bottom: rect.bottom - frame.top,
      })
      const inPage = (rect: DOMRect): Box => {
        const box = inHeader(rect)
        return { ...box, top: box.top + scrolled, bottom: box.bottom + scrolled }
      }
      const controls = [...workspace.querySelectorAll(CONTROLS)]
        .filter((control) => control.checkVisibility({ visibilityProperty: true }))
        .map((control) => inHeader(control.getBoundingClientRect()))
      const words = [
        ...[...scroller.querySelectorAll(NOTICE)].map((notice) => notice.getBoundingClientRect()),
        ...[...opening.querySelectorAll(WORDS)].flatMap(wordsOf),
      ].map(inPage)
      const moon = inPage(art.getBoundingClientRect())
      const size = moon.right - moon.left
      const x = (moon.left + moon.right) / 2
      const y = (moon.top + moon.bottom) / 2
      // The header and the scrolling page meet here, and a star across the line would be cut in two.
      const edge = scroller.getBoundingClientRect().top - frame.top
      const corner = inPage(opening.getBoundingClientRect())
      const placed = placeStars(count, {
        width: frame.width,
        height: inPage(mark.current.getBoundingClientRect()).bottom + 14,
        gap: frame.width < 700 ? 22 : 40,
        seed: 33,
        scale: frame.width < 700 ? 0.7 : 0.95,
        taken: (starX, starY) =>
          starX < 12 ||
          starX > frame.width - 12 ||
          starY < 10 ||
          Math.abs(starY - edge) < 10 ||
          Math.hypot(starX - x, starY - y) < size * reach ||
          controls.some((box) => inBox(box, starX, starY, 10)) ||
          words.some((box) => inBox(box, starX, starY, 16)),
      })
      setStars({
        moon: { x, y, size },
        header: placed.filter((star) => star.y < edge),
        page: placed
          .filter((star) => star.y >= edge)
          .map((star) => ({ ...star, x: star.x - corner.left, y: star.y - corner.top })),
      })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(workspace)
    observer.observe(opening)
    return () => observer.disconnect()
  }, [mark, workspace, count, reach])
  return stars
}
