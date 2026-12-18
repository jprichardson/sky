import { useEffect, useId, useState } from 'react'
import { GraphQLBlock } from '../lib/GraphQLBlock.tsx'

export interface TurnQueries {
  turn: number
  queries: string[]
}

export function GraphQLQueries({ queries }: { queries: string[] }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  if (queries.length === 0) return null
  return (
    <div className="sky-queries">
      <button
        type="button"
        className="sky-queries-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" data-open={open}>
          <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        GraphQL queries
      </button>
      <div id={id} hidden={!open} className="sky-queries-body">
        <p>Queries behind this turn’s notebook context. Earlier queries may carry forward between messages.</p>
        {open &&
          queries.map((query, index) => (
            <GraphQLBlock key={`${index}-${query}`} code={query} title={`GraphQL query ${index + 1}`} />
          ))}
      </div>
    </div>
  )
}

const THINKING = ['Thinking it through', 'Working through your question', 'Putting the reply together']
const READING = ['Finding relevant context', 'Looking through your notebook', 'Gathering what matters']

function activityLabel(text: string, seconds: number): string {
  const step = Math.floor(seconds / 8)
  if (text === 'thinking' || text === 'still working') return THINKING[step % THINKING.length]!
  if (text === 'finding what matters for this') return READING[step % READING.length]!
  if (text === 'not reading your notebook') return 'Preparing a reply · notebook closed'
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Query disclosures stay with their user message; the active wait sits below the current reply. */
export function ChatActivity({
  active,
  text,
  queries = [],
}: {
  active: boolean
  text: string | null
  queries?: string[]
}) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!active) return
    const start = performance.now()
    setSeconds(0)
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [active])
  if ((!active || !text) && queries.length === 0) return null
  return (
    <div className="sky-chat-activity" data-active={active || undefined}>
      {active && text && (
        <div className="sky-chat-progress">
          <span className="sky-chat-pulse" aria-hidden="true" />
          <span role="status">{activityLabel(text, seconds)}</span>
          {seconds >= 3 && (
            <span className="sky-chat-elapsed">
              {seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}
            </span>
          )}
        </div>
      )}
      <GraphQLQueries queries={queries} />
    </div>
  )
}
