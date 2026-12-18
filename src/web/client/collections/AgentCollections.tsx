import { useEffect, useState } from 'react'
import type { Overview } from '../../../service/handler/collections/types.ts'
import { getAccess, request, view, sharing, errorText, type Go } from './api.ts'
export function AgentCollections({ agent, navigate }: { agent: string; navigate: Go }) {
  const [data, set] = useState<Overview>()
  const [issue, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void request<Overview>('', undefined, controller.signal)
      .then(set)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [])
  const rows = getAccess(data?.collections ?? [], agent)
  return (
    <section className="skc-select">
      <div className="skc-pair skc-head">
        <h2>Collections</h2>
        <button className="skc-link" onClick={() => navigate(sharing() + '?agent=' + encodeURIComponent(agent))}>
          Share collections
        </button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {data && !rows.length && <p>No collections shared yet.</p>}
      {rows.map((c) => (
        <button key={c.id} className="skc-line" onClick={() => navigate(view(c.id))}>
          <strong>{c.name}</strong>
          <small>{c.access.find((g) => g.agent === agent)?.status ?? 'Waiting for sync'}</small>
        </button>
      ))}
    </section>
  )
}
