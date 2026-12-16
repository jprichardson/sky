import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import {
  initialSetupState,
  loadOAuthClient,
  saveAccountTokens,
  saveProjectClient,
  serializeStoredTokens,
} from '#lib/google/mod.ts'
import { GmailTrashPermissions, SendPermissions } from '#lib/messaging/permissions.ts'
import { KeychainAccessError } from '#lib/secrets/keychainProtocol.ts'
import { createLogin, createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import type { SecretEntry } from '#lib/secrets/types.ts'
import { assert, test } from '#test'
import { type ConnectionsData, type ConnectionsHost, createConnectionsRoutes, type SlackStatus } from './connections.ts'

const GMAIL = 'https://www.googleapis.com/auth/gmail.modify'
const CALENDAR = 'https://www.googleapis.com/auth/calendar.readonly'
const DRIVE = 'https://www.googleapis.com/auth/drive'
const JSON_HEADERS = { 'Content-Type': 'application/json' }

/** Stored values — none may ever appear whole in an answer. */
const VALUES = {
  client: 'shh-client-secret',
  tokens: 'rt-refresh-secret',
  cerebras: 'csk-cerebras-4f2a',
  mail: 'pw-mail-secret',
  notion: 'ntn-notion-9c1e',
  notionWorkspace: 'ntn-access-secret',
  pin: '1234',
  beeper: 'bpr-token-secret-4f2a',
  typesafe: 'tsk-typesafe-key-9d2e',
}

function seeded(): Record<string, SecretEntry> {
  return {
    'google/client': createLogin({ user: 'id-123.apps', pass: VALUES.client }),
    'google/jane@example.com': createSecret(
      serializeStoredTokens({ refreshToken: VALUES.tokens, scopes: [GMAIL, CALENDAR, DRIVE] }),
    ),
    'cerebras/main': createSecret(VALUES.cerebras),
    'email/personal': createLogin({ user: 'jane@example.com', pass: VALUES.mail }),
    'notion/main': createSecret(VALUES.notion),
    'notion/workspace': createSecret(JSON.stringify({ accessToken: VALUES.notionWorkspace })),
    'beeper/desktop': createSecret(JSON.stringify({ token: VALUES.beeper, source: 'pasted' })),
    'pin/main': createSecret(VALUES.pin),
    'typesafe/main': createSecret(VALUES.typesafe),
  }
}

const CONNECTED: SlackStatus = {
  installed: true,
  ok: true,
  workspace: 'https://atlas.slack.com',
  team: 'Atlas',
  user: 'jane',
}

const SIGN_IN = { id: 'c1', url: 'https://accounts.google.com/o/oauth2/v2/auth?state=s' }

function hostWith(seed: Record<string, SecretEntry> = seeded()) {
  const secrets = new TestSecretsProvider(seed)
  let signIn: { id: string; url: string } | null = SIGN_IN
  const host: ConnectionsHost = {
    secrets,
    providers: () => [
      { id: 'anthropic', label: 'Anthropic' },
      { id: 'openai', label: 'OpenAI' },
      { id: 'cerebras', label: 'Cerebras' },
    ],
    google: {
      connect: () => Promise.resolve(signIn),
      connection: (id) => (id === SIGN_IN.id ? { status: 'waiting' } : null),
      setup: { start: () => null, state: () => null, continue: () => false, cancel: () => false },
    },
    slack: {
      status: () => Promise.resolve(CONNECTED),
      reconnect: () => Promise.resolve(CONNECTED),
    },
    beeper: {
      status: () => Promise.resolve({ running: false, connected: false, accounts: [], held: [] }),
      connect: () => Promise.resolve(null),
      connection: () => null,
      token: () => Promise.resolve({ ok: false, message: 'Beeper did not accept the token.' }),
      disconnect: () => secrets.delete('beeper', 'desktop'),
      rule: () => Promise.resolve(false),
      preview: () => Promise.resolve(null),
      check: () => Promise.resolve({ ran: false, reason: 'closed' }),
      keep: () => Promise.resolve(false),
      open: () => Promise.resolve(null),
    },
    typesafe: {
      status: () => Promise.resolve({ connected: true, tail: '9d2e', models: [] }),
      key: () => Promise.resolve({ ok: false, message: 'TypeSafe refused the key.' }),
      disconnect: () => secrets.delete('typesafe', 'main'),
    },
  }
  const app = createConnectionsRoutes(host)
  return {
    app,
    host,
    secrets,
    withoutClient: () => {
      signIn = null
    },
  }
}

type App = ReturnType<typeof hostWith>['app']

const post = (app: App, url: string, body: unknown) =>
  Promise.resolve(app.request(url, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }))

const del = (app: App, url: string) => Promise.resolve(app.request(url, { method: 'DELETE' }))

test('connections preserves account presence on denied Keychain access, coalesces recovery, and releases failed attempts', async () => {
  const { host } = hostWith()
  let recoveries = 0
  let release!: () => void
  let started!: () => void
  const began = new Promise<void>((resolve) => {
    started = resolve
  })
  host.secrets.get = async () => {
    throw new KeychainAccessError('access')
  }
  host.secrets.restoreAccess = async () => {
    recoveries++
    started()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  }
  const app = createConnectionsRoutes(host)
  const listing = (await (await app.request('/')).json()) as ConnectionsData
  const first = app.request('/restore', { method: 'POST' })
  const second = app.request('/restore', { method: 'POST' })
  await began
  release()
  const replies = await Promise.all([first, second])

  // Failed recovery returns 503 and releases lock for a fresh retry
  host.secrets.restoreAccess = async () => {
    throw new KeychainAccessError('access', -25293)
  }
  const refused = await app.request('/restore', { method: 'POST' })
  host.secrets.restoreAccess = async () => {}
  const retried = await app.request('/restore', { method: 'POST' })

  assert({
    given: 'denied Keychain reads, concurrent restore requests, then a failed restore followed by a retry',
    should: 'retain account listing with accessError, coalesce concurrent restores, and clear lock after failure',
    actual: [
      listing.google.accounts.length,
      Boolean(listing.accessError),
      recoveries,
      await Promise.all(replies.map((r) => r.json())),
      refused.status,
      retried.status,
      await retried.json(),
    ],
    expected: [1, true, 1, [{ ok: true }, { ok: true }], 503, 200, { ok: true }],
  })
})

test('connections redacts every stored secret, hides managed grants from keychain list, and accountsOnly avoids reading other secrets', async () => {
  const { app, secrets } = hostWith()
  const reads: string[] = []
  const origGet = secrets.get.bind(secrets)
  secrets.get = async (category, name) => {
    reads.push(category)
    return origGet(category, name)
  }

  const accountsOnly = (await (await app.request('/?accountsOnly=true')).json()) as ConnectionsData
  const accountsOnlyReads = [...reads]

  const response = await app.request('/')
  const text = await response.text()
  const data = JSON.parse(text) as ConnectionsData

  assert({
    given: 'a keychain seeded with Google, provider keys, login, Beeper, TypeSafe, and Notion grants',
    should:
      'avoid reading non-google secrets for accountsOnly, expose only presence/tails, exclude managed grants, and never leak any raw secret',
    actual: [
      accountsOnly.google.accounts.length,
      accountsOnly.secrets,
      accountsOnlyReads.every((category) => category === 'google'),
      response.status,
      data.google.client,
      data.google.accounts,
      data.secrets,
      Object.values(VALUES).filter((value) => text.includes(value)),
    ],
    expected: [
      1,
      [],
      true,
      200,
      true,
      [{ email: 'jane@example.com', grants: ['Mail', 'Calendar', 'Drive'], missing: ['Docs'] }],
      [
        { category: 'cerebras', name: 'main', type: 'secret', label: 'Cerebras API key', sub: '', tail: '4f2a' },
        {
          category: 'email',
          name: 'personal',
          type: 'login',
          label: 'email · personal',
          sub: 'Login · jane@example.com',
        },
        { category: 'notion', name: 'main', type: 'secret', label: 'notion', sub: 'Secret', tail: '9c1e' },
        { category: 'pin', name: 'main', type: 'secret', label: 'pin', sub: 'Secret' },
      ],
      [],
    ],
  })
})

test('connections secret CRUD preserves rotation history, validates fields without echoing secrets, and deletes cleanly', async () => {
  const { app, secrets } = hostWith()
  const before = await secrets.get('cerebras', 'main')

  const key = await post(app, '/secret', { category: 'openai', type: 'secret', value: ' sk-new ' })
  const rotated = await post(app, '/secret', {
    category: 'cerebras',
    name: 'main',
    type: 'secret',
    value: 'csk-rotated',
  })
  const retyped = await post(app, '/secret', {
    category: 'email',
    name: 'personal',
    type: 'secret',
    value: 'now-a-token',
  })
  const stored = await secrets.get('openai', 'main')
  const after = await secrets.get('cerebras', 'main')
  const personal = await secrets.get('email', 'personal')

  const bads = await Promise.all([
    post(app, '/secret', { category: 'my cat', name: 'x', type: 'secret', value: 'v' }),
    post(app, '/secret', { category: 'a', name: 'a b', type: 'secret', value: 'v' }),
    post(app, '/secret', { category: 'a', name: 'b', type: 'note', value: 'v' }),
    post(app, '/secret', { category: 'a', name: 'b', type: 'secret', value: '  ' }),
    post(app, '/secret', { category: 'a', name: 'b', type: 'login', user: 'u' }),
  ])
  const badFields = await Promise.all(
    bads.map(async (r) => {
      const body = (await r.json()) as { field: string; message: string }
      return [r.status, body.field, Boolean(body.message)]
    }),
  )

  const gone = await del(app, '/secret/notion/main')
  const account = await del(app, '/secret/google/jane%40example.com')
  const unknown = await del(app, '/secret/nope/x')

  assert({
    given: 'secret create/rotate/retype, malformed secret payloads, and deletes',
    should: 'trim values, keep created date on rotation, report offending fields with 400, and delete existing entries',
    actual: [
      [key.status, rotated.status, retyped.status],
      stored?.type === 'secret' && stored.val,
      after?.type === 'secret' && [after.val, after.created === before?.created],
      personal?.type,
      badFields,
      [gone.status, account.status, unknown.status, await secrets.get('notion', 'main')],
    ],
    expected: [
      [200, 200, 200],
      'sk-new',
      ['csk-rotated', true],
      'secret',
      [
        [400, 'category', true],
        [400, 'name', true],
        [400, 'type', true],
        [400, 'value', true],
        [400, 'pass', true],
      ],
      [200, 200, 404, null],
    ],
  })
})

test('connections Google OAuth client requires both fields and refuses sign-in without a client', async () => {
  const { app, secrets, withoutClient } = hostWith({})
  const half = await post(app, '/google/client', { clientId: 'id' })
  const saved = await post(app, '/google/client', { clientId: ' id-1 ', clientSecret: 'sec' })
  const started = await post(app, '/google/connect', {})
  const unknown = await app.request('/google/connect/zzz')
  withoutClient()
  const noClient = await post(app, '/google/connect', {})

  assert({
    given: 'incomplete and valid Google OAuth clients, connect start, unknown id, and missing client',
    should: 'reject incomplete client (400), store trimmed credentials, 404 unknown session, and 409 without client',
    actual: [
      half.status,
      saved.status,
      await loadOAuthClient(secrets),
      started.status,
      unknown.status,
      noClient.status,
    ],
    expected: [400, 200, { clientId: 'id-1', clientSecret: 'sec' }, 200, 404, 409],
  })
})

test('Slack recovery coalesces concurrent attempts, pause never triggers recovery, and workspace targeting propagates', async () => {
  const { host } = hostWith()
  let restores = 0
  let pauses = 0
  let finish!: () => void
  let began!: () => void
  const started = new Promise<void>((resolve) => {
    began = resolve
  })
  const selected: Array<string | undefined> = []
  const paused: SlackStatus = { installed: true, ok: false, reason: 'paused', error: 'Slack syncing is paused.' }
  host.slack.reconnect = async (workspace) => {
    selected.push(workspace)
    restores++
    began()
    await new Promise<void>((resolve) => {
      finish = resolve
    })
    return CONNECTED
  }
  host.slack.pause = async (workspace) => {
    selected.push(workspace)
    pauses++
  }
  host.slack.status = async (workspace) => {
    selected.push(workspace)
    return paused
  }
  const app = createConnectionsRoutes(host)
  const workspace = 'https://widget.slack.com'
  const first = post(app, '/slack/reconnect', { workspace })
  const second = post(app, '/slack/reconnect', { workspace })
  await started
  finish()
  const replies = await Promise.all([first, second])
  const pauseResp = await post(app, '/slack/pause', { workspace })
  await app.request(`/slack?workspace=${encodeURIComponent(workspace)}`)

  assert({
    given: 'concurrent reconnects, a pause, and a status read for a specific workspace',
    should: 'coalesce reconnect into one attempt, pause without reconnecting, and forward workspace to every call',
    actual: [restores, pauses, await Promise.all(replies.map((r) => r.json())), await pauseResp.json(), selected],
    expected: [1, 1, [CONNECTED, CONNECTED], paused, [workspace, workspace, workspace, workspace]],
  })
})

test('Slack capture automation routes validate narrow payloads and surface write failures honestly', async () => {
  const { host } = hostWith()
  const app = createConnectionsRoutes(host)
  const missing = await app.request('/slack/capture-automation')
  const changes: unknown[] = []
  let settings = { name: null as string | null, enabled: false, minutes: 5, schedule: 'every 5m' }
  host.slack.captureAutomation = {
    read: async () => settings,
    update: async (change) => {
      changes.push(change)
      settings = {
        name: 'slack-capture',
        enabled: change.enabled ?? settings.enabled,
        minutes: change.minutes ?? settings.minutes,
        schedule: `every ${change.minutes ?? settings.minutes}m`,
      }
      return settings
    },
  }
  const invalid: number[] = []
  for (const body of [
    {},
    [],
    null,
    { enabled: 'yes' },
    { minutes: 0 },
    { minutes: 1.5 },
    { minutes: 1441 },
    { enabled: true, run: 'day:start' },
  ]) {
    invalid.push((await post(app, '/slack/capture-automation', body)).status)
  }
  const enabled = await (await post(app, '/slack/capture-automation', { enabled: true })).json()
  const changed = await (await post(app, '/slack/capture-automation', { minutes: 15 })).json()
  host.slack.captureAutomation.update = async () => {
    throw new Error('The Slack capture automation could not be saved. Your current schedule is unchanged.')
  }
  const failure = await post(app, '/slack/capture-automation', { enabled: false })

  assert({
    given: 'missing host, invalid payloads, valid mutations, and a save failure',
    should:
      'return 503 when unavailable, reject invalid/extra keys with 400, save valid changes, and report 409 on failure',
    actual: [missing.status, invalid, enabled, changed, changes, failure.status, await failure.json()],
    expected: [
      503,
      [400, 400, 400, 400, 400, 400, 400, 400],
      { name: 'slack-capture', enabled: true, minutes: 5, schedule: 'every 5m' },
      { name: 'slack-capture', enabled: true, minutes: 15, schedule: 'every 15m' },
      [{ enabled: true }, { minutes: 15 }],
      409,
      { message: 'The Slack capture automation could not be saved. Your current schedule is unchanged.' },
    ],
  })
})

test('Beeper routes enforce rule payloads, preview/open offline checks, held chat keep, and token validation', async () => {
  const { host } = hostWith()
  const rules: string[] = []
  let checks = 0
  let running = true
  host.beeper = {
    ...host.beeper,
    connect: async () => (running ? { id: 'bp1', url: 'http://localhost/beeper-auth' } : null),
    connection: (id) => (id === 'bp1' ? { status: 'waiting' } : null),
    token: async (value) => (value === 'valid-token' ? { ok: true } : { ok: false, message: 'Token rejected.' }),
    rule: async (id, change) => {
      if (id !== 'im1') return false
      rules.push(`${id} ${JSON.stringify(change)}`)
      return true
    },
    preview: async () =>
      running
        ? { rows: [{ chat: 'Maya', network: 'Signal', group: false, pile: 'primary', save: true }], complete: true }
        : null,
    check: async () => {
      checks += 1
      return { ran: true, chats: 2, messages: 3, files: 2, complete: true }
    },
    keep: async (chat) => chat === '!held2',
    open: async (chat) => (!running ? null : chat === '!held1'),
  }
  const app = createConnectionsRoutes(host)

  const emptyRule = await post(app, '/beeper/accounts/im1', {})
  const unknownRule = await post(app, '/beeper/accounts/nope', { save: true })
  const savedRule = await post(app, '/beeper/accounts/im1', { save: true, holdPitches: false })
  const previewOk = await app.request('/beeper/preview')
  const keptUnknown = await post(app, '/beeper/held/!missing/keep', {})
  const keptOk = await post(app, '/beeper/held/!held2/keep', {})
  const openOk = await post(app, '/beeper/held/!held1/open', {})
  const openFail = await post(app, '/beeper/held/!held2/open', {})
  const badTokens = [
    (await post(app, '/beeper/token', { token: '  ' })).status,
    (await post(app, '/beeper/token', { token: 'bad' })).status,
    (await post(app, '/beeper/token', { token: ' valid-token ' })).status,
  ]
  const connectOk = await post(app, '/beeper/connect', {})
  const connectState = await app.request('/beeper/connect/bp1')
  const connectMissing = await app.request('/beeper/connect/other')
  running = false
  const closedStatuses = [
    (await post(app, '/beeper/connect', {})).status,
    (await app.request('/beeper/preview')).status,
    (await post(app, '/beeper/held/!held1/open', {})).status,
  ]

  assert({
    given: 'Beeper account rule mutations, held actions, token checks, and running vs closed desktop app',
    should: 'validate payloads, run check after keeping a held chat, and return 409 when Beeper Desktop is closed',
    actual: {
      rules: [emptyRule.status, unknownRule.status, savedRule.status, rules],
      previewAndKeep: [previewOk.status, keptUnknown.status, keptOk.status, (await keptOk.json()).files, checks],
      open: [openOk.status, openFail.status],
      tokensAndConnect: [badTokens, connectOk.status, connectState.status, connectMissing.status],
      closedStatuses,
    },
    expected: {
      rules: [400, 404, 200, ['im1 {"save":true,"holdPitches":false}']],
      previewAndKeep: [200, 404, 200, 2, 1],
      open: [200, 503],
      tokensAndConnect: [[400, 400, 200], 200, 200, 404],
      closedStatuses: [409, 409, 409],
    },
  })
})

test('Slack channel cache routes guard unavailable/unconfigured state, validate mute toggles, and expose pulls and marks', async () => {
  const { host } = hostWith()
  const app = createConnectionsRoutes(host)
  const unavailable = [
    (await app.request('/slack/channels')).status,
    (await post(app, '/slack/channels/C1', { on: false })).status,
    (await post(app, '/slack/pull', {})).status,
    (await app.request('/slack/marks')).status,
  ]

  let configured = false
  const mutes: string[] = []
  host.slack.channels = async () =>
    configured
      ? {
          forYou: { dms: true, mentions: true, own: true },
          joined: 1,
          muted: 0,
          kept: 10,
          days: 7,
          channels: [{ id: 'C0ATLAS0002', name: 'design', on: true, kept: 10 }],
          runs: [],
        }
      : null
  host.slack.mute = async (id, muted) => {
    if (id !== 'C0ATLAS0002') return false
    mutes.push(`${id}:${muted ? 'muted' : 'on'}`)
    return true
  }
  host.slack.pull = async () => ({ ran: true, added: 3, channels: 2, threads: 1, read: 5, muted: 1, errors: 0 })
  host.slack.marks = async () => ({ todos: 3, overdue: 1, saved: 12 })

  const unconfigured = await app.request('/slack/channels')
  configured = true
  const channels = await app.request('/slack/channels')
  const badMute = await post(app, '/slack/channels/C0ATLAS0002', { on: 'no' })
  const unknownMute = await post(app, '/slack/channels/C999', { on: false })
  const muteOk = await post(app, '/slack/channels/C0ATLAS0002', { on: false })
  const unmuteOk = await post(app, '/slack/channels/C0ATLAS0002', { on: true })
  const pull = await post(app, '/slack/pull', {})
  const marks = await app.request('/slack/marks')

  assert({
    given: 'unavailable, unconfigured, and active Slack channel cache routes',
    should: 'return 503/409 appropriately, validate boolean mute payloads, and forward pull and marks reads',
    actual: [
      unavailable,
      unconfigured.status,
      channels.status,
      badMute.status,
      unknownMute.status,
      [muteOk.status, unmuteOk.status, mutes],
      (await pull.json()).added,
      await marks.json(),
    ],
    expected: [
      [503, 503, 503, 503],
      409,
      200,
      400,
      404,
      [200, 200, ['C0ATLAS0002:muted', 'C0ATLAS0002:on']],
      3,
      { todos: 3, overdue: 1, saved: 12 },
    ],
  })
})

test('Google setup routes track running setup lifecycle and report missing grants and Sky-managed project metadata', async () => {
  const { host, secrets } = hostWith({})
  let active = false
  let continued = 0
  let cancelled = 0
  let sawTidy = false
  const pendingState = {
    ...initialSetupState(),
    projectId: 'sky-471915',
    needsYou: { step: 'publish' as const, message: 'Publish app in Google Auth Platform.' },
  }
  host.google.setup = {
    start: (options) => {
      if (active) return null
      active = true
      sawTidy = Boolean(options?.tidy)
      return { id: 'run-1' }
    },
    state: (id) => (id === 'run-1' && active ? pendingState : null),
    continue: (id) => {
      if (id !== 'run-1') return false
      continued += 1
      return true
    },
    cancel: (id) => {
      if (id !== 'run-1') return false
      cancelled += 1
      active = false
      return true
    },
  }
  const app = createConnectionsRoutes(host)

  const started = await post(app, '/google/setup', { tidy: true })
  const duplicate = await post(app, '/google/setup', {})
  const stateOk = await app.request('/google/setup/run-1')
  const stateMissing = await app.request('/google/setup/unknown')
  const contOk = await post(app, '/google/setup/run-1/continue', {})
  const contMissing = await post(app, '/google/setup/unknown/continue', {})
  const cancelOk = await post(app, '/google/setup/run-1/cancel', {})
  const cancelMissing = await post(app, '/google/setup/unknown/cancel', {})

  await saveProjectClient(secrets, 'sky-471915', { clientId: 'id', clientSecret: 'sec' })
  await saveAccountTokens(secrets, 'jane@example.com', {
    refreshToken: 'rt',
    scopes: [
      'https://www.googleapis.com/auth/calendar.readonly',
      'https://www.googleapis.com/auth/drive',
      'https://www.googleapis.com/auth/documents',
    ],
    client: 'client:sky-471915',
    setup: { projectId: 'sky-471915', at: '2026-09-22T09:03:00.000Z' },
  })
  const listing = (await (await app.request('/?accountsOnly=true')).json()) as ConnectionsData

  assert({
    given: 'automated Google Cloud setup start/poll/continue/cancel and an account missing Gmail scope',
    should:
      'prevent concurrent runs with 409, handle unknown ids with 404, and expose missing grants and setup metadata',
    actual: {
      lifecycle: [
        started.status,
        sawTidy,
        duplicate.status,
        stateOk.status,
        (await stateOk.json()).needsYou.step,
        stateMissing.status,
        contOk.status,
        contMissing.status,
        cancelOk.status,
        cancelMissing.status,
        continued,
        cancelled,
      ],
      account: listing.google.accounts[0],
    },
    expected: {
      lifecycle: [200, true, 409, 200, 'publish', 404, 200, 404, 200, 404, 1, 1],
      account: {
        email: 'jane@example.com',
        grants: ['Calendar', 'Drive', 'Docs'],
        missing: ['Mail'],
        setup: { projectId: 'sky-471915', at: '2026-09-22T09:03:00.000Z' },
      },
    },
  })
})

test('Gmail Trash starts off and persists independently for each connected mailbox', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-trash-settings-'))
  try {
    const { host, secrets } = hostWith()
    const email = 'jane@example.com'
    await saveAccountTokens(secrets, 'bob@example.com', { refreshToken: 'rt', scopes: [GMAIL] })
    await saveAccountTokens(secrets, 'calendar@example.com', { refreshToken: 'rt', scopes: [CALENDAR] })
    const permissions = new SendPermissions(root)
    const gmailTrash = new GmailTrashPermissions(root)
    const app = createConnectionsRoutes({ ...host, permissions, gmailTrash })
    const state = async () => {
      const data = (await (await app.request('/?accountsOnly=true')).json()) as ConnectionsData
      return data.google.accounts.map((row) => [row.email, row.trash, row.sending])
    }
    const route = '/google/trash'
    const enable = (email: string) => post(app, route, { email, enabled: true })
    const crossSite = await app.request(route, {
      method: 'POST',
      headers: { ...JSON_HEADERS, Origin: 'https://example.com' },
      body: JSON.stringify({ email, enabled: true }),
    })
    const otherAccounts = [
      ['bob@example.com', false, false],
      ['calendar@example.com', undefined, undefined],
    ]
    assert({
      given: 'a cross-site request, an invalid value, a missing account and a Calendar-only account',
      should: 'refuse them all and offer the switch only on Mail connections',
      actual: [
        crossSite.status,
        (await post(app, route, { email, enabled: 'true' })).status,
        (await enable('missing@example.com')).status,
        (await enable('calendar@example.com')).status,
        await state(),
      ],
      expected: [403, 400, 409, 409, [...otherAccounts, [email, false, false]]],
    })
    const restored = new GmailTrashPermissions(root)
    assert({
      given: 'enabling Trash for one Gmail address, disabling it, enabling it again and disconnecting',
      should: 'leave sending and other mailboxes alone, then revoke the setting on removal',
      actual: [
        (await enable(email)).status,
        await state(),
        await restored.enabled(email.toUpperCase()),
        (await post(app, route, { email, enabled: false })).status,
        await restored.enabled(email),
        (await enable(email)).status,
        (await del(app, '/secret/google/jane%40example.com')).status,
        await restored.enabled(email),
      ],
      expected: [200, [...otherAccounts, [email, true, false]], true, 200, false, 200, 200, false],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('sending starts off and follows the exact connected account', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-send-settings-'))
  try {
    const { host } = hostWith()
    const gmail = { provider: 'gmail', email: 'jane@example.com' } as const
    const slack = { provider: 'slack', workspace: 'https://atlas.slack.com', userId: 'U0SELF0001' } as const
    const permissions = new SendPermissions(root)
    host.slack.status = async () => ({ ...CONNECTED, userId: slack.userId })
    const app = createConnectionsRoutes({ ...host, permissions })
    const status = async () => {
      const accounts = (await (await app.request('/?accountsOnly=true')).json()) as ConnectionsData
      const workspace = (await (await app.request('/slack')).json()) as { sending: boolean }
      return [accounts.google.accounts[0]?.sending, workspace.sending]
    }
    const enable = (sender: unknown) => post(app, '/sending', { sender, enabled: true })
    const crossSite = await app.request('/sending', {
      method: 'POST',
      headers: { ...JSON_HEADERS, Origin: 'https://example.com' },
      body: JSON.stringify({ sender: gmail, enabled: true }),
    })
    assert({
      given: 'connected accounts, a cross-site request and two unknown identities',
      should: 'keep both providers blocked and require an explicit change for an active sender',
      actual: [
        crossSite.status,
        (await enable({ ...gmail, email: 'other@example.com' })).status,
        (await enable({ ...slack, userId: 'U0OTHER001' })).status,
        await status(),
      ],
      expected: [403, 409, 409, [false, false]],
    })
    const restored = new SendPermissions(root)
    assert({
      given: 'the owner allows Gmail, then Slack, turns Slack off and removes the mailbox',
      should: 'persist each choice independently and leave other accounts blocked',
      actual: [
        (await enable(gmail)).status,
        await status(),
        (await enable(slack)).status,
        await status(),
        await restored.enabled({ ...slack, userId: 'U0OTHER001' }),
        await restored.enabled({ ...slack, workspace: 'https://other.slack.com' }),
        (await post(app, '/sending', { sender: slack, enabled: false })).status,
        await status(),
        (await del(app, '/secret/google/jane%40example.com')).status,
        await restored.enabled(gmail),
      ],
      expected: [200, [true, false], 200, [true, true], false, false, 200, [true, false], 200, false],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Beeper sending is an independent opt-in for each connected identity', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-beeper-settings-'))
  try {
    const { host } = hostWith()
    const permissions = new SendPermissions(root)
    const sender = { provider: 'beeper', accountID: 'signal-a', userId: 'owner' } as const
    let who = 'owner'
    let running = true
    const base = { network: 'Signal', status: 'connected', groups: true, holdUnknown: false, chosen: true, chats: 3 }
    host.beeper.status = async () => ({
      running,
      connected: true,
      held: [],
      accounts: [
        { ...base, id: 'signal-a', userId: who, save: false },
        { ...base, id: 'signal-b', userId: 'other', save: true },
      ],
    })
    host.beeper.open = async (chat) => chat === '!atlas'
    const app = createConnectionsRoutes({ ...host, permissions })
    const statuses = async () =>
      (
        (await (await app.request('/beeper')).json()) as { accounts: { sending: boolean; save: boolean }[] }
      ).accounts.map((a) => [a.sending, a.save])
    const enable = (value: unknown) => post(app, '/sending', { sender: value, enabled: true })
    const before = await statuses()
    const foreign = await app.request('/sending', {
      method: 'POST',
      headers: { ...JSON_HEADERS, Origin: 'https://other.example.com' },
      body: JSON.stringify({ sender, enabled: true }),
    })
    assert({
      given: 'a new account, an existing capture, unknown accounts and cross-origin requests',
      should: 'keep both send switches off until this user explicitly enables one',
      actual: [
        before,
        foreign.status,
        (await enable({ ...sender, accountID: 'other' })).status,
        (await enable({ ...sender, userId: 'other' })).status,
        await permissions.enabled(sender),
        (await enable(sender)).status,
        await statuses(),
        await new SendPermissions(root).enabled(sender),
      ],
      expected: [
        [
          [false, false],
          [false, true],
        ],
        403,
        409,
        409,
        false,
        200,
        [
          [true, false],
          [false, true],
        ],
        true,
      ],
    })
    who = 'replacement'
    const switched = await statuses()
    running = false
    assert({
      given: 'an account switch or unavailable desktop',
      should: 'prevent reuse of permission, still allow revocation and preserve the open-chat action',
      actual: [
        switched,
        (await enable({ ...sender, userId: who })).status,
        (await post(app, '/sending', { sender, enabled: false })).status,
        await permissions.enabled(sender),
        (await post(app, '/beeper/chats/!atlas/open', {})).status,
      ],
      expected: [
        [
          [false, false],
          [false, true],
        ],
        409,
        200,
        false,
        200,
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
