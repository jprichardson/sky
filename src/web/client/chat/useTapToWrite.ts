import { type RefObject, useEffect } from 'react'
import { expectKeyboard } from '../shell/useKeyboardFrame.ts'

/** A finger that moves this far, or stays this long, is scrolling or selecting, not tapping. */
const TAP_REACH = 10
const TAP_MS = 500

/**
 * A first tap on the message box, answered by the page instead of the phone.
 *
 * Left alone, a phone answers a tap on a text field at the foot of the page by raising the keyboard and
 * panning the whole page up to the field. Here the page takes its keyboard-up shape first
 * (shell/useKeyboardFrame.ts), then puts the caret in from the tap itself, so the keyboard rises under a
 * field that is already in place and nothing pans. Only a first tap is answered: once the field has the
 * caret, taps go to the phone, which places the caret where the finger lands.
 */
export function useTapToWrite(zone: RefObject<HTMLElement | null>, write: () => void): void {
  useEffect(() => {
    const element = zone.current
    if (!element) return
    let began: { x: number; y: number; at: number } | null = null
    const down = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      began = touch ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp } : null
    }
    const up = (event: TouchEvent) => {
      const from = began
      began = null
      const touch = event.changedTouches[0]
      if (!from || !touch || event.touches.length > 0 || !event.cancelable) return
      if (event.timeStamp - from.at > TAP_MS) return
      if (Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > TAP_REACH) return
      if (!(event.target instanceof Element) || event.target.closest('button, a, input, .sky-chat-attachments')) return
      const field = element.querySelector<HTMLElement>('[role="textbox"]')
      if (!field || field.contains(document.activeElement) || field.closest('[inert]')) return
      // No click follows, so the phone never takes this tap as its own.
      event.preventDefault()
      expectKeyboard()
      write()
    }
    element.addEventListener('touchstart', down, { passive: true })
    element.addEventListener('touchend', up)
    return () => {
      element.removeEventListener('touchstart', down)
      element.removeEventListener('touchend', up)
    }
    // `write` reads a ref and is the same call on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zone])
}
