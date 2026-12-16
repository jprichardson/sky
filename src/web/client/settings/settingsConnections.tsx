/**
 * Connections — the account integrations Sky signs in with.
 *
 * A Google account signs in here the way `sky google:auth` does: the consent
 * page opens in a tab, and Sky's service receives the redirect on this
 * machine. Slack checks saved access silently and offers deliberate recovery.
 * Beeper Desktop approves Sky on its own page, opened from here, and so
 * does Notion (settingsNotion.tsx). API keys
 * belong to their integrations; TypeSafe validates its key before storage,
 * and so do the model providers under Services (settingsProviderKeys.tsx).
 */

import { Button, PasswordInput, TextInput } from '@mantine/core'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { ExtensionConnectionRows } from '../extensions/ExtensionConnectionRows.tsx'
import { SendingPermission } from './SendingPermission.tsx'
import { Block, mono, refusalOf, Row, UNREACHABLE } from './settingsBlocks.tsx'
import { ConnectionPage } from './settingsConnectionPage.tsx'
import { MacMessagesRow } from './settingsMacMessages.tsx'
import { NotionRow } from './settingsNotion.tsx'
import { PROVIDER_KEY_ORDER, PROVIDER_KEY_PAGES } from './settingsProviderKeys.tsx'
import { connectionHref } from './settingsRoutes.ts'

// ── What the service answers (mirrors handler/settings/connections.ts) ──

interface GoogleAccountRow {
  email: string
  sending?: boolean
  trash?: boolean
  grants: string[]
  /** What it should cover but does not — a box left unticked */
  missing: string[]
  /** Set when Sky made the Google Cloud side itself */
  setup?: { projectId: string; at: string }
}

interface SecretRow {
  category: string
  name: string
  type: 'login' | 'secret'
  label: string
  sub: string
  tail?: string
}

export interface ConnectionsData {
  accessError?: string
  google: { client: boolean; accounts: GoogleAccountRow[]; leftovers: string[]; setup: string[] }
  secrets: SecretRow[]
}

export type SlackStatus =
  | { installed: false }
  | {
      installed: true
      ok: true
      workspace: string | null
      team: string | null
      user: string | null
      userId?: string
      sending?: boolean
      displayName?: string | null
    }
  | {
      installed: true
      ok: false
      error: string
      workspace?: string
      reason?: 'keychain' | 'expired' | 'missing' | 'network' | 'unavailable' | 'paused'
    }

type ConnectState = { status: 'waiting' } | { status: 'done'; email: string } | { status: 'failed'; message: string }

type BeeperStatus = {
  running: boolean
  version?: string
  connected: boolean
  expired?: boolean
  expiresAt?: string
  accounts: { id: string; network: string; status: string; save: boolean; chosen: boolean }[]
  error?: string
}

type BeeperConnectState =
  | { status: 'waiting' }
  | { status: 'done'; expiresAt?: string }
  | { status: 'failed'; message: string }

type TypeSafeStatus = {
  connected: boolean
  tail?: string
  models: string[]
  refused?: boolean
  error?: string
}

export const API = '/settings/_api/connections'

/** The sign-in is asked after this often while the tab is open. */
export const SIGN_IN_POLL_MS = 1500
const SLACK_RETRY_MS = 5000

// ── Talking to the service ──────────────────────────────────────────

export function postJson(url: string, body: unknown, signal?: AbortSignal): Promise<Response | null> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  }).catch(() => null)
}

export function useConnections() {
  const [data, setData] = useState<ConnectionsData | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      const r = await fetch(`${API}?accountsOnly=true`)
      if (r.ok) {
        const next = (await r.json()) as ConnectionsData
        setData(next)
        setNote(null)
        return next
      }
      setNote(await refusalOf(r))
    } catch {
      setNote(UNREACHABLE)
    }
    return null
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const gmailPermissionChanged = (email: string, key: 'sending' | 'trash', enabled: boolean) => {
    setData((current) => {
      if (!current) return current
      const accounts = current.google.accounts.map((account) =>
        account.email === email ? { ...account, [key]: enabled } : account,
      )
      return { ...current, google: { ...current.google, accounts } }
    })
  }
  return { data, note, reload, gmailPermissionChanged }
}

// ── Slack: silent status checks and deliberate recovery ───────────

function useSlack() {
  const workspace = new URLSearchParams(window.location.search).get('slackWorkspace') ?? undefined
  const [status, setStatus] = useState<SlackStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [warn, setWarn] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const pending = useRef<AbortController | null>(null)

  const ask = useCallback(
    (how: 'status' | 'check' | 'reconnect' | 'pause') => {
      if (pending.current) return
      const request = new AbortController()
      pending.current = request
      setBusy(true)
      setWarn(null)
      if (how !== 'status') setHint(null)
      const answer =
        how === 'reconnect' || how === 'pause'
          ? postJson(`${API}/slack/${how}`, { workspace }, request.signal)
          : fetch(`${API}/slack${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ''}`, {
              signal: request.signal,
            }).catch(() => null)
      void answer
        .then(async (r) => {
          if (pending.current !== request) return
          if (!r || r.status >= 500) {
            if (how === 'pause' || how === 'reconnect') {
              const refusal = await refusalOf(r)
              if (pending.current === request) setWarn(refusal)
            } else setRetrying(true)
            return
          }
          if (!r?.ok) {
            const refusal = await refusalOf(r)
            if (pending.current === request) setWarn(refusal)
            return
          }
          const next = (await r.json()) as SlackStatus
          if (pending.current !== request) return
          setStatus(next)
          setRetrying(next.installed && !next.ok && next.reason === 'network')
          if ((how === 'reconnect' || how === 'check') && next.installed && next.ok) {
            const name = next.displayName?.trim()
            setHint(
              name
                ? `Connection successful. Signed in as ${name}.`
                : 'Connection successful. Your Slack profile name could not be retrieved.',
            )
          }
        })
        .catch(() => {
          if (pending.current !== request) return
          if (how === 'pause' || how === 'reconnect')
            setWarn("Couldn't confirm the Slack action. Check the connection and try again.")
          else setRetrying(true)
        })
        .finally(() => {
          if (pending.current !== request) return
          pending.current = null
          setBusy(false)
        })
    },
    [workspace],
  )

  useEffect(() => {
    setStatus(null)
    setRetrying(false)
    setWarn(null)
    setHint(null)
    ask('status')
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [ask])

  useEffect(() => {
    if (!retrying || busy) return
    // The silent endpoint enforces the server's cooldown before contacting Slack again.
    const timer = window.setTimeout(() => ask('status'), SLACK_RETRY_MS)
    return () => window.clearTimeout(timer)
  }, [ask, busy, retrying, status])

  useEffect(() => {
    const online = () => ask('status')
    const visible = () => {
      if (document.visibilityState === 'visible') ask('status')
    }
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [ask])

  return {
    status,
    busy,
    warn,
    hint,
    retrying,
    sendingChanged: (enabled: boolean) =>
      setStatus((current) =>
        current === status && current?.installed && current.ok ? { ...current, sending: enabled } : current,
      ),
    check: () => ask('check'),
    reconnect: () => ask('reconnect'),
    pause: () => ask('pause'),
  }
}

/** The Slack row: on the Connections page it leads to Slack's own page; on that page it is the workspace line. */
export function SlackRow({ navigate, onPage }: { navigate?: (to: string) => void; onPage?: boolean }) {
  const { status, busy, warn, hint, retrying, check, reconnect, pause, sendingChanged } = useSlack()
  const connected = Boolean(status?.installed && status.ok)
  const host = status?.installed && status.ok ? status.workspace?.replace(/^https?:\/\//, '').replace(/\/$/, '') : null
  const signedIn = status?.installed && status.ok ? status.displayName?.trim() : undefined
  const reason = status?.installed && !status.ok ? status.reason : undefined
  const recovery =
    reason === 'missing' ? 'Connect from Brave' : reason === 'expired' ? 'Refresh from Brave' : 'Restore access'
  const sub = retrying
    ? 'The connection is temporarily unavailable. Sky will retry automatically.'
    : !status
      ? warn
        ? 'Try checking the connection again.'
        : 'Checking…'
      : !status.installed
        ? 'Sky talks to Slack through agent-slack, which this Mac does not have.'
        : status.ok
          ? [onPage ? null : status.team, host, onPage && signedIn ? `signed in as ${signedIn}` : null]
              .filter(Boolean)
              .join(' · ') || 'Connected'
          : reason === 'keychain'
            ? 'macOS is blocking access to your saved Slack credentials. Syncing is paused.'
            : reason === 'expired' || reason === 'missing'
              ? 'Sign in to Slack in Brave, then connect or refresh your saved session.'
              : reason === 'network'
                ? 'Slack is temporarily unreachable. Sky will retry after a cooldown.'
                : 'Slack syncing is paused. Restore access when you are ready.'
  const trouble = warn ?? (status?.installed && !status.ok && !retrying ? status.error : null)

  const sender =
    onPage && status?.installed && status.ok && status.workspace && status.userId
      ? { provider: 'slack' as const, workspace: status.workspace, userId: status.userId }
      : undefined
  return (
    <>
      <Row
        label={onPage && connected ? (status?.installed && status.ok && status.team) || 'Workspace' : 'Slack'}
        last={onPage && !sender}
        sub={
          <>
            {sub}
            <div role="status" aria-atomic="true">
              {hint && <p className="sky-set-success">{hint}</p>}
            </div>
            {trouble && (
              <p className="sky-set-warn" role="alert">
                {trouble}
              </p>
            )}
            {status?.installed && !status.ok && !retrying && (
              <p>
                Restore access checks your saved session first. macOS may request your login password. Brave is used
                only if a new session is needed.
              </p>
            )}
          </>
        }
      >
        {retrying ? (
          <span className="sky-set-off" role="status">
            Reconnecting…
          </span>
        ) : warn ? (
          <span className="sky-set-off">Check failed</span>
        ) : status?.installed ? (
          status.ok ? (
            <span className="sky-set-status">Connected</span>
          ) : (
            <span className="sky-set-off">{reason === 'missing' ? 'Not connected' : 'Paused'}</span>
          )
        ) : null}
        {navigate && !onPage && connected && (
          <Button size="compact-sm" aria-label="Slack settings" onClick={() => navigate(connectionHref('slack'))}>
            ›
          </Button>
        )}
        {status?.installed !== false &&
          (retrying ? (
            <>
              <Button size="compact-sm" disabled={busy} onClick={check}>
                {busy ? 'Checking…' : 'Check now'}
              </Button>
              {status?.installed && (
                <Button size="compact-sm" disabled={busy} onClick={pause}>
                  Pause syncing
                </Button>
              )}
            </>
          ) : status?.installed && !status.ok ? (
            <Button size="compact-sm" variant="primary" disabled={busy} onClick={reconnect}>
              {busy ? 'Restoring…' : recovery}
            </Button>
          ) : (
            <>
              <Button size="compact-sm" disabled={busy} onClick={check}>
                {busy ? 'Checking…' : 'Check'}
              </Button>
              {status?.installed && status.ok && (
                <Button size="compact-sm" disabled={busy} onClick={pause}>
                  Pause syncing
                </Button>
              )}
            </>
          ))}
      </Row>
      {sender && status?.installed && status.ok && (
        <SendingPermission
          key={sender.workspace + sender.userId}
          sender={sender}
          enabled={status.sending === true}
          onChanged={sendingChanged}
          last
        />
      )}
    </>
  )
}

// ── Beeper: the chats on this Mac, through Beeper Desktop ───────────

const BEEPER_CONNECTED = 'Connected. Sky saves new messages every five minutes.'

function useBeeper() {
  const [status, setStatus] = useState<BeeperStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [warn, setWarn] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  const stop = useCallback(() => {
    if (timer.current) window.clearInterval(timer.current)
    timer.current = null
  }, [])
  useEffect(() => stop, [stop])

  const reload = useCallback(async () => {
    const r = await fetch(`${API}/beeper`).catch(() => null)
    if (!r?.ok) {
      setWarn(await refusalOf(r))
      return
    }
    setStatus((await r.json()) as BeeperStatus)
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])

  const connect = useCallback(async () => {
    setWarn(null)
    setHint(null)
    setBusy(true)
    // The tab opens on the click itself; after the round trip a browser may refuse to.
    const tab = window.open('', '_blank')
    const r = await postJson(`${API}/beeper/connect`, {})
    const refusal = await refusalOf(r)
    if (refusal || !r) {
      tab?.close()
      setWarn(refusal ?? UNREACHABLE)
      setBusy(false)
      return
    }
    const started = (await r.json()) as { id: string; url: string }
    if (tab) tab.location.href = started.url
    timer.current = window.setInterval(async () => {
      const res = await fetch(`${API}/beeper/connect/${started.id}`).catch(() => null)
      if (!res?.ok) return
      const state = (await res.json()) as BeeperConnectState
      if (state.status === 'waiting') return
      stop()
      setBusy(false)
      if (state.status === 'done') {
        setHint(BEEPER_CONNECTED)
        void reload()
      } else setWarn(state.message)
    }, SIGN_IN_POLL_MS)
  }, [reload, stop])

  const saveToken = useCallback(
    async (token: string) => {
      setWarn(null)
      setHint(null)
      setBusy(true)
      const refusal = await refusalOf(await postJson(`${API}/beeper/token`, { token }))
      setBusy(false)
      if (refusal) {
        setWarn(refusal)
        return false
      }
      setHint(BEEPER_CONNECTED)
      void reload()
      return true
    },
    [reload],
  )

  const disconnect = useCallback(async () => {
    setWarn(null)
    setHint(null)
    setBusy(true)
    const refusal = await refusalOf(await fetch(`${API}/beeper`, { method: 'DELETE' }).catch(() => null))
    setBusy(false)
    if (refusal) setWarn(refusal)
    else {
      setHint('Disconnected. Beeper still lists Sky under Settings → Integrations.')
      void reload()
    }
  }, [reload])

  return { status, busy, warn, hint, connect, saveToken, disconnect }
}

/** The row's one line: which networks are saved, and which wait for a decision. */
export function beeperSummary(accounts: BeeperStatus['accounts']): string {
  const saving = accounts.filter((account) => account.save).map((account) => account.network)
  const waiting = accounts.filter((account) => !account.save && !account.chosen).map((account) => account.network)
  const parts: string[] = []
  if (saving.length) parts.push(`Saving ${saving.join(', ')}.`)
  if (waiting.length)
    parts.push(`${waiting.join(', ')} ${waiting.length === 1 ? 'is new and waits' : 'are new and wait'} for you.`)
  if (!parts.length)
    parts.push(accounts.length ? 'Nothing saved yet. Choose what to save.' : 'Beeper has no chat accounts yet.')
  return parts.join(' ')
}

function BeeperRow({ navigate }: { navigate: (to: string) => void }) {
  const { status, busy, warn, hint, connect, saveToken } = useBeeper()
  const [tokenForm, setTokenForm] = useState(false)
  const [token, setToken] = useState('')
  const live = Boolean(status?.connected && !status?.expired)
  const sub = !status
    ? warn
      ? 'Try again in a moment.'
      : 'Checking…'
    : status.expired
      ? 'The connection ran out. Connect again to keep saving messages.'
      : status.connected
        ? status.running
          ? beeperSummary(status.accounts)
          : 'Connected. Open Beeper Desktop to keep saving messages.'
        : status.running
          ? 'WhatsApp, iMessage, Signal and the other chats Beeper Desktop carries, saved as messages.'
          : 'Beeper Desktop is not running on this Mac. Open it to connect.'
  const trouble = warn ?? status?.error ?? null

  return (
    <>
      <Row
        label="Beeper"
        sub={
          <>
            {sub}
            <div role="status" aria-atomic="true">
              {hint && <p className="sky-set-success">{hint}</p>}
            </div>
            {trouble && (
              <p className="sky-set-warn" role="alert">
                {trouble}
              </p>
            )}
          </>
        }
      >
        {status &&
          (live ? (
            <span className="sky-set-status">Connected</span>
          ) : (
            <span className="sky-set-off">Not connected</span>
          ))}
        {status && live && (
          <Button size="compact-sm" aria-label="Beeper settings" onClick={() => navigate(connectionHref('beeper'))}>
            ›
          </Button>
        )}
        {status && !live && status.running && (
          <Button size="compact-sm" variant="primary" disabled={busy} onClick={() => void connect()}>
            {busy ? 'Waiting for Beeper…' : status.expired ? 'Connect again' : 'Connect'}
          </Button>
        )}
        {status && !live && !tokenForm && (
          <Button size="compact-sm" disabled={busy} onClick={() => setTokenForm(true)}>
            Use a token
          </Button>
        )}
      </Row>
      {tokenForm && (
        <div className="sky-set-form">
          <p className="sky-set-sub">
            In Beeper Desktop, open Settings → Integrations, press + beside Approved connections, and paste the token it
            makes here.
          </p>
          <div className="sky-set-form-grid">
            <PasswordInput size="sm" label="Token" value={token} onChange={(e) => setToken(e.currentTarget.value)} />
          </div>
          <div className="sky-set-form-foot">
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !token.trim()}
              onClick={() =>
                void saveToken(token.trim()).then((ok) => {
                  if (ok) {
                    setToken('')
                    setTokenForm(false)
                  }
                })
              }
            >
              Save to keychain
            </Button>
            <Button size="sm" disabled={busy} onClick={() => setTokenForm(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

// ── Google: the rows lead to Google's own page ──────────────────────

function AccountsBlock({ data, navigate }: { data: ConnectionsData; navigate: (to: string) => void }) {
  const { google } = data
  const toGoogle = () => navigate(connectionHref('google'))
  return (
    <Block head="Accounts">
      <SlackRow navigate={navigate} />
      <BeeperRow navigate={navigate} />
      <MacMessagesRow />
      <NotionRow navigate={navigate} />
      <ExtensionConnectionRows navigate={navigate} />
      {google.accounts.length === 0 && (
        <Row label="Google" sub="Mail, Calendar, Drive and Docs. Sign in, tick the boxes — Sky sets up the rest." last>
          <span className="sky-set-off">Not connected</span>
          <Button size="compact-sm" variant="primary" onClick={toGoogle}>
            Connect
          </Button>
        </Row>
      )}
      {google.accounts.map((account, index) => (
        <Fragment key={account.email}>
          <Row
            label="Google"
            sub={
              <>
                {account.email}
                {account.grants.length > 0 && (
                  <span className="sky-set-chips">
                    {account.grants.map((grant) => (
                      <span key={grant} className="sky-set-chip">
                        {grant}
                      </span>
                    ))}
                  </span>
                )}
                {account.missing.length > 0 && (
                  <span className="sky-set-line sky-set-warn">
                    {account.missing.join(' and ')} not ticked — connect again.
                  </span>
                )}
              </>
            }
            last={index === google.accounts.length - 1}
          >
            <span className="sky-set-status">Connected</span>
            <Button size="compact-sm" aria-label="Google settings" onClick={toGoogle}>
              ›
            </Button>
          </Row>
        </Fragment>
      ))}
    </Block>
  )
}

// ── TypeSafe: the key for Jev, checked with TypeSafe ────────────────

export function useTypeSafe() {
  const [status, setStatus] = useState<TypeSafeStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [warn, setWarn] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)

  const reload = useCallback(async () => {
    const r = await fetch(`${API}/typesafe`).catch(() => null)
    if (!r?.ok) {
      setWarn(await refusalOf(r))
      return
    }
    setStatus((await r.json()) as TypeSafeStatus)
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])

  const saveKey = useCallback(
    async (key: string) => {
      setWarn(null)
      setHint(null)
      setBusy(true)
      const refusal = await refusalOf(await postJson(`${API}/typesafe/key`, { key }))
      setBusy(false)
      if (refusal) {
        setWarn(refusal)
        return false
      }
      setHint('Saved. TypeSafe accepts the key.')
      void reload()
      return true
    },
    [reload],
  )

  const remove = useCallback(async () => {
    setWarn(null)
    setHint(null)
    setBusy(true)
    const refusal = await refusalOf(await fetch(`${API}/typesafe`, { method: 'DELETE' }).catch(() => null))
    setBusy(false)
    if (refusal) setWarn(refusal)
    else {
      setHint('Removed from the keychain.')
      void reload()
    }
  }, [reload])

  return { status, busy, warn, hint, saveKey, remove }
}

export function TypeSafeRow({ last }: { last: boolean }) {
  const { status, busy, warn, hint, saveKey, remove } = useTypeSafe()
  const [form, setForm] = useState(false)
  const [key, setKey] = useState('')
  const [confirming, setConfirming] = useState(false)
  const close = () => {
    setForm(false)
    setKey('')
  }
  const sub = !status
    ? warn
      ? 'Try again in a moment.'
      : 'Checking…'
    : !status.connected
      ? 'For Jev, TypeSafe’s decision model. Keys are made at console.typesafe.ai.'
      : status.refused
        ? 'TypeSafe no longer accepts this key. Save a new one.'
        : status.models.length
          ? `Models: ${status.models.join(', ')}`
          : 'Stored.'
  const trouble = warn ?? (status?.error && !status.refused ? status.error : null)

  return (
    <>
      <Row
        label="TypeSafe API key"
        sub={
          <>
            {sub}
            <div role="status" aria-atomic="true">
              {hint && <p className="sky-set-success">{hint}</p>}
            </div>
            {trouble && (
              <p className="sky-set-warn" role="alert">
                {trouble}
              </p>
            )}
          </>
        }
        last={last && !form}
      >
        {status?.tail && mono(`•••• ${status.tail}`)}
        {status &&
          (!status.connected ? (
            <span className="sky-set-off">Not set</span>
          ) : status.refused ? (
            <span className="sky-set-off">Refused</span>
          ) : (
            <span className="sky-set-status">Connected</span>
          ))}
        {status && (
          <Button size="compact-sm" disabled={busy} onClick={() => (form ? close() : setForm(true))}>
            {status.connected ? 'Change' : 'Add'}
          </Button>
        )}
        {status?.connected &&
          (confirming ? (
            <Button
              size="compact-sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                setConfirming(false)
                void remove()
              }}
            >
              Really remove
            </Button>
          ) : (
            <Button size="compact-sm" disabled={busy} onClick={() => setConfirming(true)}>
              Remove
            </Button>
          ))}
      </Row>
      {form && (
        <div className="sky-set-form">
          <p className="sky-set-sub">
            In the TypeSafe console, open Settings → API keys, make a key, and paste it here. Sky asks TypeSafe to
            confirm it before it goes in your keychain.
          </p>
          <div className="sky-set-form-grid">
            <PasswordInput size="sm" label="API key" value={key} onChange={(e) => setKey(e.currentTarget.value)} />
          </div>
          <div className="sky-set-form-foot">
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !key.trim()}
              onClick={() =>
                void saveKey(key.trim()).then((ok) => {
                  if (ok) close()
                })
              }
            >
              {busy ? 'Checking with TypeSafe…' : 'Save to keychain'}
            </Button>
            <Button size="sm" disabled={busy} onClick={close}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

export function TypeSafeMain({ navigate }: { navigate: (to: string) => void }) {
  return (
    <ConnectionPage
      name="TypeSafe"
      gives="Connect Jev’s decision models to Sky. Your API key is saved in the OS credential store."
      navigate={navigate}
    >
      <Block head="API key">
        <TypeSafeRow last />
      </Block>
    </ConnectionPage>
  )
}

/** Account and API key setup stays with each integration. */
export function ConnectionsPane({ navigate }: { navigate: (to: string) => void }) {
  const { data, note, reload } = useConnections()
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [restoreNote, setRestoreNote] = useState<string | null>(null)
  const restore = async () => {
    if (restoring) return
    setRestoring(true)
    setRestoreError(null)
    setRestoreNote(null)
    try {
      const response = await postJson(`${API}/restore`, {})
      const refusal = await refusalOf(response)
      if (refusal) setRestoreError(refusal)
      const refreshed = await reload()
      if (!refusal && refreshed && !refreshed.accessError) setRestoreNote('Keychain access restored.')
    } finally {
      setRestoring(false)
    }
  }
  return (
    <>
      {note && <div className="sky-condensed">— {note} —</div>}
      {data && (data.accessError || restoring || restoreError || restoreNote) && (
        <Block
          head="Account access"
          note="Restore access here if macOS needs your approval to read connected accounts."
        >
          {!restoring && (restoreError || data.accessError) && (
            <p className="sky-set-warn" role="alert">
              {restoreError ?? data.accessError}
            </p>
          )}
          <Button size="sm" variant="secondary" loading={restoring} onClick={() => void restore()}>
            Restore access
          </Button>
          {restoring && <p role="status">Restoring access… Approve any macOS Keychain prompts.</p>}
          {!restoring && restoreNote && <p role="status">{restoreNote}</p>}
        </Block>
      )}
      {data && <AccountsBlock data={data} navigate={navigate} />}
      <Block head="Services">
        {PROVIDER_KEY_ORDER.map((provider) => (
          <Row key={provider} label={PROVIDER_KEY_PAGES[provider].name} sub={PROVIDER_KEY_PAGES[provider].row}>
            <Button
              size="compact-sm"
              aria-label={`Manage ${PROVIDER_KEY_PAGES[provider].name} key`}
              onClick={() => navigate(connectionHref(provider))}
            >
              Manage key
            </Button>
          </Row>
        ))}
        <Row label="TypeSafe" sub="Jev’s decision model. Configure its API key." last>
          <Button size="compact-sm" onClick={() => navigate(connectionHref('typesafe'))}>
            Manage key
          </Button>
        </Row>
      </Block>
    </>
  )
}
