import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { PlanSummary, UpdateSettings } from '../../../service/handler/settings/updates.ts'
import { AboutTime } from './AboutTime.tsx'
import { Block, mono, OnOff, Row } from './settingsBlocks.tsx'
import { updatesEndpoint, type useAbout } from './useAbout.ts'

const RUN_URL_RE =
  /^https:\/\/github\.com\/skywrite\/sky\/actions\/runs\/[1-9]\d*(?:\/(?:attempts\/[1-9]\d*|job\/[1-9]\d*))?$/

function safeRunUrl(url?: string): string | undefined {
  if (!url) return undefined
  try {
    const parsed = new URL(url)
    if (parsed.origin !== 'https://github.com' || parsed.username || parsed.password || parsed.search || parsed.hash)
      return undefined
    return RUN_URL_RE.test(parsed.toString()) ? parsed.toString() : undefined
  } catch {
    return undefined
  }
}

function displayMessage(message: string, runUrl?: string): string {
  if (!runUrl) return message
  const suffix = ` (${runUrl})`
  return message.endsWith(suffix) ? message.slice(0, -suffix.length) : message
}

type Activity = UpdateSettings['recent'][number]

function EventMeta({ at, gate, runUrl, history }: Activity & { history?: boolean }) {
  const safeUrl = safeRunUrl(runUrl)
  return (
    <span className="sky-set-line">
      <AboutTime at={at} format={history ? 'history' : 'activity'} />
      {gate && <> · {mono(gate)}</>}
      {safeUrl && (
        <>
          {' · '}
          <a href={safeUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--sky-accent)' }}>
            View CI run
          </a>
        </>
      )}
    </span>
  )
}

function PlanDetails({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const [plan, setPlan] = useState<PlanSummary>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!open || plan) return
    const controller = new AbortController()
    setError(false)
    void fetch(`${updatesEndpoint}/plan/${id}`, { cache: 'no-store', signal: controller.signal })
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

function ActivityRow({ entry, dismiss, disabled }: { entry: Activity; dismiss?: () => void; disabled?: boolean }) {
  return (
    <Row
      label={dismiss ? 'Update notice' : 'Latest activity'}
      sub={
        <div style={{ overflowWrap: 'anywhere' }}>
          <span role="status">{displayMessage(entry.message, safeRunUrl(entry.runUrl))}</span>
          <EventMeta {...entry} />
          {entry.phase === 'blocked' && entry.plan && <PlanDetails key={entry.plan} id={entry.plan} />}
        </div>
      }
    >
      {dismiss && (
        <Button size="compact-sm" disabled={disabled} onClick={dismiss}>
          Dismiss
        </Button>
      )}
    </Row>
  )
}

export function AutomaticUpdates({ settings, change, error, disabled }: ReturnType<typeof useAbout>['updates']) {
  const [showHistory, setShowHistory] = useState(false)
  if (!settings) return null
  const { policy, event, notice, headless, checkpoint, recent } = settings
  const enabled = policy.mode !== 'off'
  const autonomous = enabled ? policy.mode === 'autonomous' : headless
  const label = autonomous ? 'Update between assignments' : 'Update overnight'
  const detail = autonomous
    ? headless
      ? 'Check main every minute. Install after core and security CI (autonomous-ready) passes and work finishes.'
      : 'Check main every minute. Install after the full CI suite (personal-ready) passes and work finishes.'
    : 'Check once between 10 pm and 4 am after more than three hours away, before you start the new notebook day. Installs wait for the full CI suite (personal-ready).'
  return (
    <>
      <Block head="Automatic updates">
        {event && event.id !== notice?.id && <ActivityRow entry={event} />}
        {notice && (
          <ActivityRow
            entry={notice}
            disabled={disabled}
            dismiss={() => void change(enabled, policy.migrate, notice.id)}
          />
        )}
        <Row
          label={label}
          sub={`${detail} Your reasoning model reviews the code and structural counts. Journal text stays on the host.`}
        >
          <OnOff label={label} value={enabled} disabled={disabled} onChange={(on) => void change(on, false)} />
        </Row>
        {enabled && (
          <Row
            label="Allow notebook changes"
            sub="Sky tests renames and moves on a copy and saves a backup before applying them. Leave this off to approve file changes yourself."
          >
            <OnOff
              label="Allow notebook changes"
              value={policy.migrate}
              disabled={disabled}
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
          last
        />
        {error && <p role="alert">{error}</p>}
      </Block>
      {recent.length > 0 && (
        <Block>
          <Row label="Update history" sub={<AboutTime at={recent[0].at} format="history" />} last={!showHistory}>
            <Button size="sm" aria-expanded={showHistory} onClick={() => setShowHistory((value) => !value)}>
              {showHistory ? 'Hide' : 'Show history'}
            </Button>
          </Row>
          {showHistory &&
            recent.map((entry, index) => {
              const runUrl = safeRunUrl(entry.runUrl)
              return (
                <Row
                  key={entry.id}
                  label={<span style={{ overflowWrap: 'anywhere' }}>{displayMessage(entry.message, runUrl)}</span>}
                  sub={<EventMeta {...entry} history />}
                  last={index === recent.length - 1}
                />
              )
            })}
        </Block>
      )}
    </>
  )
}
