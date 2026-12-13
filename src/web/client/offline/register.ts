import { sendWaitingNow } from '../day/sendWaiting.ts'
import { followReach } from './reach.ts'
import { standInFor } from './savedApp.ts'
import { startWaiting } from './waiting.ts'

/** Where the service serves the worker (web/bundle.ts, OFFLINE_WORKER). */
export const WORKER_URL = '/sw.js'

/** The names the Mac that runs Sky answers to for its own browsers (service/handler/localRequest.ts). */
const THIS_MAC = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Whether the page was opened from another device than the Mac that runs Sky: a phone or a second
 * computer, reaching the Mac over the network. Only there can the Mac be out of reach while the
 * page is wanted. On the Mac itself the service is next door, and a saved copy would only hide a
 * restart behind an older app.
 */
export function openedFromAfar(hostname: string): boolean {
  return !THIS_MAC.has(hostname)
}

/**
 * The reads this page has made so far that the worker keeps, each address once. A worker that has
 * just taken the page over was not there to keep their answers, so the page asks for them once more.
 */
export function readsSoFar(
  loaded: ReadonlyArray<Pick<PerformanceResourceTiming, 'name' | 'initiatorType'>>,
  origin: string,
): string[] {
  const kept = (address: string): boolean =>
    standInFor({ method: 'GET', url: address, mode: 'cors', destination: '', headers: new Headers() }, origin)?.read ===
    true
  return [...new Set(loaded.filter((entry) => entry.initiatorType === 'fetch').map((entry) => entry.name))].filter(kept)
}

/** Starts the worker that keeps the app for when the Mac is out of reach (savedApp.ts), and listens to it. */
export function keepAppInReach(): void {
  startWaiting()
  window.addEventListener('online', () => void sendWaitingNow())
  window.addEventListener('pageshow', () => void sendWaitingNow())
  // Only physical interaction counts. Polls, focus changes and background sync never report activity.
  let last = -Infinity
  let pending: ReturnType<typeof setTimeout> | undefined
  const report = () => {
    clearTimeout(pending)
    pending = undefined
    last = performance.now()
    void fetch('/service/interaction', { method: 'POST', keepalive: true }).catch(() => {})
  }
  const interaction = (event: Event) => {
    if (!event.isTrusted) return
    const wait = 15_000 - (performance.now() - last)
    if (wait <= 0) report()
    else pending ??= setTimeout(report, wait)
  }
  window.addEventListener('pagehide', () => {
    if (pending) report()
  })
  for (const name of ['keydown', 'pointerdown', 'wheel', 'touchstart', 'input']) {
    window.addEventListener(name, interaction, { passive: true, capture: true })
  }
  if (!('serviceWorker' in navigator)) return
  followReach()
  // A page open while its worker starts, or is replaced, read everything before that worker could keep it.
  // Without this, a first visit would leave nothing but the day saved until the app is opened again.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const loaded = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
    for (const address of readsSoFar(loaded, location.origin)) void fetch(address).catch(() => {})
  })
  if (!openedFromAfar(location.hostname)) return
  // A worker that fails to start costs nothing: the page works as before and the next visit tries again.
  navigator.serviceWorker
    .register(WORKER_URL, { updateViaCache: 'none' })
    .then((registration) => {
      const check = () => void registration.update().catch(() => {})
      window.addEventListener('online', check)
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) check()
      })
    })
    .catch(() => {})
}
