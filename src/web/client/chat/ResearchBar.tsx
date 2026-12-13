import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { ResearchProgress } from '#universal/ai/researchProgress.ts'
import type { Chat } from './chat.tsx'

export function ResearchBar({ chat, progress }: { chat: Chat; progress: ResearchProgress }) {
  const [requested, setRequested] = useState(false)
  const [error, setError] = useState<string>()
  const [hidden, setHidden] = useState(false)
  const { estimated, completed, calls, phase } = progress
  const done = phase === 'done'
  const percent = done ? 100 : Math.min(99, Math.round((100 * completed) / estimated))
  const wrapping = phase === 'wrapping' || requested
  const pending = chat.state.approvals.length > 0

  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setHidden(true), 4000)
    return () => clearTimeout(timer)
  }, [done])

  async function wrapUp() {
    setRequested(true)
    setError(undefined)
    try {
      const response = await fetch(`/chat/${chat.state.id}/wrap-up`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ researchId: progress.id }),
      })
      if (response.ok) return
      const body = await response.json()
      setError(body.message ?? 'Could not wrap up this research. Try again.')
    } catch {
      setError('Could not reach Sky to wrap up this research. Try again.')
    }
    setRequested(false)
  }

  if (hidden) return null
  const title = done
    ? 'Research complete'
    : chat.stopping
      ? 'Stopping…'
      : phase === 'writing'
        ? 'Writing your answer'
        : wrapping
          ? 'Wrapping up'
          : 'Researching'
  const steps = done ? `${completed} steps` : `${completed} of ~${estimated} steps`
  const canWrap = phase === 'researching' && !requested && !chat.stopping
  return (
    <section className="sky-plan-bar sky-research-bar" aria-label="Research progress">
      <div className="sky-research-copy">
        <div className="sky-plan-status">
          <span role="status">{title}</span>
          <span className="sky-research-percent">{percent}%</span>
        </div>
        <div
          className="sky-research-track"
          role="progressbar"
          aria-label="Estimated research progress"
          aria-valuenow={percent}
          aria-valuetext={done ? '100% complete' : `About ${percent}%, ${completed} of an estimated ${estimated} steps`}
        >
          <div style={{ width: `${percent}%` }} />
        </div>
        <div
          className="sky-plan-count"
          title="Parallel calls count as one step. The estimate changes as Sky finds new sources and includes writing the answer."
        >
          {steps} · {calls} tool {calls === 1 ? 'call' : 'calls'}
        </div>
        {canWrap && pending && <span className="sky-plan-hint">Review the pending request to continue.</span>}
        {canWrap && error && <span role="alert">{error}</span>}
      </div>
      {canWrap && (
        <Button
          variant="primary"
          size="sm"
          onClick={() => void wrapUp()}
          disabled={pending}
          title="Finish the current calls and answer with what Sky has found so far"
        >
          Wrap it up
        </Button>
      )}
    </section>
  )
}
