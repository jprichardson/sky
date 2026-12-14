import { type RefObject, useEffect } from 'react'
import { KEYBOARD_FRAME } from '../shell/useKeyboardFrame.ts'

/** The conversation keeps this much of its last line in view above the message box. */
const KEEP = 40
/** The message box always has room for three lines of writing, however little space there is. */
const LEAST_LINES = 3

/**
 * How tall the message box's text may grow in the column it shares with the conversation.
 *
 * The text's own height, the conversation's height and whatever already spills out of the column add up to
 * the same number however much has been written, so the answer does not chase the text as it grows.
 * It is cut to whole lines, so a full box never shows half a line at its top.
 */
export function composerRoom(textHeight: number, talkHeight: number, spill: number, line: number): number {
  const room = textHeight + talkHeight - spill - KEEP
  return Math.max(LEAST_LINES, Math.floor(room / line)) * line
}

/**
 * Keeps a long message from pushing its own box out of sight.
 *
 * With a phone's keyboard up there is little room between the header and the keys. Left to grow to its usual
 * eight lines, the message box ran past the keys, the conversation above it shrank to nothing, and the phone
 * began panning the page at every keystroke to reach the caret. The box now stops growing while the
 * conversation still has a strip, and scrolls its own text from there. `--sky-composer-room` on the zone
 * carries the height; composer.css reads it, and on a roomy screen the usual eight lines still decide.
 */
export function useComposerRoom(zone: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = zone.current
    const column = element?.parentElement
    if (!element || !column) return
    const fit = () => {
      const text = element.querySelector<HTMLElement>('.sky-composer-text')
      const talk = column.querySelector<HTMLElement>(':scope > .sky-chat-viewport')
      if (!text || !talk) return
      const line = Number.parseFloat(getComputedStyle(text).lineHeight) || 27
      const spill = Math.max(0, column.scrollHeight - column.clientHeight)
      const room = composerRoom(text.offsetHeight, talk.clientHeight, spill, line)
      element.style.setProperty('--sky-composer-room', `${room}px`)
    }
    fit()
    // The column changes with the keyboard and the window; the zone with what is written and attached.
    const observer = new ResizeObserver(fit)
    observer.observe(column)
    observer.observe(element)
    // The keyboard's frame is answered at once: a caret placed in the same tap must find the box in place.
    window.addEventListener(KEYBOARD_FRAME, fit)
    return () => {
      observer.disconnect()
      window.removeEventListener(KEYBOARD_FRAME, fit)
    }
  }, [zone])
}
