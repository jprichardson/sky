/**
 * Connections — account integrations and their existing Keychain setup routes.
 *
 * The account page requests accountsOnly to skip generic secret reads.
 * The legacy list/write/delete routes remain compatible with existing
 * consumers; their responses contain presence, usernames and key tails,
 * never complete secret values. Password manager setup lives separately
 * under Browser automation and does not consume these legacy secret routes.
 *
 * Slack's credentials are agent-slack's: checks stay silent, and explicit
 * recovery restores saved access before a Brave import. Beeper Desktop
 * signs in from here the way `sky beeper:auth` does, or takes a token made
 * in the app. Notion signs in with one click through the MCP server it runs
 * for AI apps: Sky registers itself, Notion shows its own approval page, and
 * the grant renews itself. TypeSafe's validated setup lives under
 * Connections; its key is still stored only after TypeSafe accepts it.
 */

import { type Context, Hono } from 'hono'
import { z } from 'zod'
import type { SlackIssue } from '#commands/all/slack/lib/connection.ts'
import type { SlackChannelsView } from '#commands/all/slack/pull/lib/status.ts'
import type { BeeperPreview, HeldChat, LastRun } from '#lib/beeper/mod.ts'
import { BEEPER_SECRETS_CATEGORY } from '#lib/beeper/secrets.ts'
import {
  type CloudSetupState,
  GOOGLE_CLOUD_SETUP_STEPS,
  GOOGLE_SECRETS_CATEGORY,
  hasAnyOAuthClient,
  hasGmailScope,
  leftoverProjects,
  listAccountEmails,
  loadAccountTokens,
  saveOAuthClient,
  type StoredTokens,
} from '#lib/google/mod.ts'
import type { MacMessagesStatus } from '#lib/macMessages/mod.ts'
import type { GmailTrashPermissions, SendPermissions } from '#lib/messaging/permissions.ts'
import { NOTION_GRANT_ENTRY, NOTION_SECRETS_CATEGORY } from '#lib/notion/secrets.ts'
import { KeychainAccessError } from '#lib/secrets/keychainProtocol.ts'
import { createLogin, createSecret, updateEntry } from '#lib/secrets/marshal.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import type { EntityType, IndexEntry, SecretEntry } from '#lib/secrets/types.ts'
import { TYPESAFE_SECRET } from '#shared/ai/typesafe/client.ts'
import type { SlackForYou } from '#shared/config/types.ts'
import { createProviderKeyRoutes, type ProviderKeysHost } from './providerKeys.ts'
import { secretFieldError, type SecretField } from './secretValidation.ts'
import type { SlackCaptureChange, SlackCaptureHost } from './slackCapture.ts'

export { SECRET_CATEGORY, SECRET_NAME } from './secretValidation.ts'

// ── What the page is told ───────────────────────────────────────────

export interface GoogleAccountRow {
  email: string
  sending?: boolean
  trash?: boolean
  /** What the grant covers: Mail, Calendar, Drive, Docs */
  grants: string[]
  /** What it should cover but does not — a box left unticked */
  missing: string[]
  /** Set when Sky made the Google Cloud side itself: which project, and when */
  setup?: { projectId: string; at: string }
}

/** One keychain entry — its name and type, never its value. */
export interface SecretRow {
  category: string
  name: string
  type: EntityType
  /** In plain words: "Cerebras API key", or the category, or category · name */
  label: string
  /** The kind, and what tells two entries apart — a login's username */
  sub: string
  /** A key's last four characters, when it is long enough that they give nothing away */
  tail?: string
}

export interface ConnectionsData {
  accessError?: string
  google: {
    /** A client pair is stored — shared, or one Sky made — so a plain sign-in can start */
    client: boolean
    accounts: GoogleAccountRow[]
    /** Projects Sky made in earlier tries that no account uses — a sweep shuts them down */
    leftovers: string[]
    /** The one-time Google Cloud steps, for the client form */
    setup: string[]
  }
  /** Every keychain entry but the Google ones, by category then name */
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
  | ({ installed: true; ok: false; error: string } & Partial<SlackIssue>)

/** The channel cache as Slack's page reads it (commands/all/slack/pull/lib/status.ts), with the For you rules. */
export type SlackPageView = SlackChannelsView & { forYou: SlackForYou }

/** What a check-now pull came to. */
export type SlackPullOutcome =
  | { ran: true; added: number; channels: number; threads: number; read: number; muted: number; errors: number }
  | { ran: false; reason: string }

/** Slack's two piles, counted; or why they could not be. */
export type SlackMarks = { todos: number; overdue: number; saved: number } | { unavailable: string }

/** How a Google sign-in started from the page is going. */
export type GoogleConnectState =
  | { status: 'waiting' }
  | { status: 'done'; email: string }
  | { status: 'failed'; message: string }

/** Sky's automated Google Cloud setup, as the page reads it — see lib/google/cloudSetup. */
export type GoogleSetupState = CloudSetupState

/** One chat account Beeper carries, with what Sky does with it. */
export type BeeperAccountRow = {
  /** Beeper's account id, the key for the rule */
  id: string
  identity?: string
  userId?: string
  sending?: boolean
  network: string
  status: string
  /** New messages are saved */
  save: boolean
  /** Group chats are saved too */
  groups: boolean
  /** A one-to-one chat from someone with no name in the contacts is held for a look */
  holdUnknown: boolean
  holdPitches?: boolean
  /** The person has decided at least once; until then the row reads as new */
  chosen: boolean
  /** Chats of this account the notebook holds */
  chats: number
}

/** Beeper Desktop on this Mac, and Sky's grant to it. */
export type BeeperStatus = {
  /** The desktop app answers */
  running: boolean
  version?: string
  /** A grant is stored */
  connected: boolean
  /** The stored grant no longer works: past its expiry, or refused by Beeper */
  expired?: boolean
  expiresAt?: string
  /** The chat accounts Beeper carries, when it could be asked; Slack accounts stay out */
  accounts: BeeperAccountRow[]
  /** Why the accounts could not be listed, in plain words */
  error?: string
  /** The last check, when one has run */
  lastRun?: LastRun
  /** Chats from unknown senders, held for a look, newest first */
  held: (HeldChat & { chat: string })[]
}

/** What the person may change about one account. */
export type BeeperRuleChange = { save?: boolean; groups?: boolean; holdUnknown?: boolean; holdPitches?: boolean }

/** What a check-now run came to. */
export type BeeperCheckOutcome =
  | { ran: true; chats: number; messages: number; files: number; complete: boolean }
  | { ran: false; reason: string }

/** How a Beeper sign-in started from the page is going. */
export type BeeperConnectState =
  | { status: 'waiting' }
  | { status: 'done'; expiresAt?: string }
  | { status: 'failed'; message: string }

/** Notion's grant on this machine, and who it belongs to. */
export type NotionStatus = {
  /** A grant is stored */
  connected: boolean
  /** Notion turned the grant away and it could not be renewed: sign in again */
  expired?: boolean
  /** The workspace and the person, as Notion names them */
  workspace?: string
  user?: string
  email?: string
  /** Why Notion could not be asked, in plain words */
  error?: string
}

/** How a Notion sign-in started from the page is going. */
export type NotionConnectState =
  | { status: 'waiting' }
  | { status: 'done'; workspace?: string }
  | { status: 'failed'; message: string }

/** TypeSafe's key on this machine, and whether TypeSafe takes it. */
export type TypeSafeStatus = {
  /** A key is stored */
  connected: boolean
  /** The stored key's last four characters, when it is long enough that they give nothing away */
  tail?: string
  /** The models the key may use, when TypeSafe could be asked */
  models: string[]
  /** TypeSafe turned the stored key away: mistyped, or revoked since */
  refused?: boolean
  /** Why the models could not be listed, in plain words */
  error?: string
}

/** The host behind the routes — production is the keychain and the machine, tests script it. */
export interface ConnectionsHost {
  permissions?: SendPermissions
  gmailTrash?: GmailTrashPermissions
  /** The keychain — in tests, a store in memory */
  secrets: SecretsProvider
  /** The model providers, by id and in plain words — a key stored under one is named after it */
  providers: () => Array<{ id: string; label: string }>
  google: {
    /** Starts a sign-in: the URL for the browser and an id to ask after; null when no client is stored. An email means that account, again. */
    connect: (options?: { email?: string }) => Promise<{ id: string; url: string } | null>
    /** How a sign-in is going; null for an id this process never issued */
    connection: (id: string) => GoogleConnectState | null
    setup: {
      /** Starts Sky's automated setup in a window — or only its sweep of leftovers; null while one is already running */
      start: (options?: { tidy?: boolean }) => { id: string } | null
      /** How it is going; null for an id this process never issued */
      state: (id: string) => GoogleSetupState | null
      /** The person did the waiting step by hand — look again */
      continue: (id: string) => boolean
      cancel: (id: string) => boolean
    }
  }
  slack: {
    status: (workspace?: string) => Promise<SlackStatus>
    /** Explicit recovery; restores Keychain access before deciding whether a Brave import is needed. */
    reconnect: (workspace?: string) => Promise<SlackStatus>
    pause?: (workspace?: string) => Promise<void>
    /** The channel cache: which channels Sky keeps, what it kept, the recent checks, the For you rules; null without a workspace */
    channels?: () => Promise<SlackPageView | null>
    /** Leave a channel out, or keep it again; false when the roster does not know it */
    mute?: (id: string, muted: boolean) => Promise<boolean>
    /** Run a pull now */
    pull?: () => Promise<SlackPullOutcome>
    /** The To-dos and Saved piles, counted */
    marks?: () => Promise<SlackMarks>
    /** The existing scheduler's Saved and To-dos capture charter. */
    captureAutomation?: SlackCaptureHost
  }
  beeper: {
    status: () => Promise<BeeperStatus>
    /** Starts a sign-in: the approval URL for the browser and an id to ask after; null when the app is not running */
    connect: () => Promise<{ id: string; url: string } | null>
    connection: (id: string) => BeeperConnectState | null
    /** Store a token made in Beeper; a refusal names what went wrong */
    token: (token: string) => Promise<{ ok: true } | { ok: false; message: string }>
    disconnect: () => Promise<void>
    /** Change what Sky does with one account; false when the account is unknown */
    rule: (id: string, change: BeeperRuleChange) => Promise<boolean>
    /** What a check would do, chat by chat; null when the app is not running */
    preview: () => Promise<BeeperPreview | null>
    /** Run a check now */
    check: () => Promise<BeeperCheckOutcome>
    /** Save a held chat from now on: its sender counts as known; false when nothing is held under that id */
    keep: (chat: string) => Promise<boolean>
    /** Bring Beeper Desktop to the front on a chat; null when the app is not running */
    open: (chat: string) => Promise<boolean | null>
  }
  /** Notion, through the MCP server it runs for AI apps; absent in tests that leave it out */
  notion?: {
    status: () => Promise<NotionStatus>
    /** Starts a sign-in: Notion's approval URL for the browser and an id to ask after */
    connect: () => Promise<{ id: string; url: string }>
    /** How a sign-in is going; null for an id this process never issued */
    connection: (id: string) => NotionConnectState | null
    disconnect: () => Promise<void>
  }
  /** Messages on this Mac: whether this process may read its Contacts and Messages, the names behind Beeper's iMessage numbers; absent off a Mac */
  macMessages?: {
    status: () => Promise<MacMessagesStatus>
    /** Open the System Settings pane where Full Disk Access is granted; false when it could not be opened */
    openSettings: () => Promise<boolean>
  }
  typesafe: {
    status: () => Promise<TypeSafeStatus>
    /** Check a pasted key with TypeSafe, then store it; a refusal names what went wrong */
    key: (key: string) => Promise<{ ok: true } | { ok: false; message: string }>
    disconnect: () => Promise<void>
  }
  /** The model providers' keys — Anthropic, OpenAI, Cerebras — under Services; absent in tests that leave them out */
  keys?: ProviderKeysHost
}

/**
 * The store is category and name; a category with one entry — a provider's
 * key — has nothing to name, and the terminal fills the slot with this. It
 * is filled in for a blank name and never printed.
 */
export const KEY_ENTRY_NAME = 'main'

// ── Presence, never values ──────────────────────────────────────────

/** A scope's plain word; scopes that mean nothing to a person are left out. */
const GRANTS: ReadonlyArray<[match: string | RegExp, label: string]> = [
  ['/auth/gmail', 'Mail'],
  ['/auth/calendar', 'Calendar'],
  ['/auth/drive', 'Drive'],
  [/\/auth\/(documents|spreadsheets|presentations)/, 'Docs'],
]

export function grantsOf(tokens: StoredTokens | null): string[] {
  if (!tokens) return []
  return GRANTS.filter(([match]) =>
    tokens.scopes.some((scope) => (typeof match === 'string' ? scope.includes(match) : match.test(scope))),
  ).map(([, label]) => label)
}

/** Shorter than this, four characters would give a secret away. */
const TAIL_MIN = 12

/** The last four characters of a key, or nothing when the key is short. */
export function tailOf(value: string): string | undefined {
  return value.length >= TAIL_MIN ? value.slice(-4) : undefined
}

/**
 * One entry as the page reads it. A provider's key is named after the
 * provider; the filler name is never printed; a login shows its username;
 * a key shows its tail — only when the index and the entry agree it is one.
 */
export function secretRow(index: IndexEntry, entry: SecretEntry | null, providers: Map<string, string>): SecretRow {
  const bare = index.name === KEY_ENTRY_NAME
  const provider = bare ? providers.get(index.category) : undefined
  const label = provider ? `${provider} API key` : bare ? index.category : `${index.category} · ${index.name}`
  const user = entry?.type === 'login' ? entry.user : undefined
  const sub = index.type === 'login' ? (user ? `Login · ${user}` : 'Login') : provider ? '' : 'Secret'
  const tail = index.type === 'secret' && entry?.type === 'secret' ? tailOf(entry.val) : undefined
  return { category: index.category, name: index.name, type: index.type, label, sub, ...(tail ? { tail } : {}) }
}

export async function describeConnections(host: ConnectionsHost, includeSecrets = true): Promise<ConnectionsData> {
  const { secrets } = host
  const index = await secrets.list()
  let accessError: string | undefined
  const unavailable = (error: unknown) => {
    accessError = error instanceof Error ? error.message : 'Keychain access is unavailable.'
    return null
  }

  const accounts = await Promise.all(
    (await listAccountEmails(secrets)).map(async (email) => {
      const tokens = await loadAccountTokens(secrets, email).catch(unavailable)
      const grants = grantsOf(tokens)
      const mail = tokens && hasGmailScope(tokens)
      return {
        email,
        grants,
        ...(mail && host.permissions ? { sending: await host.permissions.enabled({ provider: 'gmail', email }) } : {}),
        ...(mail && host.gmailTrash ? { trash: await host.gmailTrash.enabled(email) } : {}),
        missing: tokens ? GRANTS.map(([, label]) => label).filter((label) => !grants.includes(label)) : [],
        ...(tokens?.setup ? { setup: tokens.setup } : {}),
      }
    }),
  )

  const providers = new Map(host.providers().map((provider) => [provider.id, provider.label]))
  const rest = index
    .filter(
      (e) =>
        e.category !== GOOGLE_SECRETS_CATEGORY &&
        e.category !== BEEPER_SECRETS_CATEGORY &&
        e.category !== TYPESAFE_SECRET.category &&
        !(e.category === NOTION_SECRETS_CATEGORY && e.name === NOTION_GRANT_ENTRY),
    )
    .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
  const rows = includeSecrets
    ? await Promise.all(
        rest.map(async (e) => secretRow(e, await secrets.get(e.category, e.name).catch(unavailable), providers)),
      )
    : []

  return {
    ...(accessError ? { accessError } : {}),
    google: {
      client: await hasAnyOAuthClient(secrets),
      accounts,
      leftovers: await leftoverProjects(secrets, ''),
      setup: [...GOOGLE_CLOUD_SETUP_STEPS],
    },
    secrets: rows,
  }
}

// ── Writes ──────────────────────────────────────────────────────────

export type SecretInput =
  | { category: string; name: string; type: 'secret'; value: string }
  | { category: string; name: string; type: 'login'; user: string; pass: string }

export interface SecretInputError {
  field: SecretField | 'type'
  message: string
}

/** A rejected value names its field, so the form can highlight it. A blank name is the filler. */
export function readSecretInput(body: unknown): SecretInput | SecretInputError {
  const b = (body ?? {}) as Record<string, unknown>
  const category = typeof b.category === 'string' ? b.category.trim() : ''
  const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : KEY_ENTRY_NAME
  for (const [field, value] of [
    ['category', category],
    ['name', name],
  ] as const) {
    const message = secretFieldError(field, value)
    if (message) return { field, message }
  }
  if (b.type === 'secret') {
    const value = typeof b.value === 'string' ? b.value.trim() : ''
    const message = secretFieldError('value', value)
    if (message) return { field: 'value', message }
    return { category, name, type: 'secret', value }
  }
  if (b.type === 'login') {
    const user = typeof b.user === 'string' ? b.user.trim() : ''
    const pass = typeof b.pass === 'string' ? b.pass : ''
    for (const [field, value] of [
      ['user', user],
      ['pass', pass],
    ] as const) {
      const message = secretFieldError(field, value)
      if (message) return { field, message }
    }
    return { category, name, type: 'login', user, pass }
  }
  return { field: 'type', message: 'Choose key or token, or login.' }
}

/** The entry to store: same type as before keeps the entry's history; a new type starts fresh. */
export function entryFor(input: SecretInput, existing: SecretEntry | null): SecretEntry {
  if (input.type === 'secret') {
    return existing?.type === 'secret' ? updateEntry(existing, { val: input.value }) : createSecret(input.value)
  }
  return existing?.type === 'login'
    ? updateEntry(existing, { user: input.user, pass: input.pass })
    : createLogin({ user: input.user, pass: input.pass })
}

const message = (err: unknown) => ({ message: err instanceof Error ? err.message : String(err) })

function restoreFailure(err: unknown): { message: string } {
  if (!(err instanceof KeychainAccessError)) return message(err)
  if (err.status === -128) {
    return { message: 'Keychain recovery was cancelled. Try again when you are ready to approve the macOS prompt.' }
  }
  if (err.kind === 'timeout') {
    return { message: 'Keychain recovery timed out. Try again and complete the macOS approval prompt.' }
  }
  return {
    message:
      'macOS could not restore Keychain access. Open Keychain Access, lock and unlock your login keychain, then try again.',
  }
}

export function createConnectionsRoutes(host: ConnectionsHost): Hono {
  const app = new Hono()
  let restoring: Promise<void> | undefined
  app.post('/restore', async (c) => {
    if (!host.secrets.restoreAccess) return c.json({ message: 'Interactive Keychain access is unavailable.' }, 503)
    // Repeated clicks/tabs join the same deliberate attempt.
    restoring ??= host.secrets.restoreAccess().finally(() => {
      restoring = undefined
    })
    try {
      await restoring
      return c.json({ ok: true })
    } catch (err) {
      return c.json(restoreFailure(err), 503)
    }
  })

  // Everything the page shows — presence, never a value.
  app.get('/', async (c) => {
    try {
      return c.json(await describeConnections(host, c.req.query('accountsOnly') !== 'true'))
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  function permissionRefusal(c: Context) {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ message: 'Open Settings in Sky to change connection permissions.' }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json'))
      return c.json({ message: 'Expected a JSON request.' }, 400)
  }

  app.post('/google/trash', async (c) => {
    if (!host.gmailTrash) return c.json({ message: 'Gmail Trash is unavailable here.' }, 503)
    const refusal = permissionRefusal(c)
    if (refusal) return refusal
    const parsed = z
      .strictObject({ email: z.email(), enabled: z.boolean() })
      .safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Choose a connected Gmail account.' }, 400)
    const { email, enabled } = parsed.data
    try {
      if (enabled) {
        const tokens = await loadAccountTokens(host.secrets, email)
        if (!tokens || !hasGmailScope(tokens))
          return c.json({ message: `Reconnect ${email} with Mail access before allowing moves to Trash.` }, 409)
      }
      await host.gmailTrash.set(email, enabled)
      return c.json({ enabled })
    } catch {
      return c.json(
        { message: `Could not save the Trash setting for ${email}. Check the connection and try again.` },
        503,
      )
    }
  })

  const senderSchema = z.discriminatedUnion('provider', [
    z.strictObject({
      provider: z.literal('beeper'),
      accountID: z.string().min(1).max(512),
      userId: z.string().min(1).optional(),
    }),
    z.strictObject({ provider: z.literal('slack'), userId: z.string().regex(/^[UW][A-Z0-9]+$/), workspace: z.url() }),
    z.strictObject({ provider: z.literal('gmail'), email: z.email() }),
  ])
  app.post('/sending', async (c) => {
    if (!host.permissions) return c.json({ message: 'Sending is unavailable here.' }, 503)
    const refusal = permissionRefusal(c)
    if (refusal) return refusal
    const parsed = z
      .strictObject({ sender: senderSchema, enabled: z.boolean() })
      .safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Choose a connected account.' }, 400)
    const { sender, enabled } = parsed.data
    try {
      if (enabled && sender.provider === 'slack') {
        const status = await host.slack.status(sender.workspace)
        if (
          !status.installed ||
          !status.ok ||
          !status.workspace ||
          status.userId !== sender.userId ||
          new URL(status.workspace).origin !== new URL(sender.workspace).origin
        )
          return c.json({ message: 'Slack changed accounts. Reload the connection and try again.' }, 409)
      }
      if (enabled && sender.provider === 'gmail') {
        const tokens = await loadAccountTokens(host.secrets, sender.email)
        if (!tokens || !hasGmailScope(tokens))
          return c.json({ message: 'Reconnect this Google account with Mail access.' }, 409)
      }
      if (enabled && sender.provider === 'beeper') {
        const status = await host.beeper.status()
        if (
          !status.running ||
          !status.connected ||
          status.expired ||
          status.error ||
          !status.accounts.some(
            (account) =>
              account.id === sender.accountID &&
              account.userId === sender.userId &&
              !/^slack$/i.test(account.network) &&
              /^(connected|backfilling|unknown)$/i.test(account.status),
          )
        )
          return c.json({ message: 'Open Beeper Desktop and check this account, then reload Settings.' }, 409)
      }
      await host.permissions.set(sender, enabled)
      return c.json({ enabled })
    } catch {
      return c.json({ message: 'Could not save the sending permission. Check the connection and try again.' }, 503)
    }
  })

  async function withSending(status: SlackStatus) {
    if (!host.permissions || !status.installed || !status.ok || !status.workspace || !status.userId) return status
    const sending = await host.permissions.enabled({
      provider: 'slack',
      workspace: status.workspace,
      userId: status.userId,
    })
    return { ...status, sending }
  }
  // Slack status reads are silent; authentication UI belongs to explicit recovery only.
  app.get('/slack', async (c) => {
    try {
      return c.json(await withSending(await host.slack.status(c.req.query('workspace'))))
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  const restoringSlack = new Map<string, Promise<SlackStatus>>()
  app.post('/slack/reconnect', async (c) => {
    try {
      const body = await c.req.json<{ workspace?: string }>().catch(() => ({}))
      const workspace = 'workspace' in body && typeof body.workspace === 'string' ? body.workspace : undefined
      const key = workspace ?? ''
      let recovery = restoringSlack.get(key)
      if (!recovery) {
        recovery = host.slack.reconnect(workspace).finally(() => {
          restoringSlack.delete(key)
        })
        restoringSlack.set(key, recovery)
      }
      return c.json(await withSending(await recovery))
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/slack/pause', async (c) => {
    if (!host.slack.pause) return c.json({ message: 'Slack pause is unavailable.' }, 503)
    try {
      const body = await c.req.json<{ workspace?: string }>().catch(() => ({}))
      const workspace = 'workspace' in body && typeof body.workspace === 'string' ? body.workspace : undefined
      await host.slack.pause(workspace)
      return c.json(await host.slack.status(workspace))
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  // The channel cache: what Sky keeps from Slack, a channel switched off, a pull now, and the two piles.
  const NO_CACHE = { message: 'The Slack channel cache is unavailable here.' }
  app.get('/slack/channels', async (c) => {
    if (!host.slack.channels) return c.json(NO_CACHE, 503)
    try {
      const view = await host.slack.channels()
      return view
        ? c.json(view)
        : c.json({ message: 'Set slack.workspace in ~/.sky/config.jsonc, then run sky slack:auth.' }, 409)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/slack/channels/:id', async (c) => {
    if (!host.slack.mute) return c.json(NO_CACHE, 503)
    const body = (await c.req.json().catch(() => null)) as { on?: unknown } | null
    if (typeof body?.on !== 'boolean') return c.json({ message: 'expected { on }' }, 400)
    try {
      const known = await host.slack.mute(c.req.param('id'), !body.on)
      return known
        ? c.json({ ok: true })
        : c.json({ message: 'Sky does not know that channel yet. The next pull lists it.' }, 404)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/slack/pull', async (c) => {
    if (!host.slack.pull) return c.json(NO_CACHE, 503)
    try {
      return c.json(await host.slack.pull())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.get('/slack/marks', async (c) => {
    if (!host.slack.marks) return c.json(NO_CACHE, 503)
    try {
      return c.json(await host.slack.marks())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  app.get('/slack/capture-automation', async (c) => {
    if (!host.slack.captureAutomation) return c.json({ message: 'Slack capture automation is unavailable here.' }, 503)
    try {
      return c.json(await host.slack.captureAutomation.read())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/slack/capture-automation', async (c) => {
    if (!host.slack.captureAutomation) return c.json({ message: 'Slack capture automation is unavailable here.' }, 503)
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    if (
      !body ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'enabled' && key !== 'minutes') ||
      (body.enabled === undefined && body.minutes === undefined) ||
      (body.enabled !== undefined && typeof body.enabled !== 'boolean') ||
      (body.minutes !== undefined &&
        (typeof body.minutes !== 'number' ||
          !Number.isInteger(body.minutes) ||
          body.minutes < 1 ||
          body.minutes > 1440))
    )
      return c.json(
        { message: 'Provide enabled (true or false), minutes (a whole number from 1 to 1440), or both.' },
        400,
      )
    try {
      return c.json(await host.slack.captureAutomation.update(body as SlackCaptureChange))
    } catch (err) {
      return c.json(message(err), 409)
    }
  })

  // Beeper: the desktop app's sign-in, run from the page, or a token made in the app.
  app.get('/beeper', async (c) => {
    try {
      const status = await host.beeper.status()
      const accounts = await Promise.all(
        status.accounts.map(async (row) => ({
          ...row,
          sending: await host.permissions?.enabled({ provider: 'beeper', accountID: row.id, userId: row.userId }),
        })),
      )
      c.header('Cache-Control', 'no-store')
      if (c.req.query('accountsOnly') === 'true') {
        const { running, connected, expired, error } = status
        return c.json({
          running,
          connected,
          expired,
          error,
          accounts: accounts.map(({ id, network, identity, userId, sending, status }) => ({
            id,
            network,
            identity,
            userId,
            sending,
            status,
          })),
        })
      }
      return c.json({ ...status, accounts })
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/beeper/connect', async (c) => {
    try {
      const started = await host.beeper.connect()
      if (!started) return c.json({ message: 'Open Beeper Desktop first.' }, 409)
      return c.json(started)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.get('/beeper/connect/:id', (c) => {
    const state = host.beeper.connection(c.req.param('id'))
    return state ? c.json(state) : c.json({ message: 'no such sign-in' }, 404)
  })
  app.post('/beeper/token', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null
    const token = typeof body?.token === 'string' ? body.token.trim() : ''
    if (!token) return c.json({ message: 'Paste the token Beeper made.' }, 400)
    try {
      const saved = await host.beeper.token(token)
      return saved.ok ? c.json({ ok: true }) : c.json({ message: saved.message }, 400)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.delete('/beeper', async (c) => {
    try {
      await host.beeper.disconnect()
      return c.json({ ok: true })
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  // What Sky does with one of Beeper's accounts: save it or not, groups or not.
  app.post('/beeper/accounts/:id', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      save?: unknown
      groups?: unknown
      holdUnknown?: unknown
      holdPitches?: unknown
    } | null
    const change: BeeperRuleChange = {
      ...(typeof body?.save === 'boolean' ? { save: body.save } : {}),
      ...(typeof body?.groups === 'boolean' ? { groups: body.groups } : {}),
      ...(typeof body?.holdUnknown === 'boolean' ? { holdUnknown: body.holdUnknown } : {}),
      ...(typeof body?.holdPitches === 'boolean' ? { holdPitches: body.holdPitches } : {}),
    }
    if (!Object.keys(change).length)
      return c.json({ message: 'expected { save }, { groups }, { holdUnknown } or { holdPitches }' }, 400)
    try {
      const known = await host.beeper.rule(c.req.param('id'), change)
      return known ? c.json({ ok: true }) : c.json({ message: 'Beeper does not carry that account.' }, 404)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.get('/beeper/preview', async (c) => {
    try {
      const preview = await host.beeper.preview()
      return preview ? c.json(preview) : c.json({ message: 'Open Beeper Desktop first.' }, 409)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/beeper/check', async (c) => {
    try {
      return c.json(await host.beeper.check())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  // A held chat the person wants after all: known from now on, and checked right away.
  app.post('/beeper/held/:chat/keep', async (c) => {
    try {
      const kept = await host.beeper.keep(c.req.param('chat'))
      if (!kept) return c.json({ message: 'Nothing is held under that chat.' }, 404)
      return c.json(await host.beeper.check())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/beeper/:collection{held|chats}/:chat/open', async (c) => {
    try {
      const opened = await host.beeper.open(c.req.param('chat'))
      if (opened === null) return c.json({ message: 'Open Beeper Desktop first.' }, 409)
      return opened ? c.json({ ok: true }) : c.json({ message: 'Beeper could not open this chat.' }, 503)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  // Notion: one click — Notion's own approval page, opened from the page.
  const NO_NOTION = { message: 'Notion is unavailable here.' }
  app.get('/notion', async (c) => {
    if (!host.notion) return c.json(NO_NOTION, 503)
    try {
      return c.json(await host.notion.status())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/notion/connect', async (c) => {
    if (!host.notion) return c.json(NO_NOTION, 503)
    try {
      return c.json(await host.notion.connect())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.get('/notion/connect/:id', (c) => {
    const state = host.notion?.connection(c.req.param('id'))
    return state ? c.json(state) : c.json({ message: 'no such sign-in' }, 404)
  })
  app.delete('/notion', async (c) => {
    if (!host.notion) return c.json(NO_NOTION, 503)
    try {
      await host.notion.disconnect()
      return c.json({ ok: true })
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  // Messages on this Mac: the names behind Beeper's iMessage numbers, and the permission that reads them.
  app.get('/mac-messages', async (c) => {
    if (!host.macMessages) return c.json({ message: 'Messages on this Mac is unavailable here.' }, 503)
    try {
      return c.json(await host.macMessages.status())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/mac-messages/open-settings', async (c) => {
    if (!host.macMessages) return c.json({ message: 'Messages on this Mac is unavailable here.' }, 503)
    try {
      const opened = await host.macMessages.openSettings()
      return opened ? c.json({ ok: true }) : c.json({ message: 'System Settings could not be opened.' }, 503)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  // TypeSafe: the key for Jev, checked with TypeSafe before it is stored.
  app.get('/typesafe', async (c) => {
    try {
      return c.json(await host.typesafe.status())
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.post('/typesafe/key', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { key?: unknown } | null
    const key = typeof body?.key === 'string' ? body.key.trim() : ''
    if (!key) return c.json({ message: 'Paste the API key from console.typesafe.ai.' }, 400)
    try {
      const saved = await host.typesafe.key(key)
      return saved.ok ? c.json({ ok: true }) : c.json({ message: saved.message }, 400)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.delete('/typesafe', async (c) => {
    try {
      await host.typesafe.disconnect()
      return c.json({ ok: true })
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  // The model providers' keys, each checked with its provider before it is stored.
  if (host.keys) app.route('/keys', createProviderKeyRoutes(host.keys))

  // One entry into the keychain — a key, a token, a login.
  app.post('/secret', async (c) => {
    const input = readSecretInput(await c.req.json().catch(() => null))
    if ('field' in input) return c.json(input, 400)
    try {
      const existing = await host.secrets.get(input.category, input.name)
      await host.secrets.set(input.category, input.name, entryFor(input, existing))
      return c.json({ ok: true })
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  // One entry out. An unknown name is a 404, not a silent no-op.
  app.delete('/secret/:category/:name', async (c) => {
    const { category, name } = c.req.param()
    try {
      const index = await host.secrets.list(category)
      if (!index.some((e) => e.name === name)) return c.json({ message: `nothing stored as ${category}/${name}` }, 404)
      if (category === GOOGLE_SECRETS_CATEGORY && name.includes('@')) {
        await host.gmailTrash?.set(name, false)
        await host.permissions?.set({ provider: 'gmail', email: name }, false)
      }
      await host.secrets.delete(category, name)
      return c.json({ ok: true })
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  // The Google Cloud client pair, once.
  app.post('/google/client', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { clientId?: unknown; clientSecret?: unknown } | null
    const clientId = typeof body?.clientId === 'string' ? body.clientId.trim() : ''
    const clientSecret = typeof body?.clientSecret === 'string' ? body.clientSecret.trim() : ''
    if (!clientId || !clientSecret) return c.json({ message: 'the client needs an ID and a secret' }, 400)
    try {
      await saveOAuthClient(host.secrets, { clientId, clientSecret })
      return c.json({ ok: true })
    } catch (err) {
      return c.json(message(err), 500)
    }
  })

  // A sign-in: the URL the browser opens, and an id to ask after.
  app.post('/google/connect', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null
    const email = typeof body?.email === 'string' && body.email.trim() ? body.email.trim() : undefined
    try {
      const started = await host.google.connect(email ? { email } : {})
      if (!started) return c.json({ message: 'Save the Google Cloud client first.' }, 409)
      return c.json(started)
    } catch (err) {
      return c.json(message(err), 500)
    }
  })
  app.get('/google/connect/:id', (c) => {
    const state = host.google.connection(c.req.param('id'))
    return state ? c.json(state) : c.json({ message: 'no such sign-in' }, 404)
  })

  // Sky's automated setup: a window to sign in to, the console done for the person, then the grant.
  app.post('/google/setup', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { tidy?: unknown } | null
    const started = host.google.setup.start(body?.tidy === true ? { tidy: true } : {})
    if (!started) return c.json({ message: 'A Google setup is already running — finish it in its window.' }, 409)
    return c.json(started)
  })
  app.get('/google/setup/:id', (c) => {
    const state = host.google.setup.state(c.req.param('id'))
    return state ? c.json(state) : c.json({ message: 'no such setup' }, 404)
  })
  app.post('/google/setup/:id/continue', (c) => {
    return host.google.setup.continue(c.req.param('id'))
      ? c.json({ ok: true })
      : c.json({ message: 'no such setup' }, 404)
  })
  app.post('/google/setup/:id/cancel', (c) => {
    return host.google.setup.cancel(c.req.param('id'))
      ? c.json({ ok: true })
      : c.json({ message: 'no such setup' }, 404)
  })

  return app
}
