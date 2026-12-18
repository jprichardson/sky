import { useEffect, useState } from 'react'
import type { ProviderKeyId } from '#shared/ai/llm/providerKeys.ts'

type Availability = 'missing' | 'available' | 'unavailable'

/** Connection settings open in their own tab. Recheck when the person returns to this reply. */
export function useReplyKeyAvailability(provider: ProviderKeyId | undefined): Availability | undefined {
  const [result, setResult] = useState<{ provider: ProviderKeyId; availability: Availability }>()

  useEffect(() => {
    if (!provider) return
    let pending: AbortController | undefined
    const check = async () => {
      if (document.hidden) return
      pending?.abort()
      const controller = new AbortController()
      pending = controller
      let availability: Availability = 'unavailable'
      try {
        const response = await fetch(`/settings/_api/connections/keys/${provider}/configured`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        if (response.ok) {
          const body = (await response.json()) as { configured?: boolean }
          if (typeof body.configured === 'boolean') availability = body.configured ? 'available' : 'missing'
        }
      } catch {
        // Keep the setup route usable when the service cannot confirm the key's presence.
      }
      if (!controller.signal.aborted) setResult({ provider, availability })
    }
    void check()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      pending?.abort()
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [provider])

  return result && result.provider === provider ? result.availability : undefined
}
