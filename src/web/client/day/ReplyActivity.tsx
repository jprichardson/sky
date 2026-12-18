import { Button, Modal, Switch, TextInput, UnstyledButton } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { ReplyActivity as Row, ReplyStats } from '#lib/needsResponse/activity.ts'
import type { Delegation } from '#lib/needsResponse/delegation.ts'
import type { Category } from '#lib/needsResponse/replyPlan.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { BeeperReceipt } from '../writing/BeeperReceipt.tsx'
import { readReply } from './replyApi.ts'
import { ServiceLogo } from './ServiceLogo.tsx'
import './ReplyActivity.css'

type Tab = 'sky' | 'all' | 'waiting' | 'settings'
const statusLabel = {
  pending: 'Needs response',
  sky: 'Sent by Sky',
  reviewed: 'Reviewed by you',
  other: 'Answered elsewhere',
}
function percent(stats: ReplyStats) {
  return Math.round((100 * stats.sky) / stats.total) + '%'
}
function Summary({ stats, compact = false }: { stats: ReplyStats; compact?: boolean }) {
  if (!stats.total) return <p>No requests today.</p>
  const rate = percent(stats)
  return (
    <div className="sky-response-summary" data-compact={compact || undefined}>
      <div>
        <img width="21" height="21" alt="" src="/favicon.png" />
        <span>
          Sky handled{' '}
          <b>
            {stats.sky} of {stats.total}
          </b>
          <span className="sky-response-today"> today</span>
        </span>
        <strong>{rate}</strong>
      </div>
      <span className="sky-response-meter">
        <span style={{ width: rate }} />
        <span style={{ width: ((stats.reviewed + stats.other) / stats.total) * 100 + '%' }} />
      </span>
      {!compact && (
        <>
          <div className="sky-response-labels">
            <span>{stats.sky} without review</span>
            <span>{stats.reviewed} reviewed</span>
            {stats.other > 0 && <span>{stats.other} elsewhere</span>}
            <span>{stats.pending} pending</span>
          </div>
          <p>
            Sky gets credit when it replies without your input. Each request counts once. Dismissed requests are
            excluded.
          </p>
        </>
      )}
    </div>
  )
}

const choices: [Category, string, string][] = [
  ['facts', 'Answer factual questions', 'Use facts already shared in the conversation.'],
  ['clarify', 'Ask for missing details', 'Request the information needed to answer.'],
  ['acknowledge', 'Confirm receipt', 'Acknowledge a message without making commitments.'],
]
function Settings({ close }: { close: () => void }) {
  const [rules, setRules] = useState<Delegation>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    void readReply<Delegation>('/delegation', undefined, controller.signal)
      .then(setRules)
      .catch(() => {
        if (!controller.signal.aborted) setError('Couldn’t load your delegation settings. Try again.')
      })
    return () => controller.abort()
  }, [reload])
  if (!rules)
    return error ? (
      <p role="alert">
        {error} <Button onClick={() => setReload((n) => n + 1)}>Retry</Button>
      </p>
    ) : (
      <p>Loading delegation settings…</p>
    )
  const { categories, contacts, options } = rules
  const enabled = categories.length > 0 && contacts.length > 0
  async function save(off: boolean) {
    setBusy(true)
    setError('')
    try {
      await readReply('/delegation', {
        revision: rules!.revision,
        categories: off ? [] : categories,
        contacts: off ? [] : contacts,
      })
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update delegation. Reopen your settings and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="sky-delegation">
      <p>
        Allow Sky to send these routine replies without review to the people you select. This applies only to new
        requests on this device.
      </p>
      {choices.map(([key, title, description]) => (
        <Switch
          key={key}
          color="var(--sky-action-primary)"
          label={title}
          description={description}
          disabled={busy}
          checked={categories.includes(key)}
          onChange={(e) =>
            setRules({
              ...rules,
              categories: e.currentTarget.checked ? [...categories, key] : categories.filter((c) => c !== key),
            })
          }
        />
      ))}
      <h3>Who can receive automatic replies</h3>
      {options.length ? (
        options.map((contact) => (
          <Switch
            key={contact.key}
            color="var(--sky-action-primary)"
            label={contact.label}
            description={contact.detail}
            disabled={busy}
            checked={contacts.includes(contact.key)}
            onChange={(e) =>
              setRules({
                ...rules,
                contacts: e.currentTarget.checked
                  ? [...contacts, contact.key]
                  : contacts.filter((k) => k !== contact.key),
              })
            }
          />
        ))
      ) : (
        <p>No eligible senders yet. When a Gmail message or Slack DM needs a reply, you can select its sender here.</p>
      )}
      <p>
        Sending must also be enabled in Settings → Connections. Spending, access changes and new commitments stay with
        you.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="sky-dialog-footer">
        <Button disabled={busy} onClick={() => void save(true)}>
          Review all
        </Button>
        <Button variant="primary" loading={busy} disabled={!enabled} onClick={() => void save(false)}>
          Allow automatic replies
        </Button>
      </div>
    </div>
  )
}
function Log({
  stats,
  tab,
  switchTab,
  open,
  onPick,
  rows,
}: {
  stats: ReplyStats
  tab: Tab
  switchTab: (tab: Tab) => void
  open: (id: string) => void
  onPick: (row: Row) => void
  rows: Row[]
}) {
  const [query, setQuery] = useState('')
  const list = rows
    .filter((r) => tab === 'all' || (tab === 'sky' ? r.status === 'sky' : !!r.waitingFor))
    .filter((r) =>
      [r.sender, r.summary, r.source, r.reason, r.waitingFor]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
    )
  const tabs: [Tab, string, number][] = [
    ['all', 'All', rows.length],
    ['sky', 'By Sky', stats.sky],
    ['waiting', 'Follow-ups', stats.waiting],
  ]
  return (
    <>
      {tab === 'sky' && <Summary stats={stats} />}
      <div className="sky-response-tabs">
        {tabs.map(([key, label, n]) => (
          <UnstyledButton aria-pressed={key === tab} key={key} onClick={() => switchTab(key)}>
            {label} {n}
          </UnstyledButton>
        ))}
      </div>
      <TextInput
        type="search"
        aria-label="Search activity"
        placeholder="Search names and requests…"
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
      />
      {list.map((row) => (
        <UnstyledButton
          className="sky-response-event"
          key={row.key}
          onClick={() => (row.itemId ? open(row.itemId) : onPick(row))}
        >
          <ServiceLogo service={row.source} />
          <span>
            <strong>{row.sender}</strong>
            <span>{row.summary}</span>
            <small>
              {statusLabel[row.status]}
              {row.waitingFor && ' · ' + row.waitingFor}
            </small>
          </span>
          <time>
            {Instant.from(row.time)
              .toZonedDateTimeISO(Intl.DateTimeFormat().resolvedOptions().timeZone)
              .toPlainTime()
              .toString()
              .slice(0, 5)}
          </time>
          <span aria-hidden="true">›</span>
        </UnstyledButton>
      ))}
      {!list.length && (
        <p>
          {query
            ? 'No matching requests. Try a different name.'
            : tab === 'sky'
              ? 'Sky hasn’t replied on its own today. Choose which replies to delegate.'
              : tab === 'waiting'
                ? 'No follow-ups waiting today.'
                : 'No requests today.'}
        </p>
      )}
      <Button size="sm" variant="primary-quiet" onClick={() => switchTab('settings')}>
        Manage delegation
      </Button>
    </>
  )
}

function ActivityDialog({
  onSaved,
  stats,
  tab,
  switchTab,
  close,
  open,
}: {
  stats: ReplyStats
  tab: Tab
  switchTab: (tab: Tab) => void
  close: () => void
  open: (id: string) => void
  onSaved: () => void
}) {
  const [rows, setRows] = useState<Row[]>()
  const [selected, setSelected] = useState<Row>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const settings = tab === 'settings'
  const title = settings
    ? 'What Sky can handle'
    : (selected?.sender ??
      (tab === 'sky' ? 'Handled by Sky' : tab === 'waiting' ? 'Waiting on others' : 'Today’s replies'))
  useDialogTitle('sky · ' + title + (selected ? ' · Response activity' : ''))
  const key = selected?.key
  useEffect(() => {
    if (settings) return
    const controller = new AbortController()
    setError('')
    void readReply<Row[]>('/activity' + (key ? '?key=' + encodeURIComponent(key) : ''), undefined, controller.signal)
      .then((results) => {
        if (controller.signal.aborted) return
        if (key) setSelected(results[0])
        else setRows(results.toSorted((a, b) => b.time.localeCompare(a.time)))
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Couldn’t load response activity. Check the connection and try again.')
      })
    return () => controller.abort()
  }, [key, reload, settings, stats.pending, stats.sky, stats.total])
  return (
    <Modal opened title={title} centered size={620} onClose={close} classNames={{ body: 'sky-response-log' }}>
      {settings ? (
        <Settings
          close={() => {
            onSaved()
            close()
          }}
        />
      ) : (
        <>
          {error && (
            <p role="alert">
              {error} <Button onClick={() => setReload((n) => n + 1)}>Retry</Button>
            </p>
          )}
          {selected ? (
            <div className="sky-response-detail">
              <Button size="compact-sm" onClick={() => setSelected(undefined)}>
                ‹ All requests
              </Button>
              <h3>
                {selected.source} · {statusLabel[selected.status]}
              </h3>
              <p>{selected.original || selected.summary}</p>
              {selected.reply && (
                <>
                  <h3>{selected.status === 'sky' ? 'Sky replied' : 'You replied'}</h3>
                  <p>{selected.reply}</p>
                </>
              )}
              {selected.reason && <p>{selected.reason}</p>}
              {selected.status === 'sky' && (
                <Button
                  size="compact-sm"
                  variant="primary-quiet"
                  onClick={() => {
                    setSelected(undefined)
                    switchTab('settings')
                  }}
                >
                  Change delegation
                </Button>
              )}
              {selected.waitingFor && (
                <>
                  <h3>Next step</h3>
                  <p>{selected.waitingFor}</p>
                </>
              )}
              {selected.beeperChat && <BeeperReceipt chat={selected.beeperChat}>Open in Beeper</BeeperReceipt>}
              {selected.url && (
                <a href={selected.url} target="_blank" rel="noopener noreferrer">
                  Open sent reply ↗
                </a>
              )}
            </div>
          ) : rows ? (
            <Log stats={stats} tab={tab} switchTab={switchTab} open={open} onPick={setSelected} rows={rows} />
          ) : (
            !error && <p>Loading replies…</p>
          )}
        </>
      )}
    </Modal>
  )
}
export function ReplyActivity({
  stats,
  open,
  reload,
}: {
  stats: ReplyStats
  open: (id: string) => void
  reload: () => void
}) {
  const [tab, setTab] = useState<Tab>()
  const rate = stats.total ? percent(stats) : null
  return (
    <>
      <div className="sky-response-foot">
        {rate && (
          <UnstyledButton
            className="sky-response-rate"
            aria-label={'Sky handled ' + stats.sky + ' of ' + stats.total + ' today · ' + rate}
            onClick={() => setTab('sky')}
          >
            <Summary stats={stats} compact />
          </UnstyledButton>
        )}
        {!!stats.waiting && (
          <UnstyledButton className="sky-response-wait" onClick={() => setTab('waiting')}>
            {stats.waiting} waiting on others
          </UnstyledButton>
        )}
        {rate && (
          <UnstyledButton className="sky-response-all" onClick={() => setTab('all')}>
            All activity →
          </UnstyledButton>
        )}
        <UnstyledButton
          className="sky-response-settings"
          data-on={stats.delegating || undefined}
          title={stats.delegating ? 'Automatic replies on · Manage delegation' : 'Manage delegation'}
          aria-label="Manage delegation"
          onClick={() => setTab('settings')}
        >
          {!rate && (stats.delegating ? 'Automatic replies on · Manage delegation' : 'Manage delegation')}
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M3 7h4m5 0h9M3 17h10m5 0h3" />
            <circle cx="9.5" cy="7" r="2.5" />
            <circle cx="15.5" cy="17" r="2.5" />
          </svg>
        </UnstyledButton>
      </div>
      {tab && (
        <ActivityDialog
          onSaved={reload}
          stats={stats}
          tab={tab}
          switchTab={setTab}
          close={() => setTab(undefined)}
          open={(id) => {
            setTab(undefined)
            open(id)
          }}
        />
      )}
    </>
  )
}
