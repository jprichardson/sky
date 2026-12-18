import { Button, Loader, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { AgentAction, AgentBrief, AgentsReport, AgentSummary } from '#lib/agents/types.ts'
import type { Selection } from '../../../service/handler/collections/types.ts'
import { AgentCollections } from '../collections/AgentCollections.tsx'
import { request as collectionRequest } from '../collections/api.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { AgentPortrait } from './AgentPortrait.tsx'
import { Assignments } from './Assignments.tsx'
import { NewAgent } from './NewAgent.tsx'
import { request } from './request.ts'
import { SharedModels } from './SharedModels.tsx'
import './AgentsMain.css'

const labels = {
  running: 'Running',
  starting: 'Starting',
  failed: 'Needs attention',
  degraded: 'Needs attention',
  stopped: 'Stopped',
  stopping: 'Stopping',
}
const pending = (a: AgentSummary) => a.status === 'starting' || a.status === 'stopping'
const hostBrowser = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)

function State({ agent }: { agent: AgentSummary }) {
  return (
    <span className="sky-agent-state" data-status={agent.status}>
      {pending(agent) ? <Loader size={15} /> : <i />}
      {labels[agent.status]}
    </span>
  )
}

function Profile({
  agent: a,
  control,
  busy,
  available,
  navigate,
}: {
  agent: AgentSummary
  control: (action: AgentAction) => void
  busy: boolean
  available: boolean
  navigate: (path: string) => void
}) {
  const [confirm, ask] = useState(false)
  const ready = a.status === 'running' || a.status === 'degraded'
  const url = 'http://127.0.0.1:' + a.port + '/'
  const params = new URLSearchParams(location.search)
  const selected = params.get('assignment')
  const view = selected || params.get('tab') === 'work' ? 'Work' : params.get('tab') === 'profile' ? 'Profile' : 'Chat'
  return (
    <>
      <header className="sky-agent-title">
        <AgentPortrait agent={a} size={76} />
        <div>
          <h1>{a.name}</h1>
          <div className="sky-agent-role">
            {a.role}
            <State agent={a} />
          </div>
        </div>
        <div className="sky-agent-buttons">
          {ready && hostBrowser && (
            <Button component="a" href={url} target="_blank" rel="noopener noreferrer">
              Open notebook ↗
            </Button>
          )}
          {!pending(a) && available && (
            <>
              {!ready && (
                <Button loading={busy} variant="primary" onClick={() => control('start')}>
                  {a.status === 'failed' ? 'Retry setup' : 'Start agent'}
                </Button>
              )}
              {(ready || a.status === 'failed') && (
                <Button disabled={busy} onClick={() => ask(true)}>
                  Stop agent
                </Button>
              )}
            </>
          )}
        </div>
      </header>
      <nav className="sky-agent-tabs" aria-label={a.name}>
        {(['Chat', 'Work', 'Profile'] as const).map((tab) => (
          <button
            key={tab}
            aria-pressed={tab === view}
            onClick={() => navigate('/agents/' + a.key + (tab === 'Chat' ? '' : '?tab=' + tab.toLowerCase()))}
          >
            {tab}
          </button>
        ))}
      </nav>
      <Assignments
        agent={a}
        ready={ready}
        view={view}
        selected={selected}
        navigate={navigate}
        notebook={hostBrowser ? url : undefined}
      />
      <section className="sky-agent-info" aria-live="polite" hidden={ready && view !== 'Profile'}>
        <h2>{ready ? 'Private workspace' : a.message}</h2>
        {ready ? (
          <>
            <p>
              {a.status === 'degraded'
                ? a.message
                : 'Sky is running in a separate Linux VM with its own notebook and browser profile.'}
            </p>
            <p>
              {hostBrowser ? 'Local address' : 'Open this address on the Sky host'} · {url}
            </p>
          </>
        ) : (
          pending(a) && <p>You can leave this page and return to check progress.</p>
        )}
        <p>Time zone · {a.timezone}</p>
      </section>
      {view === 'Profile' && <SharedModels key={a.key} agent={a} />}
      {view === 'Profile' && <AgentCollections agent={a.key} navigate={navigate} />}
      <div className="sky-agent-brief" hidden={view !== 'Profile'}>
        <h2>Starting brief</h2>
        <p>
          Saved to <code>me/about.md</code> at creation.{' '}
          {ready && hostBrowser ? (
            <a href={url + 'settings/about-me'} target="_blank" rel="noopener noreferrer">
              Edit {a.name}’s current profile ↗
            </a>
          ) : (
            'Edit the profile in the agent’s own Sky under Settings → About me.'
          )}
        </p>
        {(
          [
            ['Responsibilities', a.responsibilities],
            ['Success criteria', a.success],
            ['Personality', a.personality],
          ] as const
        ).map(([label, value]) => (
          <section key={label}>
            <h3>{label}</h3>
            <RenderedHtml className="sky-body sky-rendered" html={renderStatic(value)} />
          </section>
        ))}
      </div>
      <Modal opened={confirm} onClose={() => ask(false)} centered title={'Stop ' + a.name + '?'}>
        <p>Running work will be interrupted. The notebook, data and VM disk will be kept.</p>
        <div className="sky-agent-buttons">
          <Button onClick={() => ask(false)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              ask(false)
              control('stop')
            }}
          >
            Stop agent
          </Button>
        </div>
      </Modal>
    </>
  )
}

export function AgentsMain({ page, navigate }: { page: string; navigate: (path: string) => void }) {
  const [report, setReport] = useState<AgentsReport | null>(null)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0)
  const agent = report?.agents.find((a) => a.key === page)
  const creating = page === 'new'
  const title = creating ? 'New agent' : agent ? '' : 'Agents'
  useEffect(() => {
    if (title) document.title = 'sky · ' + title
  }, [title])
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function load() {
      let interval = 15000
      try {
        const next = await request<AgentsReport>('', { signal: controller.signal })
        if (controller.signal.aborted) return
        setReport(next)
        setLoadError('')
        if (next.agents.some(pending)) interval = 2000
      } catch (error) {
        if (controller.signal.aborted) return
        setLoadError(error instanceof Error ? error.message : 'Could not load agents.')
      }
      if (!creating) timer = window.setTimeout(load, interval)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [revision, creating])
  async function submit(input: AgentBrief | AgentAction, access?: Selection & { revision: string }) {
    setBusy(true)
    setActionError('')
    try {
      const creatingAgent = typeof input !== 'string'
      const result = await request<{ key: string }>(creatingAgent ? '' : '/' + page + '/' + input, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(creatingAgent ? input : {}),
      })
      if (creatingAgent && access) {
        try {
          await collectionRequest('share', { ...access, recipient: { agent: result.key } })
        } catch {
          const params = new URLSearchParams({ agent: result.key, retry: '1' })
          for (const id of access.ids) params.append('id', id)
          navigate('/collections/share?' + params)
          return
        }
      }
      if (creatingAgent) navigate('/agents/' + result.key)
      refresh((n) => n + 1)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not update the agent. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const newAgent = (
    <Button variant="primary" disabled={!report?.available} onClick={() => navigate('/agents/new')}>
      ＋ New agent
    </Button>
  )
  return (
    <main className="sky-main">
      <div className="sky-scroll sky-agents">
        <div className="sky-agents-inner">
          {page && (
            <button className="sky-agent-back" onClick={() => navigate('/agents')}>
              ‹ All agents
            </button>
          )}
          {loadError && (
            <div role="alert">
              {loadError} <Button onClick={() => refresh((n) => n + 1)}>Retry</Button>
            </div>
          )}
          {report?.problems?.map((problem) => (
            <p key={problem} role="alert">
              {problem}
            </p>
          ))}
          {report && !report.available && (
            <p role="alert">
              Sky could not find SmolVM. Install SmolVM on this computer, then reload to create or run an agent.
            </p>
          )}
          {!report && !loadError && <p role="status">Loading agents…</p>}
          {actionError && !creating && <p role="alert">{actionError}</p>}
          {report &&
            (creating ? (
              <NewAgent report={report} busy={busy} save={submit} error={actionError} />
            ) : page ? (
              agent ? (
                <Profile agent={agent} control={submit} busy={busy} available={report.available} navigate={navigate} />
              ) : (
                <p>Agent not found. Return to All agents to choose an existing agent.</p>
              )
            ) : (
              <>
                <header className="sky-agent-title">
                  <h1>Agents</h1>
                  {report.agents.length > 0 && newAgent}
                </header>
                {report.agents.length ? (
                  report.agents.map((a) => (
                    <button key={a.key} className="sky-agent-row" onClick={() => navigate('/agents/' + a.key)}>
                      <AgentPortrait agent={a} />
                      <span>
                        <strong>{a.name}</strong>
                        <small>{a.role}</small>
                      </span>
                      <State agent={a} />
                      <span aria-hidden="true">›</span>
                    </button>
                  ))
                ) : (
                  <div className="sky-agent-empty">
                    <AgentPortrait size={88} />
                    <h2>Create your first agent</h2>
                    <p>
                      Give an agent a role and its own Sky. Start with press relations to prepare sourced drafts for
                      your review.
                    </p>
                    {newAgent}
                  </div>
                )}
              </>
            ))}
        </div>
      </div>
    </main>
  )
}
