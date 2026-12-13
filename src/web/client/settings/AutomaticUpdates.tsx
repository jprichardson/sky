import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { PlanSummary, UpdateSettings } from '../../../service/handler/settings/updates.ts'
import { Block, mono, OnOff, refusalOf, Row, sinceLabel } from './settingsBlocks.tsx'

const endpoint = '/settings/_api/updates'

function PlanDetails({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const [plan, setPlan] = useState<PlanSummary>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!open || plan) return
    const controller = new AbortController()
    setError(false)
    void fetch(`${endpoint}/plan/${id}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const summary: PlanSummary = await response.json()
        if (!controller.signal.aborted) setPlan(summary)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [open, plan, id])
  return (
    <div>
      <Button variant="primary-quiet" size="compact-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide plan' : 'Review plan'}
      </Button>
      {open &&
        (error ? (
          <div role="alert">Couldn’t read this plan. Reconnect or run {mono('sky upgrade:plan')} on the host.</div>
        ) : plan ? (
          <>
            <p>{plan.summary}</p>
            {plan.changes.map(({ kind, within, from, to }, index) => (
              <div key={index}>
                {{ move: 'Move', key: 'Field', heading: 'Heading' }[kind]} {mono(from)} → {mono(to)}
                {within && <> in {mono(within)}</>}
              </div>
            ))}
            <p>
              {plan.files
                ? `${plan.files} ${plan.files === 1 ? 'file' : 'files'} in the preview for`
                : 'No files prepared for'}{' '}
              {mono(plan.target.slice(0, 12))}.
            </p>
            Review the full plan on this installation with {mono(`sky upgrade:plan --id ${id}`)}
          </>
        ) : (
          'Loading plan…'
        ))}
    </div>
  )
}

export function AutomaticUpdates() {
  const [settings, setSettings] = useState<UpdateSettings>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  useEffect(() => {
    if (saving) return
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal })
        if (!response.ok) return
        const data: UpdateSettings = await response.json()
        if (!controller.signal.aborted) setSettings(data)
      } catch {
        /* The service can be between builds. Keep the last confirmed status. */
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 5000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [saving])
  if (!settings) return null
  const { policy, event, notice, headless, checkpoint, recent } = settings
  const enabled = policy.mode !== 'off'
  const autonomous = enabled ? policy.mode === 'autonomous' : headless
  const label = autonomous ? 'Update between assignments' : 'Update overnight'
  const detail = autonomous
    ? 'Check main every minute. Install after the build passes its checks and work finishes.'
    : 'Check once between 10 pm and 4 am after more than three hours away, before you start the new notebook day.'
  const latest = notice ?? event
  async function change(automatic: boolean, migrate: boolean, dismiss?: string) {
    setSaving(true)
    setError(undefined)
    try {
      const response = await fetch(dismiss ? `${endpoint}/dismiss/${dismiss}` : endpoint, {
        method: dismiss ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ previous: policy, automatic, migrate }),
      })
      const message = await refusalOf(response)
      if (message) throw new Error(message)
      setSettings(await response.json())
    } catch (error) {
      setError(
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : 'Sky could not confirm the change. Reconnect and try again.',
      )
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <Block head="Automatic updates">
        <Row
          label={label}
          sub={`${detail} Your reasoning model reviews the code and structural counts. Journal text stays on the host.`}
        >
          <OnOff label={label} value={enabled} disabled={saving} onChange={(on) => void change(on, false)} />
        </Row>
        {enabled && (
          <Row
            label="Allow notebook changes"
            sub="Sky tests renames and moves on a copy and saves a backup before applying them. Leave this off to approve file changes yourself."
          >
            <OnOff
              label="Allow notebook changes"
              value={policy.migrate}
              disabled={saving}
              onChange={(on) => void change(true, on)}
            />
          </Row>
        )}
        <Row
          label="Notebook verified through"
          sub={
            checkpoint
              ? mono(checkpoint.slice(0, 12))
              : 'No verified build yet. Sky will inspect this notebook before its first update.'
          }
          last={!event && !notice}
        />
        {latest && (
          <Row
            label={notice ? 'Update notice' : 'Latest activity'}
            sub={
              <div style={{ overflowWrap: 'anywhere' }}>
                {latest.message}
                {latest.phase === 'blocked' && latest.plan && <PlanDetails key={latest.plan} id={latest.plan} />}
              </div>
            }
            last
          >
            {notice && (
              <Button
                size="compact-sm"
                disabled={saving}
                onClick={() => void change(enabled, policy.migrate, notice.id)}
              >
                Dismiss
              </Button>
            )}
          </Row>
        )}
        {error && <p role="alert">{error}</p>}
      </Block>
      {recent.length > 0 && (
        <Block>
          <Row label="Update history" sub={sinceLabel(recent[0].at)} last={!showHistory}>
            <Button size="sm" aria-expanded={showHistory} onClick={() => setShowHistory((value) => !value)}>
              {showHistory ? 'Hide' : 'Show history'}
            </Button>
          </Row>
          {showHistory &&
            recent.map((entry, index) => (
              <Row
                key={entry.id}
                label={<span style={{ overflowWrap: 'anywhere' }}>{entry.message}</span>}
                sub={sinceLabel(entry.at)}
                last={index === recent.length - 1}
              />
            ))}
        </Block>
      )}
    </>
  )
}
