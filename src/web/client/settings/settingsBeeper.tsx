/**
 * Beeper's own page under Connections: which of its networks Sky saves, groups
 * or not, what the last check did, and a preview of what the next one would
 * do. The row on the Connections page leads here; connecting and the token
 * form stay on that page.
 */

import { Button } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import { FilteredMessages, type FilteredMessage } from './FilteredMessages.tsx'
import { SendingPermission } from './SendingPermission.tsx'
import { Block, OnOff, plural, refusalOf, Row, sinceLabel } from './settingsBlocks.tsx'
import { ConnectionPage } from './settingsConnectionPage.tsx'
import { API, postJson } from './settingsConnections.tsx'
import { type MacMessagesStatus, needsGrant, useMacMessages } from './settingsMacMessages.tsx'
import { settingsHref } from './settingsRoutes.ts'

type AccountRow = {
  id: string
  identity?: string
  userId?: string
  sending?: boolean
  network: string
  status: string
  save: boolean
  groups: boolean
  holdUnknown: boolean
  holdPitches?: boolean
  chosen: boolean
  chats: number
}

type LastRun = {
  at: string
  chats: number
  messages: number
  files: number
  skipped: { chat: string; reason: string }[]
  accountsOff: string[]
  complete: boolean
  notes?: string[]
}

type BeeperPageStatus = {
  running: boolean
  version?: string
  connected: boolean
  expired?: boolean
  accounts: AccountRow[]
  error?: string
  lastRun?: LastRun
  held: FilteredMessage[]
}

type PreviewRow = {
  chat: string
  network: string
  group: boolean
  pile: 'primary' | 'low-priority' | 'archive'
  save: boolean
  reason?: string
  pendingScreen?: boolean
}

type Preview = { rows: PreviewRow[]; complete: boolean }

type CheckOutcome =
  | { ran: true; chats: number; messages: number; files: number; complete: boolean }
  | { ran: false; reason: string }

/** The left-out chats, counted by reason, most common first. */
export function reasonSummary(skipped: { reason?: string }[]): string {
  const counts = new Map<string, number>()
  for (const { reason = 'left out' } of skipped) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => `${reason} (${count})`)
    .join(' · ')
}

function useBeeperPage() {
  const [status, setStatus] = useState<BeeperPageStatus | null>(null)
  const [warn, setWarn] = useState<string | null>(null)
  const [busy, setBusy] = useState<'check' | 'preview' | 'disconnect' | 'keep' | 'open' | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [checked, setChecked] = useState<string | null>(null)

  const reload = useCallback(async () => {
    const r = await fetch(`${API}/beeper`).catch(() => null)
    if (!r?.ok) {
      setWarn(await refusalOf(r))
      return
    }
    setWarn(null)
    setStatus((await r.json()) as BeeperPageStatus)
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])

  const rule = useCallback(
    async (id: string, change: { save?: boolean; groups?: boolean; holdUnknown?: boolean; holdPitches?: boolean }) => {
      // The row moves at once; the service's answer settles it.
      setStatus(
        (current) =>
          current && {
            ...current,
            accounts: current.accounts.map((row) => (row.id === id ? { ...row, ...change, chosen: true } : row)),
          },
      )
      setPreview(null)
      const refusal = await refusalOf(await postJson(`${API}/beeper/accounts/${encodeURIComponent(id)}`, change))
      if (refusal) setWarn(refusal)
      void reload()
    },
    [reload],
  )

  const check = useCallback(async () => {
    setBusy('check')
    setChecked(null)
    const r = await postJson(`${API}/beeper/check`, {})
    const refusal = await refusalOf(r)
    setBusy(null)
    if (refusal || !r) {
      setWarn(refusal)
      return
    }
    const outcome = (await r.json()) as CheckOutcome
    setChecked(
      outcome.ran
        ? `${plural(outcome.messages, 'message')} in ${plural(outcome.chats, 'chat')} saved${outcome.complete ? '' : ' · more chats wait for the next check'}.`
        : outcome.reason,
    )
    void reload()
  }, [reload])

  const showPreview = useCallback(async () => {
    setBusy('preview')
    const r = await fetch(`${API}/beeper/preview`).catch(() => null)
    const refusal = await refusalOf(r)
    setBusy(null)
    if (refusal || !r) {
      setWarn(refusal)
      return
    }
    setPreview((await r.json()) as Preview)
  }, [])

  // Save a held chat: it leaves the list at once; the service checks and its files appear.
  const keep = useCallback(
    async (chat: string) => {
      setBusy('keep')
      setStatus((current) => current && { ...current, held: current.held.filter((entry) => entry.chat !== chat) })
      const refusal = await refusalOf(await postJson(`${API}/beeper/held/${encodeURIComponent(chat)}/keep`, {}))
      setBusy(null)
      if (refusal) setWarn(refusal)
      void reload()
    },
    [reload],
  )

  const open = useCallback(async (chat: string) => {
    setBusy('open')
    const refusal = await refusalOf(await postJson(`${API}/beeper/held/${encodeURIComponent(chat)}/open`, {}))
    setBusy(null)
    if (refusal) setWarn(refusal)
  }, [])

  const disconnect = useCallback(async () => {
    setBusy('disconnect')
    const refusal = await refusalOf(await fetch(`${API}/beeper`, { method: 'DELETE' }).catch(() => null))
    setBusy(null)
    if (refusal) setWarn(refusal)
    void reload()
  }, [reload])

  return {
    status,
    warn,
    busy,
    preview,
    checked,
    setSending: (id: string, sending: boolean) =>
      setStatus(
        (current) =>
          current && {
            ...current,
            accounts: current.accounts.map((row) => (row.id === id ? { ...row, sending } : row)),
          },
      ),
    rule,
    check,
    showPreview,
    keep,
    open,
    disconnect,
    hidePreview: () => setPreview(null),
  }
}

/** One network, one card: its own switch, and its groups' switch inside it. */
function NetworkBlock({
  row,
  setSending,
  rule,
  mac,
  toConnections,
}: {
  row: AccountRow
  setSending: ReturnType<typeof useBeeperPage>['setSending']
  rule: ReturnType<typeof useBeeperPage>['rule']
  /** Whether this Mac's Contacts and Messages can be read: the names behind iMessage's numbers */
  mac: MacMessagesStatus | null
  toConnections: () => void
}) {
  // Beeper names everyone on the other networks itself; iMessage is the one it shows by number alone.
  const nameless = row.network === 'iMessage' && mac?.supported && needsGrant(mac)
  const sub = row.save
    ? row.chats
      ? `Saving · ${plural(row.chats, 'chat')} so far`
      : 'Saving. Nothing has come in yet.'
    : row.chosen
      ? 'Off. Nothing from this network is saved.'
      : 'Waits for you. Nothing is saved until this is on.'
  return (
    <Block
      head={
        <>
          {row.network}
          {row.identity && ` · ${row.identity}`}
          {!row.chosen && (
            <span className="sky-set-chips">
              <span className="sky-set-chip">New</span>
            </span>
          )}
        </>
      }
    >
      {nameless && (
        <p className="sky-set-warn" role="alert">
          Beeper shows iMessage senders by number alone, and Sky cannot read this Mac’s Contacts to name them, so every
          sender would be filtered as unknown.{' '}
          <Button size="compact-xs" variant="subtle" onClick={toConnections}>
            Fix it under Connections
          </Button>
        </p>
      )}
      <Row label="Save new messages" sub={sub}>
        <OnOff value={row.save} label={`Save ${row.network}`} onChange={(save) => void rule(row.id, { save })} />
      </Row>
      {row.sending !== undefined && (
        <SendingPermission
          sender={{ provider: 'beeper', accountID: row.id, userId: row.userId }}
          accountLabel={[row.network, row.identity].filter(Boolean).join(' · ')}
          enabled={row.sending}
          onChanged={(enabled) => setSending(row.id, enabled)}
        />
      )}
      <Row
        label="Group chats"
        sub={
          <>
            {!row.save
              ? `Stays off while ${row.network} is off.`
              : row.groups
                ? 'Saved too.'
                : 'Only chats with one person. Groups stay out.'}{' '}
            Muted groups are never saved, even when this is on.
          </>
        }
      >
        <OnOff
          value={row.groups}
          label={`Save ${row.network} groups`}
          disabled={!row.save}
          onChange={(groups) => void rule(row.id, { groups })}
        />
      </Row>
      <Row
        label="Filter unknown senders"
        sub={
          !row.save
            ? `Stays as it is while ${row.network} is off.`
            : row.holdUnknown
              ? 'Keep messages from unnamed senders you haven’t replied to out of your notebook. You can review and add them below.'
              : 'Saved like everyone else.'
        }
      >
        <OnOff
          value={row.holdUnknown}
          label={`Filter unknown ${row.network} senders`}
          disabled={!row.save}
          onChange={(holdUnknown) => void rule(row.id, { holdUnknown })}
        />
      </Row>
      <Row
        label="Filter cold outreach"
        sub="Keep likely unsolicited pitches from first-time contacts out of your notebook. Review them under Filtered messages. Requires TypeSafe under Connections."
        last
      >
        <OnOff
          value={row.holdPitches ?? /^telegram$/i.test(row.network)}
          label={`Filter ${row.network} cold outreach`}
          disabled={!row.save}
          onChange={(holdPitches) => void rule(row.id, { holdPitches })}
        />
      </Row>
    </Block>
  )
}

function LastCheck({
  lastRun,
  busy,
  checked,
  check,
  showPreview,
}: {
  lastRun?: LastRun
  busy: ReturnType<typeof useBeeperPage>['busy']
  checked: string | null
  check: () => void
  showPreview: () => void
}) {
  const [showSkipped, setShowSkipped] = useState(false)
  return (
    <Block head="Last check">
      {lastRun ? (
        <>
          <Row
            label={sinceLabel(lastRun.at)}
            sub={`${plural(lastRun.messages, 'message')} in ${plural(lastRun.chats, 'chat')} saved${lastRun.complete ? '' : ' · more chats wait for the next check'}`}
            last={!lastRun.skipped.length && !lastRun.accountsOff.length}
          />
          {lastRun.accountsOff.length > 0 && (
            <Row label="Switched off" sub={lastRun.accountsOff.join(' · ')} last={!lastRun.skipped.length} />
          )}
          {lastRun.skipped.length > 0 && (
            <Row label={`${plural(lastRun.skipped.length, 'chat')} left out`} sub={reasonSummary(lastRun.skipped)} last>
              <Button size="compact-sm" onClick={() => setShowSkipped((open) => !open)}>
                {showSkipped ? 'Hide them' : 'Show them'}
              </Button>
            </Row>
          )}
          {showSkipped && (
            <ul className="sky-set-list">
              {lastRun.skipped.map((entry) => (
                <li key={`${entry.chat} ${entry.reason}`}>
                  {entry.chat} <span className="sky-set-off">· {entry.reason}</span>
                </li>
              ))}
            </ul>
          )}
          {lastRun.notes?.map((note) => (
            <p className="sky-set-warn" key={note}>
              {note}
            </p>
          ))}
        </>
      ) : (
        <p className="sky-set-sub">No check has run yet. One runs every five minutes while Beeper Desktop is open.</p>
      )}
      <div className="sky-set-actions">
        <Button size="sm" loading={busy === 'check'} disabled={busy !== null} onClick={check}>
          Check now
        </Button>
        <Button size="sm" loading={busy === 'preview'} disabled={busy !== null} onClick={showPreview}>
          Show what a check would save
        </Button>
        {checked && <span role="status">{checked}</span>}
      </div>
    </Block>
  )
}

const PILE_LABEL: Record<PreviewRow['pile'], string> = {
  primary: 'Inbox',
  'low-priority': 'Low priority',
  archive: 'Archive',
}

function PreviewBlock({ preview, hide }: { preview: Preview; hide: () => void }) {
  const saved = preview.rows.filter((row) => row.save && !row.pendingScreen)
  const screening = preview.rows.filter((row) => row.save && row.pendingScreen)
  const left = preview.rows.filter((row) => !row.save)
  return (
    <Block
      head="What a check would save"
      note="Every chat Beeper filed in the last month. Cold outreach filtering runs during a check; this preview uses the last decision when available. Nothing is saved by looking."
    >
      <Row
        label={`${plural(saved.length, 'chat')} would be saved`}
        sub={
          saved.length
            ? saved.map((row) => `${row.chat} (${row.network})`).join(' · ')
            : 'Nothing, with the switches as they are.'
        }
      />
      {screening.length > 0 && (
        <Row
          label={`${plural(screening.length, 'chat')} to check for cold outreach`}
          sub={screening.map((row) => `${row.chat} (${row.network})`).join(' · ')}
        />
      )}
      <Row
        label={`${plural(left.length, 'chat')} left out`}
        sub={left.length ? reasonSummary(left) : 'Nothing.'}
        last={!left.length && preview.complete}
      />
      {left.length > 0 && (
        <ul className="sky-set-list">
          {left.map((row) => (
            <li key={`${row.pile} ${row.chat}`}>
              {row.chat}{' '}
              <span className="sky-set-off">
                · {row.network}
                {row.group ? ' group' : ''} · {PILE_LABEL[row.pile]} · {row.reason}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!preview.complete && <p className="sky-set-sub">Beeper has more chats than this preview lists.</p>}
      <div className="sky-set-actions">
        <Button size="sm" onClick={hide}>
          Close
        </Button>
      </div>
    </Block>
  )
}

export function BeeperMain({ navigate }: { navigate: (to: string) => void }) {
  const {
    status,
    warn,
    busy,
    preview,
    checked,
    rule,
    setSending,
    check,
    showPreview,
    keep,
    open,
    disconnect,
    hidePreview,
  } = useBeeperPage()
  const live = Boolean(status?.connected && !status?.expired)
  const mac = useMacMessages()
  const toConnections = () => navigate(settingsHref('connections'))
  return (
    <ConnectionPage
      name="Beeper"
      gives="Choose which chats Sky saves and which accounts can send messages you review in chat."
      navigate={navigate}
    >
      {warn && (
        <p className="sky-set-warn" role="alert">
          {warn}
        </p>
      )}
      {status && (
        <Block
          head="Status"
          note={
            live && status.running
              ? 'Sending starts off for each account. You can save drafts either way. Slack uses its own connection.'
              : undefined
          }
        >
          <Row
            label="Beeper Desktop"
            sub={
              !status.connected
                ? 'Not connected. Connect Beeper on the Connections page.'
                : status.expired
                  ? 'The connection ran out. Connect again on the Connections page.'
                  : status.running
                    ? `Running${status.version ? ` · ${status.version}` : ''}`
                    : 'Not running. Open it to keep saving messages.'
            }
            last
          >
            {live ? (
              <span className="sky-set-status">Connected</span>
            ) : (
              <span className="sky-set-off">Not connected</span>
            )}
            {live ? (
              <Button
                size="compact-sm"
                loading={busy === 'disconnect'}
                disabled={busy !== null}
                onClick={() => void disconnect()}
              >
                Disconnect
              </Button>
            ) : (
              <Button size="compact-sm" onClick={toConnections}>
                Connections
              </Button>
            )}
          </Row>
          {status.error && (
            <p className="sky-set-warn" role="alert">
              {status.error}
            </p>
          )}
        </Block>
      )}
      {status && live && status.running && !status.accounts.length && (
        <Block head="Networks">
          <p className="sky-set-sub">Beeper has no chat accounts yet. Add one in Beeper Desktop.</p>
        </Block>
      )}
      {status &&
        live &&
        status.running &&
        status.accounts.map((row) => (
          <NetworkBlock
            key={row.id}
            row={row}
            rule={rule}
            setSending={setSending}
            mac={mac.status}
            toConnections={toConnections}
          />
        ))}
      {status && live && status.held.length > 0 && (
        <FilteredMessages
          messages={status.held}
          busy={busy !== null}
          onAdd={(chat) => void keep(chat)}
          onOpen={(chat) => void open(chat)}
        />
      )}
      {status && live && (
        <LastCheck
          lastRun={status.lastRun}
          busy={busy}
          checked={checked}
          check={() => void check()}
          showPreview={() => void showPreview()}
        />
      )}
      {preview && <PreviewBlock preview={preview} hide={hidePreview} />}
      {status && live && (
        <Block
          head="Replies"
          note="A reply you approve in Outbox goes into the chat’s composer in Beeper. You press Send there. A draft you typed yourself is never replaced."
        >
          {null}
        </Block>
      )}
    </ConnectionPage>
  )
}
