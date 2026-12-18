import { useEffect, useState } from 'react'
import type { Interpretation } from '../../../service/handler/collections/types.ts'
import { request } from './api.ts'

export function useCollectionQuery(q: string) {
  const [last, set] = useState<Interpretation & { q: string; failed?: boolean }>()
  const result = last?.q === q ? last : undefined
  const pending = q.length >= 3 && !result
  useEffect(() => {
    if (!pending) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)])
      void request<Interpretation>('interpret', { q }, signal)
        .then(({ plan }) => {
          if (!controller.signal.aborted) set({ q, plan })
        })
        .catch(() => {
          if (!controller.signal.aborted) set({ q, plan: null, failed: true })
        })
    }, 260)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [q, pending])
  return { plan: result?.plan, failed: result?.failed, pending, retry: () => set(undefined) }
}
