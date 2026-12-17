import { useEffect, useEffectEvent, useState } from 'react'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import type { BuildCheck } from '../../../service/handler/settings/build.ts'
import type { UpdateSettings } from '../../../service/handler/settings/updates.ts'
import { refusalOf } from './settingsBlocks.tsx'

export const updatesEndpoint = '/settings/_api/updates'
const pollMs = 5000
type Service = 'connecting' | 'running' | 'restarting' | 'offline' | 'unavailable'

function restarting(response: Response) {
  return response.status === 503 && response.headers.has('Retry-After')
}

export function useAbout() {
  const [service, setService] = useState<Service>('connecting')
  const [settings, setSettings] = useState<UpdateSettings>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [build, setBuild] = useState<BuildCheck & { checkedAt: number }>()
  const [checkState, setCheckState] = useState<'checking' | 'ready' | 'failed'>('checking')
  const [request, setRequest] = useState(0)

  // The process may stop before the browser sees the maintenance response.
  const disconnected = useEffectEvent(() => {
    const phase = settings?.event?.phase
    const switching = phase === 'draining' || phase === 'applying' || phase === 'verifying' || phase === 'restoring'
    setService(service === 'restarting' || switching ? 'restarting' : 'offline')
  })

  // Keep the last confirmed values through a switch. A slow read must never overwrite a newer read or save.
  useEffect(() => {
    if (saving) return
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      let delay = pollMs
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
        const response = await fetch(updatesEndpoint, { cache: 'no-store', signal })
        if (controller.signal.aborted) return
        if (restarting(response)) {
          setService('restarting')
          delay = Math.max(pollMs, Number(response.headers.get('Retry-After')) * 1000 || 0)
        } else if (!response.ok) {
          setService('unavailable')
        } else {
          const data: UpdateSettings = await response.json()
          if (controller.signal.aborted) return
          setSettings(data)
          setService('running')
        }
      } catch {
        if (!controller.signal.aborted) disconnected()
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, delay)
      }
    }
    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [saving])

  // The poll reads local HEAD. Contact origin only on open, a new revision, reconnect or Check again.
  const reachable = service === 'running' || service === 'unavailable'
  useEffect(() => {
    if (!reachable) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    async function check() {
      setCheckState('checking')
      try {
        const response = await fetch('/settings/_api/build', { method: 'POST', signal })
        if (controller.signal.aborted) return
        if (restarting(response)) return setService('restarting')
        if (!response.ok) return setCheckState('failed')
        const result: BuildCheck = await response.json()
        if (controller.signal.aborted) return
        setBuild({ ...result, checkedAt: epochMillisecondsNow() })
        setCheckState('ready')
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof TypeError) disconnected()
        else setCheckState('failed')
      }
    }
    void check()
    return () => controller.abort()
  }, [reachable, settings?.buildHead, request])

  async function change(automatic: boolean, migrate: boolean, dismiss?: string) {
    if (!settings) return
    setSaving(true)
    setError(undefined)
    try {
      const response = await fetch(dismiss ? `${updatesEndpoint}/dismiss/${dismiss}` : updatesEndpoint, {
        method: dismiss ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ previous: settings.policy, automatic, migrate }),
        signal: AbortSignal.timeout(15000),
      })
      if (restarting(response)) {
        setService('restarting')
        throw new Error('Sky is restarting. Your change wasn’t applied. Try again when the service returns.')
      }
      const message = await refusalOf(response)
      if (message) throw new Error(message)
      setSettings(await response.json())
    } catch (error) {
      setError(
        error instanceof Error && !(error instanceof TypeError) && !(error instanceof DOMException)
          ? error.message
          : 'Sky could not confirm the change. Reconnect and try again.',
      )
    } finally {
      setSaving(false)
    }
  }

  return {
    service,
    build,
    failed: checkState === 'failed',
    checking: reachable && checkState === 'checking',
    checkAgain: reachable ? () => setRequest((value) => value + 1) : undefined,
    updates: { settings, change, error, disabled: saving || service !== 'running' },
  }
}
