import { Button, Textarea } from '@mantine/core'
import { useEffect, useState } from 'react'
import type {
  AgentChat,
  AgentMessage,
  AssignmentCommand,
  AssignmentDetails,
  AssignmentReport,
  AssignmentSummary,
} from '#lib/agents/assignments.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { Conversation } from './Conversation.tsx'
import { request } from './request.ts'
import './Assignments.css'

const labels = {
  queued: 'Queued',
  working: 'Working',
  waiting: 'Needs input',
  review: 'Ready for review',
  approved: 'Approved',
  canceled: 'Canceled',
  paused: 'Paused',
  failed: 'Needs attention',
}

function Status({ item }: { item: AssignmentSummary }) {
  return (
    <span className="sky-assignment-state" data-state={item.status}>
      {labels[item.status]}
    </span>
  )
}

type Submit = (command: AssignmentCommand) => Promise<boolean>

function Review({
  item,
  submit,
  busy,
  notebook,
  openWork,
}: {
  item: AssignmentDetails
  submit: Submit
  busy: boolean
  notebook?: string
  openWork?: (id: string) => void
}) {
  const [feedback, setFeedback] = useState('')
  const [canceling, setCanceling] = useState(false)
  const { id, revision, status } = item
  const decision = (action: 'cancel' | 'retry' | 'approve') => submit({ id, revision, action })
  const canRespond = !openWork && (status === 'review' || status === 'waiting')
  return (
    <article className="sky-assignment-review">
      <div className="sky-assignment-heading">
        <h3>
          {openWork ? (
            <button
              className="sky-agent-work-link"
              onClick={() => openWork(id)}
              aria-label={'View work · ' + item.title}
            >
              {item.title} ›
            </button>
          ) : (
            item.title
          )}
        </h3>
        <Status item={item} />
      </div>
      <p aria-live="polite">{item.summary}</p>
      {!openWork && (
        <details>
          <summary>Brief{item.due && ' · Due ' + item.due}</summary>
          <div className="sky-assignment-text">{item.brief}</div>
          {item.feedback && (
            <>
              <strong>Your feedback</strong>
              <div className="sky-assignment-text">{item.feedback}</div>
            </>
          )}
        </details>
      )}
      {item.draft && (
        <div className="sky-assignment-draft">
          <h3>{status === 'approved' ? 'Approved draft' : status === 'review' ? 'Draft' : 'Latest draft'}</h3>
          {/* Guest output stays inert. Embedded images or links must never issue requests from the owner’s browser. */}
          <div className="sky-assignment-text">{item.draft}</div>
        </div>
      )}
      {canRespond && (
        <Textarea
          label={status === 'waiting' ? 'Your answer' : 'Feedback for a revision'}
          autosize
          minRows={2}
          maxRows={10}
          maxLength={4000}
          disabled={busy}
          value={feedback}
          onChange={(event) => setFeedback(event.currentTarget.value)}
        />
      )}
      <div className="sky-agent-buttons">
        {status === 'review' && (
          <Button variant="primary" disabled={busy || !!feedback.trim()} onClick={() => void decision('approve')}>
            Approve draft
          </Button>
        )}
        {canRespond && (
          <Button
            variant={status === 'waiting' ? 'primary' : 'default'}
            disabled={busy || !feedback.trim()}
            onClick={async () => {
              if (await submit({ action: 'revise', id, revision, feedback })) setFeedback('')
            }}
          >
            {status === 'waiting' ? 'Continue with answer' : 'Request changes'}
          </Button>
        )}
        {status === 'failed' && (
          <Button disabled={busy} onClick={() => void decision('retry')}>
            Retry drafting
          </Button>
        )}
        {notebook && (
          <a href={notebook + 'projects/' + encodeURIComponent(id)} target="_blank" rel="noopener noreferrer">
            View project ↗
          </a>
        )}
        {!openWork && !['approved', 'canceled'].includes(status) && !canceling && (
          <Button variant="subtle" disabled={busy} onClick={() => setCanceling(true)}>
            Cancel assignment
          </Button>
        )}
        {canceling && (
          <>
            <Button disabled={busy} onClick={() => setCanceling(false)}>
              Keep working
            </Button>
            <Button
              disabled={busy}
              color="red"
              onClick={async () => {
                if (await decision('cancel')) setCanceling(false)
              }}
            >
              Confirm cancellation
            </Button>
          </>
        )}
      </div>
      {status === 'review' && <p>Approves this version only. Nothing will be sent or published.</p>}
    </article>
  )
}

interface Props {
  agent: AgentSummary
  ready: boolean
  navigate: (path: string) => void
  notebook?: string
  view: 'Chat' | 'Work' | 'Profile'
  selected: string | null
}

// Poll the live end without discarding earlier pages or remounting their messages.
function latest(current: AgentChat | undefined, page: AgentChat): AgentChat {
  if (!current || !page.turns.length) return page
  const overlap = current.turns.findIndex((turn) => turn.requestId === page.turns[0].requestId)
  if (overlap <= 0) return page
  return { ...page, before: current.before, turns: [...current.turns.slice(0, overlap), ...page.turns] }
}

export function Assignments({ agent, ready, navigate, notebook, view, selected }: Props) {
  const [report, setReport] = useState<AssignmentReport>()
  const [chat, setChat] = useState<AgentChat>()
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, refreshNow] = useState(0)
  const route = '/agents/' + agent.key
  const path = '/' + agent.key
  const active = report?.selected?.id === selected ? report.selected : undefined
  const title = selected ? active?.title || 'Assignment' : view
  const open = (id: string) => navigate(route + '?assignment=' + encodeURIComponent(id))
  useEffect(() => {
    document.title = ['sky', title, agent.name, 'Agents'].join(' · ')
  }, [title, agent.name])
  useEffect(() => {
    setLoadError('')
    setError('')
  }, [view, selected])
  useEffect(() => {
    if (!ready || busy || view === 'Profile') return
    const controller = new AbortController()
    let timer: number
    async function load() {
      let interval = 15000
      try {
        const options = { signal: controller.signal }
        let items: AssignmentSummary[]
        if (view === 'Chat') {
          const page = await request<AgentChat>(path + '/chat', options)
          if (controller.signal.aborted) return
          setChat((current) => latest(current, page))
          items = page.items
          if (page.turns.some((turn) => turn.image?.status === 'creating')) interval = 2500
        } else {
          const data = await request<AssignmentReport>(
            path + '/assignments' + (selected ? '?id=' + encodeURIComponent(selected) : ''),
            options,
          )
          if (controller.signal.aborted) return
          setReport(data)
          items = data.items
        }
        setLoadError('')
        if (items.some((item) => ['working', 'queued'].includes(item.status))) interval = 4000
      } catch (e) {
        if (!controller.signal.aborted) setLoadError(e instanceof Error ? e.message : 'Unable to reach the agent.')
      }
      if (!controller.signal.aborted) timer = window.setTimeout(load, interval)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, ready, busy, view, selected, refresh])
  async function submit(command: AssignmentCommand | AgentMessage) {
    if (busy || !ready) return false
    setBusy(true)
    setError('')
    try {
      const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) }
      if ('text' in command) {
        const page = await request<AgentChat>(path + '/chat', options)
        if (!page.turns.some((turn) => turn.requestId === command.requestId))
          throw new Error('No reply was confirmed. Check the conversation before retrying.')
        setChat((current) => latest(current, page))
      } else {
        const data = await request<AssignmentReport>(path + '/assignments', options)
        if (!data.selected) throw new Error('No change was confirmed. Refresh Work before retrying.')
        setReport(data)
        setChat(
          (current) =>
            current && {
              ...current,
              items: data.items,
              selected: current.selected?.id === data.selected?.id ? data.selected : current.selected,
            },
        )
      }
      setLoadError('')
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The agent did not confirm your request.')
      return false
    } finally {
      setBusy(false)
    }
  }
  async function earlier(before: string) {
    try {
      setError('')
      const page = await request<AgentChat>(path + '/chat?before=' + encodeURIComponent(before))
      setChat((current) =>
        current?.before === before
          ? { ...current, turns: [...page.turns, ...current.turns], before: page.before }
          : current,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load previous messages. Try again.')
    }
  }
  const disabled = busy || !ready || !!loadError
  return (
    <section
      className="sky-assignments"
      aria-label={view + ' with ' + agent.name}
      data-view={view}
      hidden={view === 'Profile' || !ready}
    >
      {loadError && (
        <div role="alert">
          {loadError} <Button onClick={() => refreshNow((n) => n + 1)}>Refresh</Button>
        </div>
      )}
      {view === 'Chat' && !chat && !loadError && <p role="status">Opening chat…</p>}
      {chat && (
        <Conversation
          name={agent.name}
          chat={chat}
          visible={view === 'Chat' && ready}
          disabled={disabled}
          send={submit}
          earlier={earlier}
          open={open}
        >
          {view === 'Chat' && chat.selected && (
            <Review key={chat.selected.id} item={chat.selected} openWork={open} submit={submit} busy={disabled} />
          )}
        </Conversation>
      )}
      {view === 'Work' &&
        (selected ? (
          <>
            <button className="sky-agent-back" onClick={() => navigate(route + '?tab=work')}>
              ‹ All work
            </button>
            {active ? (
              <Review key={active.id} item={active} submit={submit} busy={disabled} notebook={notebook} />
            ) : (
              !loadError && <p role="status">Loading assignment…</p>
            )}
          </>
        ) : !report ? (
          !loadError && <p role="status">Loading work…</p>
        ) : !report.items.length ? (
          <p>
            Ask {agent.name} for a draft in{' '}
            <button className="sky-agent-back" onClick={() => navigate(route)}>
              Chat
            </button>
            . You’ll see progress and drafts here.
          </p>
        ) : (
          report.items.map((item) => (
            <button key={item.id} className="sky-assignment-row" onClick={() => open(item.id)}>
              <span>
                <strong>{item.title}</strong>
                {item.due && <small>Due {item.due}</small>}
                <span>{item.summary}</span>
              </span>
              <Status item={item} />
            </button>
          ))
        ))}
      {error && <div role="alert">{error}</div>}
    </section>
  )
}
