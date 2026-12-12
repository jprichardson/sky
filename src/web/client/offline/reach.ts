/**
 * Whether the Mac is in reach, as the app's worker last said.
 *
 * The worker sees every read a page makes. When one stops getting the Mac's own answer it tells
 * that page, once, and once more when the Mac answers it again (savedApp.ts). The shell shows it
 * on every screen; the day, which also knows when its copy was saved, says it itself.
 * On the Mac that runs Sky there is no worker, and so never a word.
 */

let away = false
const listeners = new Set<() => void>()
let following = false

/** What the worker posts to a page. */
export interface ReachWord {
  sky: 'reach'
  away: boolean
}

function isReachWord(data: unknown): data is ReachWord {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as ReachWord).sky === 'reach' &&
    typeof (data as ReachWord).away === 'boolean'
  )
}

/** Takes the worker's word. Anything else a page is posted is left alone. */
export function heardFromWorker(data: unknown): void {
  if (!isReachWord(data) || data.away === away) return
  away = data.away
  for (const listener of listeners) listener()
}

export const reach = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  /** True while what the pages read is not coming from the Mac */
  away: (): boolean => away,
}

/** Starts listening to the worker. A page calls it once, when it starts. */
export function followReach(): void {
  if (following || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  following = true
  navigator.serviceWorker.addEventListener('message', (event) => heardFromWorker(event.data))
}
