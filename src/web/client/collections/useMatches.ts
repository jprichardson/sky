import { useEffect, useState } from 'react'
import type { Field, Filter, Matches } from '../../../service/handler/collections/types.ts'
import { errorText, request } from './api.ts'

export function useMatches(filter: Filter, q: string, field?: Field, browse = false, refresh?: Filter) {
  const [limit, more] = useState(60)
  const [attempt, retry] = useState(0)
  const key = JSON.stringify({
    ...filter,
    q,
    limit,
    field: field === 'date' || field === 'until' ? undefined : field,
    browse,
  })
  const [result, set] = useState<{ key: string; value?: Matches; issue?: string }>()
  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(
      () => {
        void request<Matches>('search', JSON.parse(key), controller.signal)
          .then((value) => {
            if (!controller.signal.aborted) set({ key, value })
          })
          .catch((e) => {
            if (!controller.signal.aborted) set({ key, issue: errorText(e) })
          })
      },
      q ? 85 : 0,
    )
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [key, attempt, q, refresh])
  return {
    data: result?.key === key ? result.value : undefined,
    issue: result?.key === key ? result.issue : undefined,
    retry: () => retry((n) => n + 1),
    more: () => more((n) => Math.min(50000, n + 100)),
  }
}
