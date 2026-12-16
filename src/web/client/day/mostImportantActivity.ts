/**
 * Keeps the service aware that a Most Important creation dialog is open, so
 * automatic restarts wait until the composer closes, saves, or leaves the page.
 *
 * Browsers fire `visibilitychange` (to `hidden`) alongside `pagehide` when
 * reloading or closing a tab — in Chromium, after `pagehide`. Renewing only
 * when visible, aborting in-flight renewals on release, and allocating a fresh
 * session ID after bfcache restores prevent a closing page from re-acquiring
 * its own restart blocker.
 */

const RENEW_INTERVAL_MS = 20_000

export interface MostImportantActivityPayload {
  id: string
  active: boolean
}

export interface MostImportantActivitySendOptions {
  keepalive: boolean
  signal?: AbortSignal
}

/** The browser APIs the activity lease touches; a test supplies its own. */
export interface MostImportantActivityHost {
  newId(): string
  visible(): boolean
  send(ymd: string, body: MostImportantActivityPayload, options: MostImportantActivitySendOptions): void
  every(listener: () => void, ms: number): () => void
  onPageHide(listener: () => void): () => void
  onPageShow(listener: () => void): () => void
  onVisibilityChange(listener: () => void): () => void
}

const browser = (onServerReleased?: (id: string) => void): MostImportantActivityHost => ({
  newId: () => crypto.randomUUID(),
  visible: () => document.visibilityState === 'visible',
  send: (ymd, body, options) => {
    void fetch(`/day/${ymd}/mi/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: options.keepalive,
      signal: options.signal,
    })
      .then(async (response) => {
        if (!response.ok || !body.active) return
        const data = (await response.json().catch(() => null)) as { active?: boolean } | null
        if (data?.active === false) onServerReleased?.(body.id)
      })
      .catch(() => {})
  },
  every: (listener, ms) => {
    const timer = setInterval(listener, ms)
    return () => clearInterval(timer)
  },
  onPageHide: (listener) => {
    window.addEventListener('pagehide', listener)
    return () => window.removeEventListener('pagehide', listener)
  },
  onPageShow: (listener) => {
    window.addEventListener('pageshow', listener)
    return () => window.removeEventListener('pageshow', listener)
  },
  onVisibilityChange: (listener) => {
    document.addEventListener('visibilitychange', listener)
    return () => document.removeEventListener('visibilitychange', listener)
  },
})

/** Hold the Most Important creation activity lease until the returned function is called. */
export function holdMostImportantActivity(ymd: string, host?: MostImportantActivityHost): () => void {
  let stopped = false
  let activeId: string | null = null
  let renewAbort: AbortController | null = null
  const activeHost =
    host ??
    browser((id) => {
      if (activeId === id) activeId = null
    })

  const renew = () => {
    if (stopped || !activeId || !activeHost.visible()) return
    renewAbort?.abort()
    renewAbort = new AbortController()
    activeHost.send(ymd, { id: activeId, active: true }, { keepalive: false, signal: renewAbort.signal })
  }

  const start = () => {
    if (stopped || activeId) return
    activeId = activeHost.newId()
    renew()
  }

  const release = () => {
    renewAbort?.abort()
    renewAbort = null
    if (!activeId) return
    const id = activeId
    activeId = null
    activeHost.send(ymd, { id, active: false }, { keepalive: true })
  }

  const onPageShow = () => {
    if (stopped || !activeHost.visible()) return
    if (activeId) renew()
    else start()
  }

  const onVisibilityChange = () => {
    if (activeHost.visible()) renew()
  }

  start()
  const stopInterval = activeHost.every(renew, RENEW_INTERVAL_MS)
  const unPageHide = activeHost.onPageHide(release)
  const unPageShow = activeHost.onPageShow(onPageShow)
  const unVisibility = activeHost.onVisibilityChange(onVisibilityChange)

  return () => {
    stopped = true
    stopInterval()
    unPageHide()
    unPageShow()
    unVisibility()
    release()
  }
}
