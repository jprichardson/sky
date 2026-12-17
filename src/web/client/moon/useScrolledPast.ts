import { type RefObject, useEffect, useState } from 'react'

/** True once the summary's opening has scrolled out of sight, and the day page is an ordinary page again. */
export function useScrolledPast(mark: RefObject<HTMLElement | null>): boolean {
  const [past, setPast] = useState(false)
  useEffect(() => {
    const opening = mark.current?.closest('.sky-summary-opening')
    const root = mark.current?.closest('.sky-scroll')
    if (!opening || !root) return
    const observer = new IntersectionObserver(([entry]) => setPast(!entry.isIntersecting), { root })
    observer.observe(opening)
    return () => observer.disconnect()
  }, [mark])
  return past
}
