import { useCallback, useEffect, useRef, useState } from 'react'
import type { Tonight } from '#lib/needsResponse/store.ts'

/**
 * Messages trickle in all day, and a list cleared for the third time in an hour is not an event.
 * The whole-screen moon waits for this many more answers before it rises again.
 */
export const ANSWERS_BETWEEN = 5

/** The last spark has landed and the banner's moon is on its way up. */
const AFTER_LAST_MS = 700
const KEY = 'sky-moonrise'

interface Risen {
  day: string
  answered: number
}

/** Whether clearing the list now is worth the whole screen, given when it last rose on this device. */
export function moonRises(now: Risen, last: Risen | null): boolean {
  return now.answered - (last?.day === now.day ? last.answered : 0) >= ANSWERS_BETWEEN
}

function lastRisen(): Risen | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Risen | null
  } catch {
    return null
  }
}

function remember(risen: Risen) {
  try {
    localStorage.setItem(KEY, JSON.stringify(risen))
  } catch {
    // Private windows may refuse storage; the moon then only forgets it has risen.
  }
}

/** Someone typing, or with a dialog open, keeps the screen they are using. */
const occupied = () =>
  Boolean(
    document.querySelector('[role="dialog"]') ||
    document.activeElement?.closest('input, textarea, select, [contenteditable="true"]'),
  )

/**
 * Opens the whole-screen moon when the last of today's messages is answered while the page is watched: by a tick
 * here, or by a reply Sky finds. `left` is null until the list has loaded.
 */
export function useMoonrise(tonight: Tonight | null, left: number | null) {
  const [open, setOpen] = useState(false)
  const before = useRef<{ day: string; left: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const day = tonight?.day
  const answered = useRef(0)
  answered.current = tonight?.answered ?? 0

  useEffect(() => {
    if (!day || left === null) return
    const last = before.current
    before.current = { day, left }
    // Undo within the moment brings the message back, and the moon stays down.
    clearTimeout(timer.current)
    if (left > 0 || !last || last.day !== day || last.left === 0) return
    timer.current = setTimeout(() => {
      const now = { day, answered: answered.current }
      if (document.hidden || occupied() || !moonRises(now, lastRisen())) return
      remember(now)
      setOpen(true)
    }, AFTER_LAST_MS)
  }, [day, left])
  useEffect(() => () => clearTimeout(timer.current), [])

  const show = useCallback(() => setOpen(true), [])
  const close = useCallback(() => setOpen(false), [])
  return { open, show, close }
}
