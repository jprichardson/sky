import type { PodcastSampleRequest } from '#lib/podcast/speak.ts'
import { writeWav } from '#lib/podcast/wav.ts'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { newChatEffort, PROFILES, roleProfile, taskProfile } from '#shared/ai/models.ts'
import type { SkyConfig } from '#shared/config/types.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import {
  BOOLEAN_KEYS,
  choiceLabel,
  type ConfigSnapshot,
  type ProfileInput,
  ROLE_LABEL,
  type SettableKey,
  type SettingsData,
  type SettingsRoutesOptions,
} from './mod.ts'

const HOME = '/home/jane'

const CONFIG: SkyConfig = {
  version: 1,
  dir: `${HOME}/Sky`,
  userDataDir: `${HOME}/Sky-Data`,
  codeDir: `${HOME}/code/sky`,
  inputDir: `${HOME}/Desktop`,
  outputDir: `${HOME}/Desktop`,
  editor: 'code',
  categories: ['Professional', 'Personal'],
  commands: { dirs: [], day: { start: ['day:sr:update'] } },
  bins: {},
  slack: {},
  web: {},
  voice: {},
  experimental: {},
  ai: {
    models: {
      strong: 'anthropic/claude-sonnet-5',
      fast: 'openai/gpt-4o-mini',
      transcription: 'openai/gpt-4o-transcribe',
    },
    profiles: {},
  },
  server: { port: 9999 },
  nbfs: { layout: 'YYYY/W##/MM-DD' },
}

const GROUPS = { male: ['ash', 'cedar'], female: ['marin', 'sage'] } as const

function hostWith(config: SkyConfig = CONFIG) {
  const writes: Array<[SettableKey, string]> = []
  const reveals: string[] = []
  const profileWrites: Array<[string, ProfileInput]> = []
  const profileDeletes: string[] = []
  const categoryWrites: Array<[string, string]> = []
  const snapshot: ConfigSnapshot = {
    path: `${HOME}/.sky/config.jsonc`,
    home: HOME,
    config,
    file: { text: '{ "dir": "~/Sky" }', parsed: { dir: '~/Sky' } },
    env: {},
  }
  const host: SettingsRoutesOptions = {
    load: () => snapshot,
    voices: () => ({ current: config.voice.voice ?? 'marin', groups: GROUPS }),
    models: () => [
      { role: 'reasoning', label: 'Reasoning', value: 'Claude Opus 5.5 · Anthropic', profile: 'default-opus-5.5' },
    ],
    builtinProfiles: () => [
      { name: 'default-opus-5.5', provider: 'anthropic', model: 'claude-opus-5-5', options: { effort: 'xhigh' } },
    ],
    providers: () => ['anthropic', 'openai', 'ollama', 'lm-studio'],
    writeProfile: async (name, profile) => {
      profileWrites.push([name, profile])
    },
    deleteProfile: async (name) => {
      profileDeletes.push(name)
    },
    writeTaskAssignment: async (id, choice) => {
      config.ai.taskAssignments ??= {}
      if (choice) config.ai.taskAssignments[id] = choice
      else delete config.ai.taskAssignments[id]
    },
    writeToolAssignment: async (id, choice) => {
      config.ai.toolAssignments ??= {}
      if (choice) config.ai.toolAssignments[id] = choice
      else delete config.ai.toolAssignments[id]
    },
    editors: async () => ['code', 'zed'],
    memoryNotes: async () => 7,
    about: async () => ({ version: 'abc1234', date: '2026-08-30' }),
    write: async (key, value) => {
      writes.push([key, value])
    },
    writeAccountCategory: async (email, category) => {
      categoryWrites.push([email, category])
    },
    reveal: async (target) => {
      reveals.push(target)
    },
  }
  return { host, writes, reveals, profileWrites, profileDeletes, categoryWrites }
}

async function appWith(settings?: SettingsRoutesOptions) {
  const tmp = await makeTempDir({ prefix: 'sky-settings-route-' })
  return createTestHttpApp([tmp], { settings })
}

type App = Awaited<ReturnType<typeof appWith>>

const post = (app: App, url: string, body: unknown) =>
  Promise.resolve(
    app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  )

test('a new chat default and Undo leave shared presets alone and refuse stale changes', async () => {
  const config = structuredClone(CONFIG)
  const { host } = hostWith(config)
  const starter = roleProfile('chat', config.ai)
  const shared = 'default-opus-5.5'
  host.models = () => [
    { role: 'chat', label: 'Chat', profile: starter, value: 'Starter' },
    { role: 'reasoning', label: 'Reasoning', profile: shared, value: 'Shared' },
  ]
  host.builtinProfiles = () =>
    [starter, shared].map((name) => {
      const { provider, model, options } = PROFILES[name as keyof typeof PROFILES]
      return { name, provider, model, options: { ...options } }
    })
  const writes: string[] = []
  host.write = async (key, value, preset, chat) => {
    writes.push(key)
    if (preset) config.ai.profiles![value] = preset
    config.ai.roles = { chat: chat?.inherit ? undefined : value }
    config.ai.chatEffort = chat?.effort
  }
  const app = await appWith(host)
  const save = (value: string, effort: unknown, expected?: unknown, inherit?: boolean) =>
    post(app, '/settings/_api/set', { key: 'ai.roles.chat', value, effort, expected, inherit })
  const saved = await save(shared, 'medium', { profile: starter, effort: null })
  const { previous } = await saved.json()
  const data = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const stale = await save(starter, null, { profile: shared, effort: 'high' })
  const invalid = await save(shared, 'unknown')
  assert({
    given: 'a model shared with Reasoning, a custom chat effort and two invalid writes',
    should: 'publish a single chat preference, leave the shared preset intact and check the expected effort',
    actual: [
      saved.status,
      previous,
      stale.status,
      invalid.status,
      writes.slice(),
      config.ai.profiles,
      data.models.map((row) => [row.profile, row.chatEffort]),
      newChatEffort(shared, config.ai),
      newChatEffort(starter, config.ai),
    ],
    expected: [
      200,
      { profile: starter, effort: null, inherit: true },
      409,
      400,
      ['ai.roles.chat'],
      {},
      [
        [shared, 'medium'],
        [shared, undefined],
      ],
      'medium',
      undefined,
    ],
  })
  const undo = await save(previous.profile, previous.effort, { profile: shared, effort: 'medium' }, previous.inherit)
  assert({
    given: 'Undo on a previously unconfigured installation',
    should: 'resume following the shipped preset without an effort override',
    actual: [undo.status, config.ai.roles?.chat, config.ai.chatEffort, roleProfile('chat', config.ai)],
    expected: [200, undefined, undefined, starter],
  })
})

test('summary assignments follow roles, pin a preset, block pinned deletion with 409, and reset cleanly', async () => {
  const config = structuredClone(CONFIG)
  config.ai.profiles = { 'quick-notes': { provider: 'ollama', model: 'sample-notes' } }
  config.ai.roles = { reasoning: 'default-opus-5.5', balanced: 'quick-notes', frontier: 'weekly-model' }
  const { host } = hostWith(config)
  const app = await appWith(host)
  const assign = (task: string, choice: unknown) =>
    app.request(`/settings/_api/tasks/${task}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(choice),
    })
  const effective = () => [
    taskProfile('daily-summary', config.ai),
    taskProfile('meeting-summary', config.ai),
    taskProfile('weekly-summary', config.ai),
  ]

  const pinned = await assign('meeting-summary', { kind: 'preset', value: 'quick-notes' })
  const follows = await assign('daily-summary', { kind: 'role', value: 'balanced' })
  config.ai.roles.balanced = 'changed-balanced'
  const blocked = await app.request('/settings/_api/profile/quick-notes', { method: 'DELETE' })
  const invalidStatuses = [
    (await assign('other', {})).status,
    (await assign('meeting-summary', { kind: 'role', value: 'vision' })).status,
    (await assign('meeting-summary', { kind: 'preset', value: 'default-typesafe-jev' })).status,
    (await assign('meeting-summary', { kind: 'preset', value: 'missing' })).status,
  ]
  await assign('meeting-summary', { kind: 'role', value: 'reasoning' })
  const unblocked = await app.request('/settings/_api/profile/quick-notes', { method: 'DELETE' })

  assert({
    given: 'pinned and role-following task assignments, invalid assignments, then reset to shipped role',
    should: 'protect pinned preset from deletion with 409, reject invalid choices, and free preset once reset',
    actual: [
      pinned.status,
      follows.status,
      blocked.status,
      (await blocked.json()).message,
      invalidStatuses,
      config.ai.taskAssignments,
      effective(),
      unblocked.status,
    ],
    expected: [
      200,
      200,
      409,
      'Choose another preset for Meeting summary before deleting this one.',
      [404, 400, 409, 409],
      { 'daily-summary': { kind: 'role', value: 'balanced' } },
      ['changed-balanced', 'default-opus-5.5', 'weekly-model'],
      200,
    ],
  })
})

test('tool assignments save independently and protect presets until reset', async () => {
  const config = structuredClone(CONFIG)
  config.ai.profiles = { atlas: { provider: 'ollama', model: 'sample-model' } }
  const app = await appWith(hostWith(config).host)
  const assign = (tool: string, choice: unknown) =>
    app.request(`/settings/_api/tools/${tool}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(choice),
    })
  const remove = () => app.request('/settings/_api/profile/atlas', { method: 'DELETE' })
  const invalid = [
    (await assign('unknown', { kind: 'parent' })).status,
    (await assign('me_voice', { kind: 'role', value: 'chat' })).status,
    (await assign('me_voice', { kind: 'role', value: 'unknown' })).status,
    (await assign('me_voice', { kind: 'role', value: 'fast', effort: 'low' })).status,
    (await assign('read_image', { kind: 'parent', effort: 'high' })).status,
    (await assign('me_voice', { kind: 'preset', value: 'atlas', effort: 'low' })).status,
    (await assign('me_voice', { kind: 'preset', value: 'atlas', effort: 'invalid' })).status,
    (await assign('read_image', { kind: 'preset' })).status,
    (await assign('read_image', { kind: 'preset', value: 'unknown' })).status,
    (await assign('me_voice', { kind: 'preset', value: '__proto__' })).status,
  ]
  await assign('me_voice', { kind: 'preset', value: 'atlas' })
  await assign('read_image', { kind: 'parent' })
  const data = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const blocked = await remove()
  await assign('me_voice', { kind: 'role', value: 'fast' })
  const role = config.ai.toolAssignments?.me_voice
  const unblocked = await remove()
  await assign('me_voice', { kind: 'parent' })
  await assign('read_image', { kind: 'role', value: 'vision' })
  assert({
    given: 'invalid assignments, a custom Ghostwriter, an inherited image reader, then both defaults',
    should: 'save only valid choices, list and protect custom pins, and remove both overrides when reset',
    actual: [
      invalid,
      data.toolAssignments,
      data.profiles.find((p) => p.name === 'atlas')?.tools,
      blocked.status,
      (await blocked.json()).message,
      role,
      unblocked.status,
      config.ai.toolAssignments,
    ],
    expected: [
      [404, 400, 400, 400, 400, 400, 400, 400, 409, 409],
      { me_voice: { kind: 'preset', value: 'atlas' }, read_image: { kind: 'parent' } },
      ['Ghostwriter'],
      409,
      'Choose another preset for Ghostwriter before deleting this one.',
      { kind: 'role', value: 'fast' },
      200,
      {},
    ],
  })
})

test('a tool can override a preset effort without editing the preset, and an old Vision assignment still works', async () => {
  const config = structuredClone(CONFIG)
  config.ai.toolAssignments = JSON.parse('{"me_voice":{"kind":"vision"}}')
  const { host, profileWrites } = hostWith(config)
  const app = await appWith(host)
  const read = async () =>
    ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).toolAssignments
  const before = await read()
  const choice = { kind: 'preset', value: 'default-opus-5.5', effort: 'medium' }
  const save = await app.request('/settings/_api/tools/me_voice', { method: 'PUT', body: JSON.stringify(choice) })
  assert({
    given: 'a saved Vision selection followed by a custom preset with its own effort',
    should: 'read Vision as a role and store just the tool override',
    actual: [before, save.status, await read(), profileWrites, config.ai.profiles],
    expected: [{ me_voice: { kind: 'role', value: 'vision' } }, 200, { me_voice: choice }, [], {}],
  })
})

test('Settings migrates retired Astra and Writing Voice built-ins without rewriting saved pins or overriding user shadows', async () => {
  const config = structuredClone(CONFIG)
  config.ai.roles = { reasoning: 'default-gpt-6-astra-xhigh' }
  config.ai.taskAssignments = { 'daily-summary': { kind: 'preset', value: 'default-gpt-6.2-astra-fast' } }
  config.ai.writingVoiceProfile = 'default-gpt-6-astra-low'
  const { host } = hostWith(config)
  const name = 'default-gpt-6.3-astra'
  const fast = 'default-gpt-6.3-astra-fast'
  host.builtinProfiles = () =>
    ([name, fast] as const).map((key) => ({ name: key, ...PROFILES[key], options: { ...PROFILES[key].options } }))
  const app = await appWith(host)
  const data = (await (await app.request('/settings/_api/settings')).json()) as SettingsData

  config.ai.profiles = {
    [fast]: { provider: 'openai', model: 'gpt-6.3-astra', options: { reasoningEffort: 'low', serviceTier: 'fast' } },
  }
  const edited = (await (await app.request('/settings/_api/settings')).json()) as SettingsData

  // Retired Writing Voice built-in vs user-defined shadow of the same name
  const retiredSelection = async (profiles: NonNullable<SkyConfig['ai']['profiles']>) => {
    const c: SkyConfig = { ...CONFIG, ai: { ...CONFIG.ai, writingVoiceProfile: 'default-fable-5.1-high', profiles } }
    const a = await appWith(hostWith(c).host)
    return ((await (await a.request('/settings/_api/settings')).json()) as SettingsData).writingVoice.profile
  }

  assert({
    given: 'retired Astra presets across role/task/Writing Voice and a retired built-in shadowed by an owner profile',
    should: 'map retired built-ins to replacements, keep Fast label, preserve saved pin, and honor owner shadow',
    actual: [
      data.models[0]?.profile,
      data.taskAssignments?.['daily-summary']?.value,
      data.writingVoice.profile,
      data.profiles[0]?.roles,
      data.profiles[1]?.tasks,
      config.ai.taskAssignments['daily-summary']?.value,
      edited.writingVoice.choices.find((choice) => choice.value === fast)?.label,
      await retiredSelection({}),
      await retiredSelection({ 'default-fable-5.1-high': { provider: 'ollama', model: 'synthetic-writer' } }),
    ],
    expected: [
      name,
      fast,
      name,
      ['Reasoning'],
      ['Daily summary'],
      'default-gpt-6.2-astra-fast',
      'GPT 6.3 Astra (Fast) · OpenAI',
      'default-fable-5.2-high',
      'default-fable-5.1-high',
    ],
  })
})

test('transcription exposes key presence only, discovers MacWhisper lazily, and refuses uninstalled local models', async () => {
  const config = structuredClone(CONFIG)
  const { host, writes } = hostWith(config)
  host.load().env.OPENAI_API_KEY = 'mock-secret-never-returned'
  let discoveries = 0
  host.macWhisperModels = async () => {
    discoveries++
    return {
      available: true,
      models: [{ id: 'whisperkit:sample-small', name: 'Sample Small', size: '100 MB', current: true }],
      error: null,
    }
  }
  const app = await appWith(host)
  const before = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const lazy = discoveries === 0
  const catalog = await (await app.request('/settings/_api/transcription/macwhisper')).json()
  const discoveriesAfterCatalog = discoveries
  const save = (value: string) => post(app, '/settings/_api/set', { key: 'ai.models.transcription', value })
  const statuses = [
    (await save('mistral/voxtral-mini-latest')).status,
    (await save('unknown/model')).status,
    (await save('macwhisper/default')).status,
    (await save('macwhisper/whisperkit:sample-small')).status,
    (await save('macwhisper/whisperkit:missing')).status,
    (await save('macwhisper/openai:sample-cloud')).status,
  ]
  host.macWhisperModels = async () => ({ available: false, models: [], error: 'Open MacWhisper and try again.' })
  statuses.push((await save('macwhisper/whisperkit:sample-small')).status)

  assert({
    given: 'OpenAI key in env and a lazy MacWhisper provider',
    should: 'never leak the API key, defer MacWhisper discovery until requested, and accept only installed models',
    actual: [
      before.transcription.value,
      before.transcription.choices.map((c) => c.configured),
      JSON.stringify(before).includes('mock-secret-never-returned'),
      lazy,
      discoveriesAfterCatalog,
      catalog.available,
      statuses,
      writes,
    ],
    expected: [
      'openai/gpt-transcribe',
      [true, false, false],
      false,
      true,
      1,
      true,
      [200, 400, 200, 200, 400, 400, 400],
      [
        ['ai.models.transcription', 'mistral/voxtral-mini-latest'],
        ['ai.models.transcription', 'macwhisper/default'],
        ['ai.models.transcription', 'macwhisper/whisperkit:sample-small'],
      ],
    ],
  })
})

test('roles, effort edits, profile CRUD, and Writing Voice protect assigned presets and reject __proto__/built-in deletes', async () => {
  const config = structuredClone(CONFIG)
  config.ai.profiles = {
    'deep-work': {
      provider: 'openai',
      model: 'gpt-6-astra',
      contextWindow: 200_000,
      options: { reasoningEffort: 'xhigh', serviceTier: 'priority' },
    },
    'my-writer': { provider: 'ollama', model: 'synthetic-writer' },
  }
  const { host, profileDeletes } = hostWith(config)
  host.models = () => [
    {
      role: 'reasoning',
      label: ROLE_LABEL.reasoning,
      value: 'Claude Opus 5.5 · Anthropic',
      profile: 'default-opus-5.5',
    },
    {
      role: 'frontier',
      label: ROLE_LABEL.frontier,
      value: 'Claude Fable 5.2 · Anthropic',
      profile: 'default-fable-5.2',
    },
  ]
  host.builtinProfiles = () => [
    { name: 'default-opus-5.5', provider: 'anthropic', model: 'claude-opus-5-5', options: { effort: 'xhigh' } },
    { name: 'default-fable-5.2', provider: 'anthropic', model: 'claude-fable-5-2', options: { effort: 'xhigh' } },
  ]
  host.write = async (key, value, rolePreset) => {
    if (key === 'ai.roles.reasoning') config.ai.roles = { ...config.ai.roles, reasoning: value }
    if (key === 'ai.roles.frontier') config.ai.roles = { ...config.ai.roles, frontier: value }
    if (key === 'ai.writingVoiceProfile') config.ai.writingVoiceProfile = value
    if (rolePreset) config.ai.profiles![value] = rolePreset
  }
  host.writeProfile = async (name, profile) => {
    config.ai.profiles![name] = profile
  }
  const app = await appWith(host)

  const assignReasoning = await post(app, '/settings/_api/set', { key: 'ai.roles.reasoning', value: 'deep-work' })
  const assignFrontier = await post(app, '/settings/_api/set', {
    key: 'ai.roles.frontier',
    value: 'default-opus-5.5',
    effort: 'high',
  })
  const badEffort = await post(app, '/settings/_api/set', {
    key: 'ai.roles.frontier',
    value: 'deep-work',
    effort: 'unsupported',
  })
  const edited = await post(app, '/settings/_api/profile', {
    name: 'deep-work',
    ...config.ai.profiles['deep-work'],
    effort: 'medium',
  })
  const dupCreate = await post(app, '/settings/_api/profile', {
    name: 'default-opus-5.5',
    provider: 'ollama',
    model: 'sample',
    createOnly: true,
  })
  const badProfiles = await Promise.all([
    post(app, '/settings/_api/profile', { name: 'my profile', provider: 'ollama', model: 'x' }),
    post(app, '/settings/_api/profile', { name: 'a', provider: 'aws', model: 'x' }),
    post(app, '/settings/_api/profile', { name: 'a', provider: 'ollama', model: '  ' }),
    post(app, '/settings/_api/profile', { name: 'a', provider: 'ollama', model: 'x', options: [1] }),
  ])

  const wvGood = await post(app, '/settings/_api/set', { key: 'ai.writingVoiceProfile', value: 'my-writer' })
  const wvProto = await post(app, '/settings/_api/set', { key: 'ai.writingVoiceProfile', value: '__proto__' })
  const delRolePin = await app.request('/settings/_api/profile/deep-work', { method: 'DELETE' })
  const delWvPin = await app.request('/settings/_api/profile/my-writer', { method: 'DELETE' })
  const delBuiltin = await app.request('/settings/_api/profile/default-fable-5.2', { method: 'DELETE' })
  const delUnknown = await app.request('/settings/_api/profile/nope', { method: 'DELETE' })
  config.ai.writingVoiceProfile = 'default-opus-5.5'
  const delFreed = await app.request('/settings/_api/profile/my-writer', { method: 'DELETE' })

  // Custom profiles list before built-ins, with shadowing marked
  const data = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const shadow = data.profiles.find((p) => p.name === 'default-opus-5.5' && !p.builtin)

  assert({
    given: 'role/effort updates, profile validation, Writing Voice assignment, and preset deletion guards',
    should: 'preserve preset options, block pinned/duplicate/built-in deletes, reject __proto__, and mark shadows',
    actual: [
      [assignReasoning.status, assignFrontier.status, badEffort.status, edited.status, dupCreate.status],
      config.ai.profiles['deep-work'],
      config.ai.profiles['default-opus-5.5']?.options?.effort,
      badProfiles.map((r) => r.status),
      [wvGood.status, wvProto.status],
      [delRolePin.status, delWvPin.status, delBuiltin.status, delUnknown.status, delFreed.status],
      profileDeletes,
      shadow?.overrides,
    ],
    expected: [
      [200, 200, 400, 200, 409],
      {
        provider: 'openai',
        model: 'gpt-6-astra',
        contextWindow: 200_000,
        options: { reasoningEffort: 'medium', serviceTier: 'priority' },
      },
      'high',
      [400, 400, 400, 400],
      [200, 400],
      [409, 409, 400, 404, 200],
      ['my-writer'],
      true,
    ],
  })
})

test('settings validation table covers scalar, boolean, numeric, decision, Google category, podcast, and reveal guards', async () => {
  const config = structuredClone(CONFIG)
  const { host, writes, reveals, categoryWrites } = hostWith(config)
  host.hasProviderKey = async (provider) => provider === 'typesafe' || provider === 'gemini'
  const wav = writeWav({ bytes: new Uint8Array([0, 1, 2, 3]), rate: 24000 })
  const sampled: PodcastSampleRequest[] = []
  host.podcastSample = async (request) => {
    sampled.push(request)
    return wav
  }
  const app = await appWith(host)

  const cases: Array<[string, unknown, number]> = [
    ['web.theme', 'dark', 200],
    ['web.theme', 'purple', 400],
    ['web.textSize', 'large', 200],
    ['web.textSize', 'giant', 400],
    ['voice.voice', 'marin', 200],
    ['voice.voice', 'hal9000', 400],
    ['voice.researcherVoice', 'hal9000', 400],
    ['server.port', '80', 400],
    ['editor', 'vim', 400],
    ['openSavedIn', 'code', 200],
    ['openSavedIn', 'none', 200],
    ['openSavedIn', 'terminal', 400],
    ['calendar.classifyEvents', 'true', 200],
    ['calendar.classifyEvents', 'yes', 400],
    ['calendar.classifyEvents', true, 400],
    ['experimental.contextPreflight', 'false', 200],
    ['experimental.contextPreflight', 'maybe', 400],
    ['experimental.outbox', 'true', 200],
    ['experimental.outbox', 'yes', 400],
    ['experimental.jevBrowser', 'true', 200],
    ['experimental.jevBrowser', 'yes', 400],
    ['slack.forYou.dms', 'false', 200],
    ['slack.forYou.mentions', 'true', 200],
    ['slack.forYou.own', 'false', 200],
    ['slack.forYou.dms', 'off', 400],
    ['dayReview.idleHours', '2.5', 200],
    ['dayReview.idleHours', '-1', 400],
    ['dayReview.idleHours', '25', 400],
    ['dayReview.autoRefreshSummaries', 'true', 200],
    ['dayReview.autoCloseDays', 'true', 200],
    ['dayReview.multiDayCatchUp', 'true', 200],
    ['dayReview.multiDayCatchUp', 'yes', 400],
    ['dayReview.autoCloseAfterDays', '3', 200],
    ['dayReview.autoCloseAfterDays', '31', 400],
    ['dayReview.meetingExpireDays', '0', 200],
    ['dayReview.meetingExpireDays', '7', 200],
    ['dayReview.meetingExpireDays', '-1', 400],
    ['dayReview.meetingExpireDays', '366', 400],
    ['reminders.autoRollover', 'false', 200],
    ['reminders.expireDays', '0', 200],
    ['reminders.expireDays', '5', 200],
    ['reminders.expireDays', '366', 400],
    ['ai.roles.chat', 'default-opus-5.5', 200],
    ['ai.roles.chat', 'missing-preset', 400],
    ['ai.decisionRoles.default', 'default-subq-snap', 200],
    ['ai.decisionRoles.default', 'default-opus-5.5', 400],
    ['ai.decisions.provider', 'openai', 400],
    ['proofread.grammar', 'false', 200],
    ['proofread.spelling', 'maybe', 400],
    ['podcast.voices.A', 'Kore', 200],
    ['podcast.voices.B', 'Puck', 200],
    ['podcast.voices.A', 'NotAVoice', 400],
  ]

  const statuses: number[] = []
  for (const [key, value] of cases) {
    statuses.push((await post(app, '/settings/_api/set', { key, value })).status)
  }

  // Google account category normalization & validation
  const catOk = await post(app, '/settings/_api/google/category', {
    email: ' Jane.Doe@Example.com ',
    category: 'Personal',
  })
  const catBadCase = await post(app, '/settings/_api/google/category', {
    email: 'jane.doe@example.com',
    category: 'personal',
  })
  const catSpaced = await post(app, '/settings/_api/google/category', { email: 'jane doe', category: 'Personal' })

  // Reveal allowlist
  const revealOk = await post(app, '/settings/_api/reveal', { target: 'config' })
  const revealTraversal = await post(app, '/settings/_api/reveal', { target: '/etc/passwd' })

  // Podcast WAV sample & error mapping
  const sampleOk = await post(app, '/settings/_api/podcast/sample', { hostA: 'Kore', hostB: 'Puck' })
  const sampleBad = await post(app, '/settings/_api/podcast/sample', { voice: 'NotAVoice' })
  host.podcastSample = async () => {
    throw new Error('No Gemini API key.')
  }
  const sampleErr = await post(app, '/settings/_api/podcast/sample', { voice: 'Aoede' })

  assert({
    given: 'valid and invalid setting keys, Google category writes, reveal targets, and podcast samples',
    should: 'enforce every validation rule, boolean key set, lower-case email normalization, and WAV/error responses',
    actual: [
      statuses,
      writes.length,
      BOOLEAN_KEYS.has('calendar.classifyEvents') && BOOLEAN_KEYS.has('experimental.outbox'),
      [catOk.status, catBadCase.status, catSpaced.status, categoryWrites],
      [revealOk.status, revealTraversal.status, reveals],
      [sampleOk.status, sampleOk.headers.get('content-type'), sampleBad.status, sampleErr.status, sampled],
    ],
    expected: [
      cases.map(([, , expected]) => expected),
      cases.filter(([, , expected]) => expected === 200).length,
      true,
      [200, 400, 400, [['jane.doe@example.com', 'Personal']]],
      [200, 400, ['config']],
      [200, 'audio/wav', 400, 503, [{ kind: 'pair', voices: { A: 'Kore', B: 'Puck' } }]],
    ],
  })
})

test('settings route keeps build checks lazy, gates unconfigured hosts with 404, and redacts mounted connections', async () => {
  const { host } = hostWith()
  let buildChecks = 0
  host.checkBuild = async () => {
    buildChecks++
    return {
      head: {
        version: 'abc1234',
        date: '2030-01-02',
        committedAt: Instant.from('2030-01-02T11:00Z').epochMilliseconds,
      },
      origin: {
        version: 'def5678',
        date: '2030-01-03',
        committedAt: Instant.from('2030-01-03T18:00Z').epochMilliseconds,
      },
      cached: false,
      counts: { ahead: 0, behind: 1 },
    }
  }
  const bare = await appWith()
  const withoutConn = await appWith(host)
  await withoutConn.request('/settings/_api/settings')
  const beforeBuild = buildChecks
  const buildResp = await post(withoutConn, '/settings/_api/build', {})
  const missingConn = await withoutConn.request('http://localhost/settings/_api/connections')

  const secrets = new TestSecretsProvider({ 'notion/main': createSecret('ntn-secret') })
  const withConn = await appWith({
    ...host,
    connections: {
      secrets,
      providers: () => [],
      google: {
        connect: async () => null,
        connection: () => null,
        setup: { start: () => null, state: () => null, continue: () => false, cancel: () => false },
      },
      slack: { status: async () => ({ installed: false }), reconnect: async () => ({ installed: false }) },
      beeper: {
        status: async () => ({ running: false, connected: false, accounts: [], held: [] }),
        connect: async () => null,
        connection: () => null,
        token: async () => ({ ok: false, message: 'no' }),
        disconnect: async () => {},
        rule: async () => false,
        preview: async () => null,
        check: async () => ({ ran: false, reason: 'no' }),
        keep: async () => false,
        open: async () => null,
      },
      typesafe: {
        status: async () => ({ connected: false, models: [] }),
        key: async () => ({ ok: false, message: 'no' }),
        disconnect: async () => {},
      },
    },
  })
  const connResp = await withConn.request('http://localhost/settings/_api/connections')
  const connText = await connResp.text()

  assert({
    given: 'unconfigured settings/connections hosts, lazy build check, and a mounted connections store',
    should: '404 unconfigured APIs, only check origin on explicit POST /build, and never leak raw secrets',
    actual: [
      (await bare.request('http://localhost/settings/_api/settings')).status,
      beforeBuild,
      buildChecks,
      buildResp.status,
      missingConn.status,
      connResp.status,
      connText.includes('ntn-secret'),
    ],
    expected: [404, 0, 1, 200, 404, 200, false],
  })
})

test('choiceLabel distinguishes twin presets by label or effort and leaves lone models bare', () => {
  const all = {
    'default-gpt-6.1-sol': { provider: 'openai', model: 'gpt-6.1-sol', options: { reasoningEffort: 'high' } },
    'default-gpt-6.1-sol-ultrafast': {
      provider: 'openai',
      model: 'gpt-6.1-sol',
      label: 'GPT 6.1 Sol (Ultrafast)',
      options: { reasoningEffort: 'high', serviceTier: 'ultrafast' },
    },
    'default-fable-5.2': { provider: 'anthropic', model: 'claude-fable-5-2', options: { effort: 'xhigh' } },
    'default-fable-5.2-high': { provider: 'anthropic', model: 'claude-fable-5-2', options: { effort: 'high' } },
    'default-opus-5.5': { provider: 'anthropic', model: 'claude-opus-5-5', options: { effort: 'xhigh' } },
    mine: { provider: 'openai', model: 'gpt-5.5' },
    'default-gpt-5.5': { provider: 'openai', model: 'gpt-5.5', options: { reasoningEffort: 'xhigh' } },
  } as unknown as Parameters<typeof choiceLabel>[1]

  assert({
    given: 'a catalog mixing labeled twins, effort twins, a custom twin, and a lone model',
    should: 'use explicit labels, disambiguate twins by effort or profile name, and keep lone models bare',
    actual: Object.keys(all).map((name) => choiceLabel(name, all)),
    expected: [
      'GPT 6.1 Sol',
      'GPT 6.1 Sol (Ultrafast)',
      'Claude Fable 5.2 · xhigh',
      'Claude Fable 5.2 · high',
      'Claude Opus 5.5',
      'GPT 5.5 · mine',
      'GPT 5.5 · xhigh',
    ],
  })
})
