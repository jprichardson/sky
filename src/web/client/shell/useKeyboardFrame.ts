import { useEffect } from 'react'

/** Taller than a browser's own bars sliding in and out, shorter than any phone keyboard. */
const KEYBOARD_MIN = 150
/** A keyboard reports in well inside this after the tap that asked for it. Past it, none is coming. */
const EXPECT_MS = 900

/**
 * How much of the page's height an on-screen keyboard covers, 0 without one.
 * Zooming in also shows less of the page, so what is visible is measured at the page's own scale.
 */
export function keyboardCover(pageHeight: number, visibleHeight: number, scale: number): number {
  const cover = pageHeight - visibleHeight * scale
  return cover > KEYBOARD_MIN ? cover : 0
}

/** Screens that follow the keyboard right now. */
let following = 0
/** The wait for a keyboard a tap asked for. */
let expecting = 0
/** The last tap that asked for a keyboard got none: a hardware keyboard is in use. */
let unanswered = false

/** A keyboard's height is remembered per page size: a browser tab and the installed app differ, as do phones. */
const rememberedAs = (root: HTMLElement) => `sky-keyboard:${window.innerWidth}x${root.clientHeight}`

/** Sent on the window each time the frame changes, for a part that sizes itself to the room it then has. */
export const KEYBOARD_FRAME = 'sky-keyboard-frame'

function frame(root: HTMLElement, height: number | null): void {
  if (height === null) {
    root.style.removeProperty('--sky-visible-height')
    delete root.dataset.keyboard
  } else {
    root.style.setProperty('--sky-visible-height', `${height}px`)
    root.dataset.keyboard = ''
  }
  // Heard at once, not at the next drawing: the caret may be placed in the same breath, and where the
  // field sits at that moment is what the phone goes by.
  window.dispatchEvent(new Event(KEYBOARD_FRAME))
}

/**
 * A tap is about to raise the keyboard: give the page its keyboard-up shape now, from the height the
 * keyboard had last time.
 *
 * The phone decides whether to pan the page from where the field sits as the keyboard starts to rise. A
 * page that only reshapes itself once the keyboard reports its height can lose that race by a frame, and
 * then slides in from below. With the field already in place there is nothing for the phone to pan to.
 * Nothing is remembered before the first keyboard, and a tap that raises none gives the page back.
 */
export function expectKeyboard(): void {
  const root = document.documentElement
  if (following === 0 || unanswered || root.dataset.keyboard !== undefined) return
  let cover = 0
  try {
    cover = Number(localStorage.getItem(rememberedAs(root)))
  } catch {
    /* Private storage may be unavailable: the page fits itself when the keyboard reports in. */
  }
  if (!(cover > KEYBOARD_MIN) || cover > root.clientHeight * 0.75) return
  frame(root, root.clientHeight - cover)
  window.clearTimeout(expecting)
  expecting = window.setTimeout(() => {
    expecting = 0
    unanswered = true
    frame(root, null)
  }, EXPECT_MS)
}

/**
 * A phone's keyboard covers the foot of the page without resizing it, so a message box that sits there ends
 * up behind the keys, and the browser shoves the whole page up once typing starts. While a screen that calls
 * this is open, the app's frame ends where the keyboard begins: `--sky-visible-height` on the root element
 * holds that height and `data-keyboard` marks it, for the stylesheets (layout.css, BottomBar.css).
 */
export function useKeyboardFrame(): void {
  useEffect(() => {
    const visual = window.visualViewport
    if (!visual) return
    const root = document.documentElement
    let holding = 0
    // The browser also pans the page to bring the caret above the keys. It may do so a moment after the
    // keyboard is up, and it reports the pan late, so events alone would let the page jump away and back.
    // While the keyboard is up the page is put back on every frame, before a pan can show.
    const hold = () => {
      // Under a point is the phone's own rounding, not a pan.
      if (window.scrollY >= 1 || visual.offsetTop >= 1) window.scrollTo(0, 0)
      holding = requestAnimationFrame(hold)
    }
    const release = () => {
      cancelAnimationFrame(holding)
      holding = 0
      frame(root, null)
    }
    const fit = () => {
      const cover = keyboardCover(root.clientHeight, visual.height, visual.scale)
      if (cover === 0) {
        // A tap's keyboard has not reported in yet: its wait decides.
        if (!expecting) release()
        return
      }
      window.clearTimeout(expecting)
      expecting = 0
      unanswered = false
      try {
        localStorage.setItem(rememberedAs(root), String(Math.round(cover)))
      } catch {
        /* The next keyboard is met without a head start. */
      }
      frame(root, visual.height * visual.scale)
      if (!holding) hold()
    }
    following++
    fit()
    visual.addEventListener('resize', fit)
    return () => {
      visual.removeEventListener('resize', fit)
      following--
      window.clearTimeout(expecting)
      expecting = 0
      release()
    }
  }, [])
}
