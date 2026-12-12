import './OutOfReachStrip.css'

/**
 * The line above every screen while the Mac is out of reach: what the screen shows is what this
 * device saved the last time the Mac answered (offline/reach.ts). A saved day says so itself, with
 * the time it was saved, so it is not said twice there.
 */
export function OutOfReachStrip() {
  return (
    <div className="sky-out-of-reach" role="status">
      <span>Can’t reach your Mac</span>
      <span aria-hidden="true">·</span>
      <span>showing what was saved</span>
    </div>
  )
}
