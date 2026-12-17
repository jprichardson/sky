/**
 * The service's own state, as the shell shows it: a restart waiting for
 * the machine to go quiet. A save under the service marks one pending; it
 * lands once nothing is running. The sidebar names what it waits for, and
 * Restart now lets the person cut the wait short. Slack or Beeper syncing
 * that stopped shows here too, with the reason and a link to its page.
 */

import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'

interface Status {
  update?: { id: string; phase: string; message: string }
  pending: { since: number; reasons: string[]; files: string[] } | null
  holding: string[]
  slack?: { message: string; count: number; workspace?: string; reason?: string }
  /** Beeper chats stopped saving: lib/beeper/notice.ts */
  beeper?: { title: string; message: string }
}

const POLL_MS = 5000
const MI_HOLD_LABEL = 'creating a most important'
export const MI_SERVICE_ACTIVITY_EVENT = 'sky:mi-service-activity'
const ACTIVITY_LABELS: Record<string, string> = {
  boot: 'startup',
  heartbeat: 'background checks',
  'chat turn': 'chat reply',
  voice: 'voice conversation',
}

/** The service's restart status, read every few seconds; null while unknown or the service is away. */
export function useServiceStatus(): Status | null {
  const [status, setStatus] = useState<Status | null>(null)
  useEffect(() => {
    let alive = true
    let hadMiHold = false
    const read = () => {
      fetch('/service/status')
        .then(async (response) => {
          if (!alive) return
          if (!response.ok) return setStatus(null)
          const body = (await response.json()) as { data?: Status }
          const next = body.data ?? null
          // One poll serves the whole shell. Unchanged replies should not rerender the active page.
          setStatus((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
          const hasMiHold = Boolean(next?.holding?.includes(MI_HOLD_LABEL))
          if (hasMiHold || hadMiHold) window.dispatchEvent(new CustomEvent(MI_SERVICE_ACTIVITY_EVENT))
          hadMiHold = hasMiHold
        })
        .catch(() => alive && setStatus(null))
    }
    read()
    const timer = setInterval(read, POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])
  return status
}

/** Show the current wait beside an explicit action to restart now. */
export function RestartPending({ status }: { status: Status | null }) {
  const [restarting, setRestarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!status?.pending) {
      setRestarting(false)
      setError(null)
    }
  }, [status?.pending])

  const restart = async () => {
    setRestarting(true)
    setError(null)
    try {
      const response = await fetch('/service/restart', { method: 'POST' })
      if (!response.ok) throw new Error('Could not restart Sky. Try again.')
    } catch {
      setError('Could not restart Sky. Try again.')
      setRestarting(false)
    }
  }

  const update = status?.update?.phase === 'updated' ? undefined : status?.update
  if (!status?.pending && !status?.slack && !status?.beeper && !update) return null
  const waitingOn = [...new Set(status?.holding ?? [])].map((label) => ACTIVITY_LABELS[label] ?? label).join(', ')
  return (
    <>
      {update && (
        <div className="sky-restart" role="status">
          <div className="sky-restart-label">
            {update.phase === 'restored' ? 'Sky restored' : 'Update needs attention'}
          </div>
          <div className="sky-restart-waiting">{update.message}</div>
          <a href="/settings/about">View update</a>
        </div>
      )}
      {status?.slack && (
        <div className="sky-restart" role="status">
          <div className="sky-restart-label">
            {status.slack.reason === 'network' ? 'Slack reconnecting…' : 'Slack sync paused'}
            {status.slack.count > 1 ? ` · ${status.slack.count} workspaces` : ''}
          </div>
          <div className="sky-restart-waiting">{status.slack.message}</div>
          <a
            href={`/settings/connections${status.slack.workspace ? `?slackWorkspace=${encodeURIComponent(status.slack.workspace)}` : ''}`}
          >
            {status.slack.reason === 'network' ? 'View Slack connection' : 'Manage Slack access'}
          </a>
        </div>
      )}
      {status?.beeper && (
        <div className="sky-restart" role="status">
          <div className="sky-restart-label">{status.beeper.title}</div>
          <div className="sky-restart-waiting">{status.beeper.message}</div>
          <a href="/settings/connections/beeper">View Beeper connection</a>
        </div>
      )}
      {status?.pending && (
        <div className="sky-restart">
          <div role="status">
            <div className="sky-restart-label">Restart pending</div>
            <div className="sky-restart-waiting">{waitingOn ? `Waiting for ${waitingOn}` : 'Restarting shortly'}</div>
          </div>
          <Button variant="primary-quiet" size="compact-sm" loading={restarting} onClick={() => void restart()}>
            {restarting ? 'Restarting…' : 'Restart now'}
          </Button>
          {error && <div role="alert">{error}</div>}
        </div>
      )}
    </>
  )
}
