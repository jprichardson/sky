import type { PodcastSampleRequest } from '#lib/podcast/speak.ts'
import { writeWav } from '#lib/podcast/wav.ts'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { SUBQ_SNAP_MODEL } from '#shared/ai/llm/subqProvider.ts'
import { PROFILES, taskProfile } from '#shared/ai/models.ts'
import { JEV_MODEL } from '#shared/ai/typesafe/client.ts'
import type { SkyConfig } from '#shared/config/types.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import type { PodcastVoice } from '#universal/ai/podcastVoices.ts'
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

// The routes are what is under test: the host is scripted, never the machine.

test('summary assignments follow roles, pin a preset, and reset to the shipped role', async () => {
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
  assert({
    given: 'a notebook without task assignments',
    should: 'use its current Reasoning and Frontier roles',
    actual: effective(),
    expected: ['default-opus-5.5', 'default-opus-5.5', 'weekly-model'],
  })
  const pinned = await assign('meeting-summary', { kind: 'preset', value: 'quick-notes' })
  const follows = await assign('daily-summary', { kind: 'role', value: 'balanced' })
  config.ai.roles.balanced = 'changed-balanced'
  const blocked = await app.request('/settings/_api/profile/quick-notes', { method: 'DELETE' })
  assert({
    given: 'a role change after one task pins the old preset',
    should: 'update only the follower and name the pin that prevents deletion',
    actual: [pinned.status, follows.status, effective(), blocked.status, (await blocked.json()).message],
    expected: [
      200,
      200,
      ['changed-balanced', 'quick-notes', 'weekly-model'],
      409,
      'Choose another preset for Meeting summary before deleting this one.',
    ],
  })
  assert({
    given: 'an unknown task, an ineligible role, a decision preset, and a missing language preset',
    should: 'refuse each without changing the stored pin',
    actual: [
      (await assign('other', {})).status,
      (await assign('meeting-summary', { kind: 'role', value: 'vision' })).status,
      (await assign('meeting-summary', { kind: 'preset', value: 'default-typesafe-jev' })).status,
      (await assign('meeting-summary', { kind: 'preset', value: 'missing' })).status,
      taskProfile('meeting-summary', config.ai),
    ],
    expected: [404, 400, 409, 409, 'quick-notes'],
  })
  await assign('meeting-summary', { kind: 'role', value: 'reasoning' })
  assert({
    given: 'resetting the meeting assignment',
    should: 'remove the override, resume inheritance and free the preset for deletion',
    actual: [
      config.ai.taskAssignments,
      taskProfile('meeting-summary', config.ai),
      (await app.request('/settings/_api/profile/quick-notes', { method: 'DELETE' })).status,
    ],
    expected: [{ 'daily-summary': { kind: 'role', value: 'balanced' } }, 'default-opus-5.5', 200],
  })
})

test('Settings shows the replacement Astra presets for saved roles, tasks and Writing Voice', async () => {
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
  assert({
    given: 'different retired Astra presets in the saved settings',
    should: 'distinguish Fast and preserve the selected tier without rewriting the saved pin',
    actual: [
      data.models[0]?.profile,
      data.taskAssignments?.['daily-summary']?.value,
      data.writingVoice.profile,
      data.writingVoice.choices.map((choice) => choice.label),
      data.profiles[0]?.roles,
      data.profiles[1]?.tasks,
      config.ai.taskAssignments['daily-summary']?.value,
    ],
    expected: [
      name,
      fast,
      name,
      ['GPT 6.3 Astra · OpenAI', 'GPT 6.3 Astra (Fast) · OpenAI'],
      ['Reasoning'],
      ['Daily summary'],
      'default-gpt-6.2-astra-fast',
    ],
  })
  config.ai.profiles = {
    [fast]: { provider: 'openai', model: 'gpt-6.3-astra', options: { reasoningEffort: 'low', serviceTier: 'fast' } },
  }
  const edited = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  assert({
    given: 'a change to the Fast preset’s shared effort',
    should: 'keep the Fast label in the writing model picker',
    actual: edited.writingVoice.choices.find((choice) => choice.value === fast)?.label,
    expected: 'GPT 6.3 Astra (Fast) · OpenAI',
  })
})

test('audio transcription saves supported choices and exposes key presence only', async () => {
  const config = structuredClone(CONFIG)
  const { host, writes } = hostWith(config)
  host.load().env.OPENAI_API_KEY = 'mock-secret-never-returned'
  host.write = async (key, value) => {
    writes.push([key, value])
    if (key === 'ai.models.transcription') config.ai.models.transcription = value
  }
  const app = await appWith(host)
  const before = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const saved = await post(app, '/settings/_api/set', {
    key: 'ai.models.transcription',
    value: 'mistral/voxtral-mini-latest',
  })
  const after = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const refused = await post(app, '/settings/_api/set', { key: 'ai.models.transcription', value: 'unknown/model' })
  assert({
    given: 'the formerly unused default, an available OpenAI key, and a change to Mistral',
    should: 'serve the effective model, save the next choice, reject unsupported models, and keep secrets private',
    actual: [
      before.transcription.value,
      before.transcription.choices.map((choice) => choice.configured),
      saved.status,
      after.transcription.value,
      refused.status,
      writes,
      JSON.stringify(before).includes('mock-secret-never-returned'),
    ],
    expected: [
      'openai/gpt-transcribe',
      [true, false, false],
      200,
      'mistral/voxtral-mini-latest',
      400,
      [['ai.models.transcription', 'mistral/voxtral-mini-latest']],
      false,
    ],
  })
})

test('MacWhisper models load on demand and only installed local model choices are saved', async () => {
  const config = structuredClone(CONFIG)
  const { host, writes } = hostWith(config)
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
  await app.request('/settings/_api/settings')
  const lazy = discoveries === 0
  const catalog = await (await app.request('/settings/_api/transcription/macwhisper')).json()
  const save = (value: string) => post(app, '/settings/_api/set', { key: 'ai.models.transcription', value })
  const statuses: number[] = []
  for (const value of [
    'macwhisper/default',
    'macwhisper/whisperkit:sample-small',
    'macwhisper/whisperkit:missing',
    'macwhisper/openai:sample-cloud',
  ])
    statuses.push((await save(value)).status)
  host.macWhisperModels = async () => ({ available: false, models: [], error: 'Open MacWhisper and try again.' })
  const unavailable = await (await app.request('/settings/_api/transcription/macwhisper')).json()
  statuses.push((await save('macwhisper/whisperkit:sample-small')).status)
  assert({
    given: 'a local installation, unsupported choices, then an unavailable app',
    should: 'discover on demand, return model details and refuse unavailable choices',
    actual: [lazy, catalog, statuses, writes, unavailable],
    expected: [
      true,
      {
        available: true,
        models: [{ id: 'whisperkit:sample-small', name: 'Sample Small', size: '100 MB', current: true }],
        error: null,
      },
      [200, 200, 400, 400, 400],
      [
        ['ai.models.transcription', 'macwhisper/default'],
        ['ai.models.transcription', 'macwhisper/whisperkit:sample-small'],
      ],
      { available: false, models: [], error: 'Open MacWhisper and try again.' },
    ],
  })
})

test('calendar classification is read live and accepts only boolean settings writes', async () => {
  const config = structuredClone(CONFIG)
  const { host } = hostWith(config)
  const writes: unknown[] = []
  host.write = async (key, value) => {
    writes.push([key, value])
    if (key === 'calendar.classifyEvents') config.calendar = { classifyEvents: value === 'true' }
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).calendar
  const before = await read()
  const on = await post(app, '/settings/_api/set', { key: 'calendar.classifyEvents', value: 'true' })
  const enabled = await read()
  const invalid = await post(app, '/settings/_api/set', { key: 'calendar.classifyEvents', value: 'yes' })
  const malformed = await post(app, '/settings/_api/set', { key: 'calendar.classifyEvents', value: true })
  const off = await post(app, '/settings/_api/set', { key: 'calendar.classifyEvents', value: 'false' })
  assert({
    given: 'classification switched on and off while the service stays running',
    should: 'read the latest value, reject invalid writes and use the boolean persistence path',
    actual: [
      before,
      on.status,
      enabled,
      invalid.status,
      malformed.status,
      off.status,
      await read(),
      BOOLEAN_KEYS.has('calendar.classifyEvents'),
      writes,
    ],
    expected: [
      { classifyEvents: false },
      200,
      { classifyEvents: true },
      400,
      400,
      200,
      { classifyEvents: false },
      true,
      [
        ['calendar.classifyEvents', 'true'],
        ['calendar.classifyEvents', 'false'],
      ],
    ],
  })
})

test('a Google account category is read live and saved only as Professional or Personal for an address', async () => {
  const config = structuredClone(CONFIG)
  const { host, categoryWrites } = hostWith(config)
  host.writeAccountCategory = async (email, category) => {
    categoryWrites.push([email, category])
    config.google = { accountCategories: { ...config.google?.accountCategories, [email]: category } }
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).google
  const route = '/settings/_api/google/category'
  const before = await read()
  const saved = await post(app, route, { email: ' Jane.Doe@Example.com ', category: 'Personal' })
  const after = await read()
  const lowercase = await post(app, route, { email: 'jane.doe@example.com', category: 'personal' })
  const spaced = await post(app, route, { email: 'jane doe', category: 'Personal' })
  const missing = await post(app, route, { category: 'Professional' })
  assert({
    given: 'an account set to Personal, then a lower-case category, an email with a space, and no email',
    should: 'serve the choice under the lower-case email and refuse the rest without writing',
    actual: [before, saved.status, after, lowercase.status, spaced.status, missing.status, categoryWrites],
    expected: [
      { accountCategories: {} },
      200,
      { accountCategories: { 'jane.doe@example.com': 'Personal' } },
      400,
      400,
      400,
      [['jane.doe@example.com', 'Personal']],
    ],
  })
})

test('roles select presets and effort edits preserve all other preset settings', async () => {
  const config = structuredClone(CONFIG)
  config.ai.profiles = {
    'deep-work': {
      provider: 'openai',
      model: 'gpt-6-astra',
      contextWindow: 200_000,
      options: { reasoningEffort: 'xhigh', serviceTier: 'priority' },
    },
  }
  const { host } = hostWith(config)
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
    {
      name: 'default-opus-5.5',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      options: { effort: 'xhigh' },
    },
    {
      name: 'default-fable-5.2',
      provider: 'anthropic',
      model: 'claude-fable-5-2',
      contextWindow: 1_000_000,
      options: { effort: 'xhigh', thinking: { type: 'adaptive' } },
    },
  ]
  host.write = async (key, value, rolePreset) => {
    if (key === 'ai.roles.reasoning') config.ai.roles = { ...config.ai.roles, reasoning: value }
    if (key === 'ai.roles.frontier') config.ai.roles = { ...config.ai.roles, frontier: value }
    if (rolePreset) config.ai.profiles![value] = rolePreset
  }
  host.writeProfile = async (name, profile) => {
    config.ai.profiles![name] = profile
  }
  const app = await appWith(host)
  const selected = await post(app, '/settings/_api/set', { key: 'ai.roles.reasoning', value: 'deep-work' })
  const frontierSelected = await post(app, '/settings/_api/set', { key: 'ai.roles.frontier', value: 'deep-work' })
  const frontierInvalid = await post(app, '/settings/_api/set', { key: 'ai.roles.frontier', value: 'missing' })
  const changed = await post(app, '/settings/_api/profile', {
    name: 'deep-work',
    ...config.ai.profiles['deep-work'],
    effort: 'medium',
  })
  const data = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const blocked = await app.request('/settings/_api/profile/deep-work', { method: 'DELETE' })
  const invalid = await post(app, '/settings/_api/set', { key: 'ai.roles.reasoning', value: 'missing' })
  const unsupported = await post(app, '/settings/_api/profile', {
    name: 'quick',
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    effort: 'max',
  })
  assert({
    given: 'Reasoning and Frontier assigned to a custom preset, then its effort adjusted',
    should: 'reflect the assignments immediately, keep provider options and window, and protect the assigned preset',
    actual: [
      selected.status,
      frontierSelected.status,
      frontierInvalid.status,
      changed.status,
      data.models[0].profile,
      data.models[0].value,
      data.models[1].label,
      data.models[1].profile,
      config.ai.profiles['deep-work'],
      blocked.status,
      invalid.status,
      unsupported.status,
    ],
    expected: [
      200,
      200,
      400,
      200,
      'deep-work',
      'GPT 6 Astra · OpenAI',
      'Frontier',
      'deep-work',
      {
        provider: 'openai',
        model: 'gpt-6-astra',
        contextWindow: 200_000,
        options: { reasoningEffort: 'medium', serviceTier: 'priority' },
      },
      409,
      400,
      400,
    ],
  })
  const assign = (value: string, effort: string) =>
    post(app, '/settings/_api/set', { key: 'ai.roles.frontier', value, effort })
  const combined = await assign('default-opus-5.5', 'high')
  const refused = await assign('deep-work', 'unsupported')
  const duplicate = await post(app, '/settings/_api/profile', {
    name: 'default-opus-5.5',
    provider: 'ollama',
    model: 'sample',
    createOnly: true,
  })
  assert({
    given: 'one save of an assignment and effort, followed by an invalid save and a duplicate preset name',
    should: 'keep the last complete assignment and preserve the shared preset',
    actual: [
      combined.status,
      refused.status,
      duplicate.status,
      config.ai.roles?.frontier,
      config.ai.profiles['default-opus-5.5']?.options?.effort,
      config.ai.profiles['deep-work']?.options?.serviceTier,
    ],
    expected: [200, 400, 409, 'default-opus-5.5', 'high', 'priority'],
  })
})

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
    voices: () => ({
      current: config.voice.voice ?? 'marin',
      groups: GROUPS,
    }),
    models: () => [
      { role: 'reasoning', label: 'Reasoning', value: 'Claude Opus 5.5 · Anthropic', profile: 'default-opus-5.5' },
    ],
    builtinProfiles: () => [
      {
        name: 'default-opus-5.5',
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        options: { effort: 'xhigh' },
      },
    ],
    providers: () => ['anthropic', 'openai', 'ollama', 'lm-studio'],
    writeProfile: (name, profile) => {
      profileWrites.push([name, profile])
      return Promise.resolve()
    },
    deleteProfile: (name) => {
      profileDeletes.push(name)
      return Promise.resolve()
    },
    writeTaskAssignment: async (id, choice) => {
      config.ai.taskAssignments ??= {}
      if (choice) config.ai.taskAssignments[id] = choice
      else delete config.ai.taskAssignments[id]
    },
    editors: () => Promise.resolve(['code', 'zed']),
    memoryNotes: () => Promise.resolve(7),
    about: () => Promise.resolve({ version: 'abc1234', date: '2026-08-30' }),
    write: (key, value) => {
      writes.push([key, value])
      return Promise.resolve()
    },
    writeAccountCategory: (email, category) => {
      categoryWrites.push([email, category])
      return Promise.resolve()
    },
    reveal: (target) => {
      reveals.push(target)
      return Promise.resolve()
    },
  }
  return { host, writes, reveals, profileWrites, profileDeletes, categoryWrites }
}

async function appWith(settings?: SettingsRoutesOptions) {
  const tmp = await makeTempDir({ prefix: 'sky-settings-route-' })
  return createTestHttpApp([tmp], { settings })
}

type App = Awaited<ReturnType<typeof appWith>>

function post(app: App, url: string, body: unknown): Promise<Response> {
  return Promise.resolve(
    app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

test('settings route - only an explicit build check asks about origin', async () => {
  const { host } = hostWith()
  let checks = 0
  const build = {
    head: { version: 'abc1234', date: '2030-01-02' },
    origin: { version: 'def5678', date: '2030-01-03' },
    cached: false,
    counts: { ahead: 0, behind: 1 },
  }
  host.checkBuild = async () => {
    checks++
    return build
  }
  const app = await appWith(host)
  await app.request('/settings/_api/settings')
  const initial = checks
  const check = await post(app, '/settings/_api/build', {})
  assert({
    given: 'an ordinary settings read and a visit to About',
    should: 'only check origin on the latter and share the result',
    actual: [initial, checks, check.status, await check.json()],
    expected: [0, 1, 200, build],
  })
})

test({ name: 'settings route - one payload carries every pane' }, async () => {
  const { host } = hostWith()
  const app = await appWith(host)

  const response = await app.request('http://localhost/settings/_api/settings')
  const data = (await response.json()) as SettingsData

  assert({
    given: 'a config with no web/voice keys',
    should: 'answer the defaults and the host values',
    actual: [response.status, data.theme, data.textSize, data.voice.current, data.memoryNotes],
    expected: [200, 'system', 'default', 'marin', 7],
  })
  assert({
    given: 'the notebook block',
    should: 'contract home and carry the editors',
    actual: data.notebook,
    expected: {
      dir: '~/Sky',
      userDataDir: '~/Sky-Data',
      inputDir: '~/Desktop',
      outputDir: '~/Desktop',
      editor: 'code',
      editors: ['code', 'zed'],
      openSavedIn: 'browser',
    },
  })
  assert({
    given: 'the rest',
    should: 'ride along: models, about, and the advanced view',
    actual: [data.models, data.about, data.advanced.path, data.advanced.exists],
    expected: [
      [{ role: 'reasoning', label: 'Reasoning', value: 'Claude Opus 5.5 · Anthropic', profile: 'default-opus-5.5' }],
      { version: 'abc1234', date: '2026-08-30' },
      '~/.sky/config.jsonc',
      true,
    ],
  })

  const configured = hostWith({
    ...CONFIG,
    web: { theme: 'dark', textSize: 'large' },
    voice: { voice: 'ash' },
  })
  const app2 = await appWith(configured.host)
  const data2 = (await (await app2.request('http://localhost/settings/_api/settings')).json()) as SettingsData
  assert({
    given: 'a config that sets appearance and a voice preference',
    should: 'answer the selected appearance and voice',
    actual: [data2.theme, data2.textSize, data2.voice.current],
    expected: ['dark', 'large', 'ash'],
  })
})

test({ name: 'settings route - set writes only known keys with valid values' }, async () => {
  const { host, writes } = hostWith()
  const app = await appWith(host)

  const good = await post(app, '/settings/_api/set', { key: 'web.theme', value: 'dark' })
  const voice = await post(app, '/settings/_api/set', { key: 'voice.voice', value: 'marin' })
  assert({
    given: 'valid writes',
    should: 'answer ok and reach the host in order',
    actual: [good.status, voice.status, writes],
    expected: [
      200,
      200,
      [
        ['web.theme', 'dark'],
        ['voice.voice', 'marin'],
      ],
    ],
  })

  const badTheme = await post(app, '/settings/_api/set', { key: 'web.theme', value: 'purple' })
  const badVoice = await post(app, '/settings/_api/set', { key: 'voice.voice', value: 'hal9000' })
  const badResearcherVoice = await post(app, '/settings/_api/set', { key: 'voice.researcherVoice', value: 'hal9000' })
  const badKey = await post(app, '/settings/_api/set', { key: 'server.port', value: '80' })
  const badEditor = await post(app, '/settings/_api/set', { key: 'editor', value: 'vim' })
  const badOpenSavedIn = await post(app, '/settings/_api/set', { key: 'openSavedIn', value: 'terminal' })
  assert({
    given: 'a bad value, a bad voice, an unsettable key, an unknown editor, an invalid openSavedIn',
    should: 'refuse each with 400 and write nothing more',
    actual: [
      badTheme.status,
      badVoice.status,
      badResearcherVoice.status,
      badKey.status,
      badEditor.status,
      badOpenSavedIn.status,
      writes.length,
    ],
    expected: [400, 400, 400, 400, 400, 400, 2],
  })
})

test('openSavedIn defaults to browser and accepts browser, code, and none live', async () => {
  const config = structuredClone(CONFIG)
  const { host, writes } = hostWith(config)
  host.write = async (key, value) => {
    writes.push([key, value])
    if (key === 'openSavedIn') config.openSavedIn = value as SkyConfig['openSavedIn']
  }
  const app = await appWith(host)
  const read = async () =>
    ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).notebook.openSavedIn
  const before = await read()
  const toCode = await post(app, '/settings/_api/set', { key: 'openSavedIn', value: 'code' })
  const afterCode = await read()
  const toNone = await post(app, '/settings/_api/set', { key: 'openSavedIn', value: 'none' })
  const afterNone = await read()
  const toBrowser = await post(app, '/settings/_api/set', { key: 'openSavedIn', value: 'browser' })
  const afterBrowser = await read()
  assert({
    given: 'openSavedIn switched across code, none, and browser',
    should: 'default to browser, save each valid choice, and reflect updates immediately',
    actual: [before, toCode.status, afterCode, toNone.status, afterNone, toBrowser.status, afterBrowser, writes],
    expected: [
      'browser',
      200,
      'code',
      200,
      'none',
      200,
      'browser',
      [
        ['openSavedIn', 'code'],
        ['openSavedIn', 'none'],
        ['openSavedIn', 'browser'],
      ],
    ],
  })
})

test({ name: 'settings route - reveal opens only known targets' }, async () => {
  const { host, reveals } = hostWith()
  const app = await appWith(host)

  const ok = await post(app, '/settings/_api/reveal', { target: 'config' })
  const bad = await post(app, '/settings/_api/reveal', { target: '/etc/passwd' })
  assert({
    given: 'a known and an unknown target',
    should: 'open one, refuse the other',
    actual: [ok.status, bad.status, reveals],
    expected: [200, 400, ['config']],
  })
})

test('Writing Voice settings select available configurations and protect the selected custom model', async () => {
  const config: SkyConfig = {
    ...CONFIG,
    ai: {
      ...CONFIG.ai,
      profiles: {
        'my-writer': { provider: 'ollama', model: 'synthetic-writer' },
      },
    },
  }
  const { host, writes, profileDeletes } = hostWith(config)
  const app = await appWith(host)
  const read = async () => (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const initial = await read()
  const good = await post(app, '/settings/_api/set', { key: 'ai.writingVoiceProfile', value: 'my-writer' })
  const bad = await post(app, '/settings/_api/set', { key: 'ai.writingVoiceProfile', value: 'missing' })
  const inherited = await post(app, '/settings/_api/set', { key: 'ai.writingVoiceProfile', value: '__proto__' })
  config.ai.writingVoiceProfile = 'my-writer'
  const selected = await read()
  const blocked = await app.request('/settings/_api/profile/my-writer', { method: 'DELETE' })
  config.ai.writingVoiceProfile = 'default-opus-5.5'
  const removed = await app.request('/settings/_api/profile/my-writer', { method: 'DELETE' })
  assert({
    given: 'a custom configuration selected for the writing agent',
    should: 'list it, validate selection, reflect the saved choice, and require another selection before deletion',
    actual: [
      initial.writingVoice.profile,
      initial.writingVoice.choices.map(({ value }) => value),
      good.status,
      bad.status,
      inherited.status,
      writes,
      selected.writingVoice.profile,
      blocked.status,
      removed.status,
      profileDeletes,
    ],
    expected: [
      'default-fable-5.2-high',
      ['default-opus-5.5', 'my-writer'],
      200,
      400,
      400,
      [['ai.writingVoiceProfile', 'my-writer']],
      'my-writer',
      409,
      200,
      ['my-writer'],
    ],
  })
})

test('Writing Voice settings show a choice saved on a retired built-in as its replacement', async () => {
  const saved = (profiles: NonNullable<SkyConfig['ai']['profiles']>) =>
    ({ ...CONFIG, ai: { ...CONFIG.ai, writingVoiceProfile: 'default-fable-5.1-high', profiles } }) satisfies SkyConfig
  const selection = async (config: SkyConfig) => {
    const app = await appWith(hostWith(config).host)
    return ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).writingVoice.profile
  }
  assert({
    given:
      'a writing model saved before its built-in was retired, alone and beside the owner’s own configuration of that name',
    should: 'show the replacement as selected, and the owner’s own configuration when one exists',
    actual: [
      await selection(saved({})),
      await selection(saved({ 'default-fable-5.1-high': { provider: 'ollama', model: 'synthetic-writer' } })),
    ],
    expected: ['default-fable-5.2-high', 'default-fable-5.1-high'],
  })
})

test({ name: 'settings route - the page is the shell; without a host the api is not served' }, async () => {
  const { host } = hostWith()
  const app = await appWith(host)
  const page = await app.request('http://localhost/settings')
  const section = await app.request('http://localhost/settings/voice')
  assert({
    given: '/settings and /settings/voice',
    should: 'serve the client shell for both',
    actual: [page.status, (await page.text()).includes('id="root"'), section.status],
    expected: [200, true, 200],
  })

  const bare = await appWith()
  const api = await bare.request('http://localhost/settings/_api/settings')
  assert({
    given: 'no settings host',
    should: '404 the api',
    actual: api.status,
    expected: 404,
  })
})

test({ name: 'settings route - configurations list yours first, roles attached' }, async () => {
  const withOwn = hostWith({
    ...CONFIG,
    ai: {
      ...CONFIG.ai,
      profiles: {
        scout: { provider: 'ollama', model: 'llama3', baseUrl: 'http://localhost:11434' },
        'default-opus-5.5': { provider: 'openai', model: 'gpt-5.5' },
      },
    },
  })
  const app = await appWith(withOwn.host)
  const data = (await (await app.request('http://localhost/settings/_api/settings')).json()) as SettingsData

  assert({
    given: 'a config with two profiles of its own, one shadowing a built-in',
    should: 'list yours first — the shadow marked — then the built-in with its roles',
    actual: data.profiles,
    expected: [
      {
        name: 'scout',
        builtin: false,
        provider: 'ollama',
        model: 'llama3',
        baseUrl: 'http://localhost:11434',
        roles: [],
      },
      {
        name: 'default-opus-5.5',
        builtin: false,
        provider: 'openai',
        model: 'gpt-5.5',
        roles: ['Reasoning'],
        overrides: true,
      },
      {
        name: 'default-opus-5.5',
        builtin: true,
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        options: { effort: 'xhigh' },
        roles: ['Reasoning'],
      },
    ],
  })
  assert({
    given: 'the payload',
    should: 'carry the providers a form may offer',
    actual: data.providers,
    expected: ['anthropic', 'openai', 'ollama', 'lm-studio'],
  })
})

test({ name: 'settings route - defining a configuration validates, then writes' }, async () => {
  const { host, profileWrites } = hostWith()
  const app = await appWith(host)

  const good = await post(app, '/settings/_api/profile', {
    name: 'scout',
    provider: 'ollama',
    model: ' llama3 ',
    baseUrl: 'http://localhost:11434',
    options: { temperature: 0.2 },
  })
  assert({
    given: 'a valid definition',
    should: 'write it, model trimmed',
    actual: [good.status, profileWrites],
    expected: [
      200,
      [
        [
          'scout',
          { provider: 'ollama', model: 'llama3', baseUrl: 'http://localhost:11434', options: { temperature: 0.2 } },
        ],
      ],
    ],
  })

  const badName = await post(app, '/settings/_api/profile', { name: 'my profile', provider: 'ollama', model: 'x' })
  const badProvider = await post(app, '/settings/_api/profile', { name: 'a', provider: 'aws', model: 'x' })
  const noModel = await post(app, '/settings/_api/profile', { name: 'a', provider: 'ollama', model: '  ' })
  const badOptions = await post(app, '/settings/_api/profile', {
    name: 'a',
    provider: 'ollama',
    model: 'x',
    options: [1],
  })
  assert({
    given: 'a spaced name, an unknown provider, a blank model, options as an array',
    should: 'refuse each with 400 and write nothing more',
    actual: [badName.status, badProvider.status, noModel.status, badOptions.status, profileWrites.length],
    expected: [400, 400, 400, 400, 1],
  })
})

test({ name: 'settings route - deleting removes yours and refuses the built-ins' }, async () => {
  const withOwn = hostWith({
    ...CONFIG,
    ai: { ...CONFIG.ai, profiles: { scout: { provider: 'ollama', model: 'llama3' } } },
  })
  const app = await appWith(withOwn.host)

  const del = (name: string) => app.request(`http://localhost/settings/_api/profile/${name}`, { method: 'DELETE' })
  const gone = await del('scout')
  const builtin = await del('default-opus-5.5')
  const unknown = await del('nope')
  assert({
    given: 'a delete of yours, a built-in, and an unknown name',
    should: 'remove the first, refuse the others',
    actual: [gone.status, builtin.status, unknown.status, withOwn.profileDeletes],
    expected: [200, 400, 404, ['scout']],
  })
})

test({ name: 'settings route - connections ride along when the host has a keychain' }, async () => {
  const { host } = hostWith()
  const bare = await appWith(host)
  const missing = await bare.request('http://localhost/settings/_api/connections')

  const secrets = new TestSecretsProvider({ 'notion/main': createSecret('ntn-secret') })
  const app = await appWith({
    ...host,
    connections: {
      secrets,
      providers: () => [],
      google: {
        connect: () => Promise.resolve(null),
        connection: () => null,
        setup: { start: () => null, state: () => null, continue: () => false, cancel: () => false },
      },
      slack: {
        status: () => Promise.resolve({ installed: false }),
        reconnect: () => Promise.resolve({ installed: false }),
      },
      beeper: {
        status: () => Promise.resolve({ running: false, connected: false, accounts: [], held: [] }),
        connect: () => Promise.resolve(null),
        connection: () => null,
        token: () => Promise.resolve({ ok: false, message: 'no Beeper here' }),
        disconnect: () => Promise.resolve(),
        rule: () => Promise.resolve(false),
        preview: () => Promise.resolve(null),
        check: () => Promise.resolve({ ran: false, reason: 'no Beeper here' }),
        keep: () => Promise.resolve(false),
        open: () => Promise.resolve(null),
      },
      typesafe: {
        status: () => Promise.resolve({ connected: false, models: [] }),
        key: () => Promise.resolve({ ok: false, message: 'no TypeSafe here' }),
        disconnect: () => Promise.resolve(),
      },
    },
  })
  const response = await app.request('http://localhost/settings/_api/connections')
  const text = await response.text()
  assert({
    given: 'a settings host without, then with, a connections host',
    should: '404 the first and answer the second with names only',
    actual: [
      missing.status,
      response.status,
      (JSON.parse(text) as { secrets: unknown }).secrets,
      text.includes('ntn-secret'),
    ],
    expected: [404, 200, [{ category: 'notion', name: 'main', type: 'secret', label: 'notion', sub: 'Secret' }], false],
  })
})

test({ name: 'choiceLabel - a labeled profile shows its label, and its unlabeled twin keeps the bare name' }, () => {
  const all = {
    'default-gpt-6.1-sol': { provider: 'openai', model: 'gpt-6.1-sol', options: { reasoningEffort: 'high' } },
    'default-gpt-6.1-sol-ultrafast': {
      provider: 'openai',
      model: 'gpt-6.1-sol',
      label: 'GPT 6.1 Sol (Ultrafast)',
      options: { reasoningEffort: 'high', serviceTier: 'ultrafast' },
    },
  } as unknown as Parameters<typeof choiceLabel>[1]
  assert({
    given: 'Sol twice at the same effort, once with a label',
    should: 'show the label, and leave the other with the model name alone',
    actual: Object.keys(all).map((name) => choiceLabel(name, all)),
    expected: ['GPT 6.1 Sol', 'GPT 6.1 Sol (Ultrafast)'],
  })
})

test({ name: 'choiceLabel - two profiles on one model carry their effort; a lone one keeps the bare name' }, () => {
  const all = {
    'default-fable-5.2': {
      provider: 'anthropic',
      model: 'claude-fable-5-2',
      options: { effort: 'xhigh', thinking: { type: 'adaptive' } },
    },
    'default-fable-5.2-high': {
      provider: 'anthropic',
      model: 'claude-fable-5-2',
      options: { effort: 'high', thinking: { type: 'adaptive' } },
    },
    'default-opus-5.5': { provider: 'anthropic', model: 'claude-opus-5-5', options: { effort: 'xhigh' } },
    'default-gpt-5.5': { provider: 'openai', model: 'gpt-5.5', options: { reasoningEffort: 'xhigh' } },
    mine: { provider: 'openai', model: 'gpt-5.5' },
  } as unknown as Parameters<typeof choiceLabel>[1]
  assert({
    given: 'a catalog where Fable 5.2 appears twice, once at each effort, and Opus 5.5 once',
    should: 'tell the twins apart by effort and leave the lone model bare',
    actual: Object.keys(all).map((name) => choiceLabel(name, all)),
    expected: [
      'Claude Fable 5.2 · xhigh',
      'Claude Fable 5.2 · high',
      'Claude Opus 5.5',
      'GPT 5.5 · xhigh',
      'GPT 5.5 · mine',
    ],
  })
})

test({ name: 'settings route - the Experimental switch is read as a value and written as one' }, async () => {
  const config = structuredClone(CONFIG)
  config.experimental.contextPreflight = true
  const { host } = hostWith(config)
  const written: Array<[string, string]> = []
  host.write = async (key, value) => {
    written.push([key, value])
  }
  const app = await appWith(host)
  const data = (await (await app.request('/settings/_api/settings')).json()) as SettingsData
  const off = await post(app, '/settings/_api/set', { key: 'experimental.contextPreflight', value: 'false' })
  const on = await post(app, '/settings/_api/set', { key: 'experimental.contextPreflight', value: 'true' })
  const maybe = await post(app, '/settings/_api/set', { key: 'experimental.contextPreflight', value: 'maybe' })
  assert({
    given: 'the preflight switch on in the file, then off, on, and a word that is neither',
    should: 'report it on, accept the two words, refuse the third, and hand the host the words to keep as values',
    actual: [data.experimental, off.status, on.status, maybe.status, written],
    expected: [
      { contextPreflight: true, outbox: false, jevBrowser: false },
      200,
      200,
      400,
      [
        ['experimental.contextPreflight', 'false'],
        ['experimental.contextPreflight', 'true'],
      ],
    ],
  })
})

test('settings route - Outbox defaults off and changes independently of notebook preflight', async () => {
  const config = structuredClone(CONFIG)
  config.experimental.contextPreflight = true
  const { host } = hostWith(config)
  const written: Array<[SettableKey, string]> = []
  host.write = async (key, value) => {
    written.push([key, value])
    if (key === 'experimental.outbox') config.experimental.outbox = value === 'true'
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).experimental
  const initial = await read()
  const on = await post(app, '/settings/_api/set', { key: 'experimental.outbox', value: 'true' })
  const enabled = await read()
  const invalid = await post(app, '/settings/_api/set', { key: 'experimental.outbox', value: 'yes' })
  const malformed = await post(app, '/settings/_api/set', { key: 'experimental.outbox', value: true })
  const off = await post(app, '/settings/_api/set', { key: 'experimental.outbox', value: 'false' })
  assert({
    given: 'a missing Outbox preference with preflight enabled, then valid and invalid switch changes',
    should: 'remain off until enabled, persist through the boolean settings path, and retain the independent flag',
    actual: [
      initial,
      on.status,
      enabled,
      invalid.status,
      malformed.status,
      off.status,
      await read(),
      BOOLEAN_KEYS.has('experimental.outbox'),
      written,
    ],
    expected: [
      { contextPreflight: true, outbox: false, jevBrowser: false },
      200,
      { contextPreflight: true, outbox: true, jevBrowser: false },
      400,
      400,
      200,
      { contextPreflight: true, outbox: false, jevBrowser: false },
      true,
      [
        ['experimental.outbox', 'true'],
        ['experimental.outbox', 'false'],
      ],
    ],
  })
})

test('day review idle preference validates hours and takes effect in the next settings read', async () => {
  const config = structuredClone(CONFIG)
  const { host } = hostWith(config)
  host.write = async (key, value) => {
    const base = {
      idleHours: 5,
      autoRefreshSummaries: false,
      autoCloseDays: false,
      autoCloseAfterDays: 2,
      meetingExpireDays: 0,
      multiDayCatchUp: false,
      ...config.dayReview,
    }
    if (key === 'dayReview.idleHours') config.dayReview = { ...base, idleHours: Number(value) }
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).dayReview
  const before = await read()
  const statuses: number[] = []
  for (const value of ['2.5', '-1', '25', 'NaN', '', '0'])
    statuses.push((await post(app, '/settings/_api/set', { key: 'dayReview.idleHours', value })).status)
  assert({
    given: 'an idle duration, malformed values, then Off',
    should: 'validate and read the saved setting live',
    actual: [before?.idleHours, statuses, (await read())?.idleHours],
    expected: [5, [200, 400, 400, 400, 400, 200], 0],
  })
})

test('day review recovery settings default to disabled, validate strictly, and persist live', async () => {
  const config = structuredClone(CONFIG)
  const { host } = hostWith(config)
  host.write = async (key, value) => {
    const base = {
      idleHours: 5,
      autoRefreshSummaries: false,
      autoCloseDays: false,
      autoCloseAfterDays: 2,
      meetingExpireDays: 0,
      multiDayCatchUp: false,
      ...config.dayReview,
    }
    if (key === 'dayReview.autoRefreshSummaries') config.dayReview = { ...base, autoRefreshSummaries: value === 'true' }
    if (key === 'dayReview.autoCloseDays') config.dayReview = { ...base, autoCloseDays: value === 'true' }
    if (key === 'dayReview.autoCloseAfterDays') config.dayReview = { ...base, autoCloseAfterDays: Number(value) }
    if (key === 'dayReview.meetingExpireDays') config.dayReview = { ...base, meetingExpireDays: Number(value) }
    if (key === 'dayReview.multiDayCatchUp') config.dayReview = { ...base, multiDayCatchUp: value === 'true' }
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).dayReview
  const before = await read()
  const statuses: number[] = []
  for (const [key, value] of [
    ['dayReview.autoRefreshSummaries', 'true'],
    ['dayReview.autoRefreshSummaries', 'yes'],
    ['dayReview.autoCloseDays', 'true'],
    ['dayReview.autoCloseAfterDays', '0'],
    ['dayReview.autoCloseAfterDays', '31'],
    ['dayReview.autoCloseAfterDays', '3'],
    ['dayReview.meetingExpireDays', '-1'],
    ['dayReview.meetingExpireDays', '7'],
    ['dayReview.multiDayCatchUp', 'true'],
  ]) {
    statuses.push((await post(app, '/settings/_api/set', { key, value })).status)
  }
  assert({
    given: 'defaults followed by valid and invalid recovery setting updates',
    should: 'default everything to disabled, reject invalid inputs, and return updated values live',
    actual: [before, statuses, await read()],
    expected: [
      {
        idleHours: 5,
        autoRefreshSummaries: false,
        autoCloseDays: false,
        autoCloseAfterDays: 2,
        meetingExpireDays: 0,
        multiDayCatchUp: false,
      },
      [200, 400, 200, 400, 400, 200, 400, 200, 200],
      {
        idleHours: 5,
        autoRefreshSummaries: true,
        autoCloseDays: true,
        autoCloseAfterDays: 3,
        meetingExpireDays: 7,
        multiDayCatchUp: true,
      },
    ],
  })
})

test('reminders settings validate autoRollover and expireDays and read live', async () => {
  const config = structuredClone(CONFIG)
  const { host } = hostWith(config)
  host.write = async (key, value) => {
    config.reminders = { autoRollover: true, expireDays: 3, ...config.reminders }
    if (key === 'reminders.autoRollover') config.reminders.autoRollover = value === 'true'
    if (key === 'reminders.expireDays') config.reminders.expireDays = Number(value)
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).reminders
  const before = await read()
  const statuses: number[] = []
  for (const [key, value] of [
    ['reminders.autoRollover', 'false'],
    ['reminders.autoRollover', 'maybe'],
    ['reminders.expireDays', '5'],
    ['reminders.expireDays', '-1'],
    ['reminders.expireDays', '2.5'],
    ['reminders.expireDays', '366'],
    ['reminders.expireDays', ''],
    ['reminders.expireDays', '0'],
  ]) {
    statuses.push((await post(app, '/settings/_api/set', { key, value })).status)
  }
  assert({
    given: 'valid and invalid reminders rollover and expiry updates',
    should: 'validate strictly and expose the saved values live',
    actual: [before, statuses, await read()],
    expected: [
      { autoRollover: true, expireDays: 3 },
      [200, 400, 200, 400, 400, 400, 400, 200],
      { autoRollover: false, expireDays: 0 },
    ],
  })
})

test('decisions settings expose TypeSafe and SubQ choices, report key presence only, and allow switching presets', async () => {
  const config = structuredClone(CONFIG)
  const { host } = hostWith(config)
  let hasTypeSafeKey = false
  let hasSubQKey = false
  host.hasProviderKey = async (provider) =>
    (provider === 'typesafe' && hasTypeSafeKey) || (provider === 'subq' && hasSubQKey)
  host.write = async (key, value) => {
    if (key === 'ai.decisionRoles.default') config.ai.decisionRoles = { ...config.ai.decisionRoles, default: value }
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).decisions
  const before = await read()
  hasTypeSafeKey = true
  hasSubQKey = true
  const afterKeys = await read()
  const switched = await post(app, '/settings/_api/set', {
    key: 'ai.decisionRoles.default',
    value: 'default-subq-snap',
  })
  const afterSwitch = await read()
  const refusedUnknown = await post(app, '/settings/_api/set', { key: 'ai.decisions.provider', value: 'openai' })
  const refusedLanguagePreset = await post(app, '/settings/_api/set', {
    key: 'ai.decisionRoles.default',
    value: 'default-opus-5.5',
  })
  assert({
    given: 'the decisions section before and after storing keys, switching to SubQ Snap, and sending invalid writes',
    should: 'list both built-in decision presets, switch ai.decisionRoles.default, and refuse invalid keys or presets',
    actual: [before, afterKeys, switched.status, afterSwitch, refusedUnknown.status, refusedLanguagePreset.status],
    expected: [
      {
        profile: 'default-typesafe-jev',
        provider: 'typesafe',
        providerLabel: 'TypeSafe Jev',
        model: JEV_MODEL,
        locked: false,
        configured: false,
        choices: [
          {
            profile: 'default-typesafe-jev',
            provider: 'typesafe',
            providerLabel: 'TypeSafe Jev',
            model: JEV_MODEL,
            configured: false,
          },
          {
            profile: 'default-subq-snap',
            provider: 'subq',
            providerLabel: 'SubQ Snap',
            model: SUBQ_SNAP_MODEL,
            configured: false,
          },
        ],
      },
      {
        profile: 'default-typesafe-jev',
        provider: 'typesafe',
        providerLabel: 'TypeSafe Jev',
        model: JEV_MODEL,
        locked: false,
        configured: true,
        choices: [
          {
            profile: 'default-typesafe-jev',
            provider: 'typesafe',
            providerLabel: 'TypeSafe Jev',
            model: JEV_MODEL,
            configured: true,
          },
          {
            profile: 'default-subq-snap',
            provider: 'subq',
            providerLabel: 'SubQ Snap',
            model: SUBQ_SNAP_MODEL,
            configured: true,
          },
        ],
      },
      200,
      {
        profile: 'default-subq-snap',
        provider: 'subq',
        providerLabel: 'SubQ Snap',
        model: SUBQ_SNAP_MODEL,
        locked: false,
        configured: true,
        choices: [
          {
            profile: 'default-typesafe-jev',
            provider: 'typesafe',
            providerLabel: 'TypeSafe Jev',
            model: JEV_MODEL,
            configured: true,
          },
          {
            profile: 'default-subq-snap',
            provider: 'subq',
            providerLabel: 'SubQ Snap',
            model: SUBQ_SNAP_MODEL,
            configured: true,
          },
        ],
      },
      400,
      400,
    ],
  })
})

test('proofread switches are saved as true or false and read back live', async () => {
  const config = structuredClone(CONFIG)
  const { host } = hostWith(config)
  host.write = async (key, value) => {
    config.proofread = { spelling: true, grammar: true, ...config.proofread }
    if (key === 'proofread.spelling') config.proofread.spelling = value === 'true'
    if (key === 'proofread.grammar') config.proofread.grammar = value === 'true'
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).proofread
  const before = await read()
  const statuses: number[] = []
  for (const [key, value] of [
    ['proofread.grammar', 'false'],
    ['proofread.spelling', 'maybe'],
    ['proofread.spelling', 'false'],
    ['proofread.grammar', 'true'],
  ]) {
    statuses.push((await post(app, '/settings/_api/set', { key, value })).status)
  }
  assert({
    given: 'the spelling and grammar switches flipped, once with a value that is neither on nor off',
    should: 'start with both on, refuse the bad value, and show the saved switches',
    actual: [before, statuses, await read()],
    expected: [{ spelling: true, grammar: true }, [200, 400, 200, 200], { spelling: false, grammar: true }],
  })
})

test('podcast host voices save valid female and male selections and serve WAV voice and pair samples', async () => {
  const config = structuredClone(CONFIG)
  const { host, writes } = hostWith(config)
  host.hasProviderKey = async (provider) => provider === 'gemini'
  host.write = async (key, value) => {
    writes.push([key, value])
    config.podcast = { voices: { ...config.podcast?.voices } }
    if (key === 'podcast.voices.A') config.podcast.voices!.A = value as PodcastVoice
    if (key === 'podcast.voices.B') config.podcast.voices!.B = value as PodcastVoice
  }
  const wav = writeWav({ bytes: new Uint8Array([0, 1, 2, 3]), rate: 24000 })
  const sampled: PodcastSampleRequest[] = []
  host.podcastSample = async (request) => {
    sampled.push(request)
    return wav
  }
  const app = await appWith(host)
  const read = async () => ((await (await app.request('/settings/_api/settings')).json()) as SettingsData).podcast
  const before = await read()
  const savedA = await post(app, '/settings/_api/set', { key: 'podcast.voices.A', value: 'Kore' })
  const savedB = await post(app, '/settings/_api/set', { key: 'podcast.voices.B', value: 'Puck' })
  const invalid = await post(app, '/settings/_api/set', { key: 'podcast.voices.A', value: 'NotAVoice' })
  const after = await read()

  const femaleSample = await post(app, '/settings/_api/podcast/sample', { voice: 'Kore' })
  const maleSample = await post(app, '/settings/_api/podcast/sample', { voice: 'Puck' })
  const pairSample = await post(app, '/settings/_api/podcast/sample', { hostA: 'Kore', hostB: 'Puck' })
  const badVoice = await post(app, '/settings/_api/podcast/sample', { voice: 'NotAVoice' })
  const badBody = await post(app, '/settings/_api/podcast/sample', {})

  host.podcastSample = async () => {
    throw new Error('No Gemini API key.')
  }
  const failedSample = await post(app, '/settings/_api/podcast/sample', { voice: 'Aoede' })

  assert({
    given: 'podcast voice defaults, valid and invalid updates, and single/pair WAV sample requests',
    should:
      'expose female and male voice groups, persist valid host choices, serve WAV bytes, and report errors cleanly',
    actual: [
      before?.configured,
      before?.voices,
      before?.groups.female.length,
      before?.groups.male.length,
      [savedA.status, savedB.status, invalid.status],
      after?.voices,
      writes,
      [femaleSample.status, femaleSample.headers.get('content-type'), (await femaleSample.arrayBuffer()).byteLength],
      [maleSample.status, pairSample.status, badVoice.status, badBody.status],
      [failedSample.status, (await failedSample.json()).message],
      sampled,
    ],
    expected: [
      true,
      { A: 'Aoede', B: 'Zubenelgenubi' },
      14,
      16,
      [200, 200, 400],
      { A: 'Kore', B: 'Puck' },
      [
        ['podcast.voices.A', 'Kore'],
        ['podcast.voices.B', 'Puck'],
      ],
      [200, 'audio/wav', wav.byteLength],
      [200, 200, 400, 400],
      [503, 'No Gemini API key.'],
      [
        { kind: 'voice', voice: 'Kore' },
        { kind: 'voice', voice: 'Puck' },
        { kind: 'pair', voices: { A: 'Kore', B: 'Puck' } },
      ],
    ],
  })
})
