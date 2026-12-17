/**
 * Settings — the app's preferences as a page, one section at a time.
 *
 * Preferences are written back to ~/.sky/config.jsonc (comments preserved)
 * and read fresh on every request. Connections owns account integrations;
 * Browser automation owns password manager setup. Credential values have no
 * read API and stay in their provider, outside configuration.
 *
 * Advanced keeps the earlier configuration view: every key with its
 * value and where it came from — the file, a default, or an environment
 * override. Secrets never pass through here.
 */

import { Hono } from 'hono'
import {
  TRANSCRIPTION_MODELS,
  resolveTranscriptionModel,
  transcriptionModelValue,
  type MacWhisperModels,
  type TranscriptionSettings,
} from '#commands/all/audio/transcript/lib/models.ts'
import type { PodcastSampleRequest } from '#lib/podcast/speak.ts'
import type { Installation } from '#lib/upgrade/state.ts'
import type { WritingDraftStore } from '#lib/writingVoice/drafts.ts'
import { DEFAULT_WRITING_VOICE_PROFILE } from '#lib/writingVoice/model.ts'
import {
  DECISION_PROFILES,
  decisionRoleProfile,
  getAllDecisionProfiles,
  type DecisionProvider,
} from '#shared/ai/decisions.ts'
import { GEMINI_SECRET } from '#shared/ai/llm/geminiProvider.ts'
import { currentProfileName, getTaskAssignments, getToolAssignments, type ModelProfile } from '#shared/ai/models.ts'
import {
  dayReviewConfig,
  ENV_OVERRIDES,
  OPEN_SAVED_TARGETS,
  openSavedIn,
  proofreadConfig,
  remindersConfig,
} from '#shared/config/loader.ts'
import type {
  DayReviewConfig,
  GoogleAccountCategory,
  OpenSavedTarget,
  ProofreadConfig,
  RemindersConfig,
  SkyConfig,
} from '#shared/config/types.ts'
import type { PromptCatalog } from '#shared/prompts/catalog.ts'
import {
  effortLevels,
  isEffort,
  optionsWithEffort,
  presetEffort,
  validateEffort,
  type Effort,
} from '#universal/ai/effort.ts'
import { prettyModel, PROVIDER_LABEL } from '#universal/ai/modelName.ts'
import {
  isPodcastVoice,
  PODCAST_VOICE_GROUPS,
  resolvePodcastVoices,
  type PodcastSettings,
} from '#universal/ai/podcastVoices.ts'
import { PODCAST_MODEL } from '#universal/ai/speech.ts'
import {
  assignmentFor,
  isTaskAssignment,
  SUMMARY_TASKS,
  type TaskAssignment,
  type TaskAssignments,
  type TaskId,
} from '#universal/ai/tasks.ts'
import {
  isDefaultToolAssignment,
  MODEL_TOOLS,
  parseToolAssignment,
  TOOL_ROLES,
  type ModelToolId,
  type ToolAssignment,
  type ToolAssignments,
} from '#universal/ai/toolAssignments.ts'
import { createAboutMeRoutes, type AboutMeHost } from './aboutMe.ts'
import type { BrowserAutomationHost } from './browserAutomation/host.ts'
import { createBrowserAutomationRoutes } from './browserAutomation/routes.ts'
import type { BuildCheck } from './build.ts'
import { type ConnectionsHost, createConnectionsRoutes } from './connections.ts'
import { createPromptRoutes } from './prompts.ts'
import { createUpdateRoutes } from './updates.ts'
import { createWritingVoiceRoutes } from './writingVoice.ts'

// ── The configuration view (the Advanced pane) ──────────────────────

/** What the view is built from — production reads the real file, tests hand in their own. */
export interface ConfigSnapshot {
  /** Where the file lives */
  path: string
  /** The home directory, so paths under it read as ~/… */
  home: string
  /** The configuration as loaded: defaults, the file, and the environment applied */
  config: SkyConfig
  /** The file as written; null when there is none */
  file: { text: string; parsed: Partial<SkyConfig> } | null
  /** The environment the overrides are read from */
  env: NodeJS.ProcessEnv
}

export type ConfigValue = string | number | boolean | string[] | null

export interface ConfigRow {
  /** The key as it reads in the file, dotted: `ai.models.strong` */
  key: string
  /** null when nothing sets the key */
  value: ConfigValue
  /** `file` when the file sets the key, `env` when a variable outranks it, else `default` */
  source: 'file' | 'default' | 'env'
  /** The variable, when the source is the environment */
  via?: string
}

export interface ConfigSection {
  id: string
  title: string
  rows: ConfigRow[]
}

export interface ConfigView {
  /** Where the file lives, home written as ~ */
  path: string
  /** Without the file every value is a default */
  exists: boolean
  version: number
  sections: ConfigSection[]
}

/**
 * The view's sections, in reading order. `keys` are shown even when nothing
 * sets them; `groups` are prefixes whose entries — a bin, a profile — are
 * listed as they come. Anything the file carries beyond these lands in Other.
 */
const SECTIONS: ReadonlyArray<{ id: string; title: string; keys: string[]; groups?: string[] }> = [
  {
    id: 'notebook',
    title: 'Notebook',
    keys: [
      'dir',
      'userDataDir',
      'inputDir',
      'outputDir',
      'codeDir',
      'editor',
      'openSavedIn',
      'categories',
      'nbfs.layout',
    ],
    groups: ['reminders', 'dayReview'],
  },
  {
    id: 'commands',
    title: 'Commands',
    keys: ['commands.dirs', 'commands.day.start'],
    groups: ['bins'],
  },
  {
    id: 'ai',
    title: 'AI',
    keys: [
      'ai.models.strong',
      'ai.models.fast',
      'ai.models.transcription',
      'ai.writingVoiceProfile',
      'podcast.voices.A',
      'podcast.voices.B',
    ],
    groups: [
      'ai.profiles',
      'ai.roles',
      'ai.chatEffort',
      'ai.taskAssignments',
      'ai.toolAssignments',
      'ai.decisionProfiles',
      'ai.decisionRoles',
    ],
  },
  { id: 'web', title: 'Web', keys: ['web.theme', 'web.textSize', 'voice.voice'] },
  { id: 'slack', title: 'Slack', keys: ['slack.workspace'] },
  { id: 'google', title: 'Google', keys: [], groups: ['google.accountCategories'] },
  { id: 'calendar', title: 'Calendar', keys: ['calendar.classifyEvents'] },
  { id: 'service', title: 'Service', keys: ['server.port'] },
]

interface Leaf {
  path: string[]
  value: ConfigValue
}

/** Every scalar and list in the configuration, by its path. Empty objects contribute nothing. */
function leavesOf(value: unknown, path: string[], out: Leaf[]): void {
  if (value === undefined) return
  if (value === null || typeof value !== 'object') {
    out.push({ path, value: value as string | number | boolean | null })
    return
  }
  if (Array.isArray(value)) {
    out.push({ path, value: value.map((item) => (typeof item === 'object' ? JSON.stringify(item) : String(item))) })
    return
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) leavesOf(child, [...path, key], out)
}

function at(value: unknown, path: string[]): unknown {
  let cursor = value
  for (const part of path) {
    if (cursor === null || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return cursor
}

function contractHome(value: string, home: string): string {
  if (!home) return value
  if (value === home) return '~'
  return value.startsWith(`${home}/`) ? `~${value.slice(home.length)}` : value
}

function withHome(value: ConfigValue, home: string): ConfigValue {
  if (typeof value === 'string') return contractHome(value, home)
  if (Array.isArray(value)) return value.map((item) => contractHome(item, home))
  return value
}

function sourceOf(path: string[], snapshot: ConfigSnapshot): Pick<ConfigRow, 'source' | 'via'> {
  const key = path.join('.')
  const override = ENV_OVERRIDES.find((candidate) => candidate.key === key)
  if (override && snapshot.env[override.env]) return { source: 'env', via: override.env }
  if (snapshot.file && at(snapshot.file.parsed, path) !== undefined) return { source: 'file' }
  return { source: 'default' }
}

/** The configuration as the Advanced pane reads it: sections of rows, each row with its provenance. */
export function describeConfig(snapshot: ConfigSnapshot): ConfigView {
  const leaves: Leaf[] = []
  leavesOf(snapshot.config, [], leaves)
  const unplaced = new Map(leaves.map((leaf) => [leaf.path.join('.'), leaf]))
  unplaced.delete('version')

  // The leaf's own path, when there is one: a key segment may hold a dot, an account's email does.
  const row = (key: string, leaf: Leaf | undefined): ConfigRow => ({
    key,
    value: leaf ? withHome(leaf.value, snapshot.home) : null,
    ...sourceOf(leaf?.path ?? key.split('.'), snapshot),
  })

  const sections: ConfigSection[] = []
  for (const spec of SECTIONS) {
    const rows: ConfigRow[] = []
    for (const key of spec.keys) {
      rows.push(row(key, unplaced.get(key)))
      unplaced.delete(key)
    }
    for (const group of spec.groups ?? []) {
      for (const [key, leaf] of unplaced) {
        if (key !== group && !key.startsWith(`${group}.`)) continue
        rows.push(row(key, leaf))
        unplaced.delete(key)
      }
    }
    // A section of groups alone, with nothing in them, has nothing to show.
    if (rows.length > 0) sections.push({ id: spec.id, title: spec.title, rows })
  }
  if (unplaced.size > 0) {
    sections.push({ id: 'other', title: 'Other', rows: [...unplaced].map(([key, leaf]) => row(key, leaf)) })
  }

  return {
    path: contractHome(snapshot.path, snapshot.home),
    exists: snapshot.file !== null,
    version: snapshot.config.version,
    sections,
  }
}

// ── The settings page's data ────────────────────────────────────────

export type Theme = 'system' | 'light' | 'dark'
export type TextSize = 'default' | 'large'
export type RevealTarget = 'dir' | 'userDataDir' | 'config'

export const THEMES: readonly Theme[] = ['system', 'light', 'dark']
export const TEXT_SIZES: readonly TextSize[] = ['default', 'large']
export const REVEAL_TARGETS: readonly RevealTarget[] = ['dir', 'userDataDir', 'config']

/** One model role as the AI pane shows it. */
export interface ModelRow {
  role: string
  /** The role in plain words: Thinking, Quick, … */
  label: string
  /** `Claude Opus 5.5 · Anthropic` */
  value: string
  /** The configuration the role points at, by name */
  profile: string
  /** Only new chats can start with an override of the shared preset. */
  chatEffort?: Effort | null
}

/** One model configuration as the AI pane lists it. */
export interface ProfileRow {
  name: string
  label?: string
  /** Ships with Sky; editing creates a config override. */
  builtin: boolean
  provider: string
  model: string
  baseUrl?: string
  contextWindow?: number
  /** The tuned knobs, as written */
  options?: Record<string, unknown>
  /** The roles pointing at this configuration, in plain words */
  roles: string[]
  /** Tasks pinned directly to this preset. */
  tasks?: string[]
  tools?: string[]
  /** A configuration of yours that takes over a built-in name */
  overrides?: boolean
}

/** What defining a configuration takes. */
export interface ProfileInput {
  provider: string
  model: string
  baseUrl?: string
  contextWindow?: number
  options?: Record<string, unknown>
}

/** One selectable decision preset as Settings presents it. */
export interface DecisionChoice {
  profile: string
  provider: DecisionProvider
  providerLabel: string
  model: string
  configured: boolean
}

/** Decision model settings — resolved from the active decision profile and selectable presets. */
export interface DecisionSettings {
  profile?: string
  provider: DecisionProvider
  providerLabel: string
  model: string
  locked: boolean
  configured: boolean
  choices?: DecisionChoice[]
}

/** Everything the page shows, in one payload. */
export interface SettingsData {
  dayReview?: DayReviewConfig
  reminders?: RemindersConfig
  /** The Spelling & grammar page's two switches */
  proofread?: ProofreadConfig
  decisions?: DecisionSettings
  transcription: TranscriptionSettings
  /** Two-host podcast voice choices and Google Gemini TTS voice catalog */
  podcast?: PodcastSettings
  calendar: { classifyEvents: boolean }
  /** Each Google account's category, by lower-case email; an account not listed files as Professional */
  google?: { accountCategories: Record<string, GoogleAccountCategory> }
  theme: Theme
  textSize: TextSize
  voice: { current: string; groups: Record<'male' | 'female', readonly string[]> }
  models: ModelRow[]
  taskAssignments?: TaskAssignments
  toolAssignments?: ToolAssignments
  /** Every model configuration: yours first, then the built-ins */
  profiles: ProfileRow[]
  writingVoice: { profile: string; choices: Array<{ value: string; label: string }> }
  /** The providers a configuration may name */
  providers: string[]
  /** Notes under the notebook's ai/memory/ */
  memoryNotes: number
  notebook: {
    dir: string
    userDataDir: string
    inputDir: string
    outputDir: string
    editor: string | null
    /** Editor commands present on this machine, the configured one included */
    editors: string[]
    /** Where saved items from email (Sky/Follow) and Slack saved open after capture */
    openSavedIn?: OpenSavedTarget
  }
  about: { version: string | null; date: string | null }
  advanced: ConfigView
  /** The Experimental page's switches */
  experimental: { contextPreflight: boolean; outbox?: boolean; jevBrowser?: boolean }
}

/** The host behind the routes — production reads the machine, tests script it. */
export interface SettingsHost {
  /** Read installed local models only when the MacWhisper pane asks for them. */
  macWhisperModels?: () => Promise<MacWhisperModels>
  /** Synthesize or read a cached WAV sample for one podcast voice or a two-host pair. */
  podcastSample?: (request: PodcastSampleRequest, signal?: AbortSignal) => Promise<Uint8Array>
  /** The file and the configuration read from it, fresh for each request */
  load: () => ConfigSnapshot
  /** The voices Talk offers and the voice preference sessions use now */
  voices: () => SettingsData['voice']
  /** The model roles as the AI pane shows them — read-only rows */
  models: () => ModelRow[]
  /** The built-in configurations as shipped */
  builtinProfiles: () => Array<
    Pick<ProfileRow, 'name' | 'label' | 'provider' | 'model' | 'baseUrl' | 'contextWindow' | 'options'>
  >
  /** The providers a configuration may name */
  providers: () => string[]
  /** Whether a provider's key is saved under Connections — beside one in src/.env; absent in tests that leave it out */
  hasProviderKey?: (provider: string) => Promise<boolean>
  /** Writes ai.profiles.<name> into the file */
  writeProfile: (name: string, profile: ProfileInput) => Promise<void>
  /** Removes ai.profiles.<name> from the file */
  deleteProfile: (name: string) => Promise<void>
  writeTaskAssignment: (id: TaskId, assignment: TaskAssignment | null) => Promise<void>
  writeToolAssignment: (id: ModelToolId, assignment: ToolAssignment | null) => Promise<void>
  /** Editor commands present on this machine */
  editors: () => Promise<string[]>
  /** How many notes ai/memory holds */
  memoryNotes: () => Promise<number>
  /** The build the service runs; nulls when unknowable */
  about: () => Promise<SettingsData['about']>
  checkBuild?: () => Promise<BuildCheck>
  updates?: { install: Installation; headless: boolean }
  /** Publish an assignment and its shared preset edit or chat-only preference atomically. */
  write: (
    key: SettableKey,
    value: string,
    rolePreset?: ProfileInput,
    chat?: { effort?: Effort; inherit: boolean },
  ) => Promise<void>
  /** Writes google.accountCategories.<email> into the file */
  writeAccountCategory: (email: string, category: GoogleAccountCategory) => Promise<void>
  /** Opens a folder, or the config file, on this machine */
  reveal: (target: RevealTarget) => Promise<void>
  /** Account integrations and their compatible setup routes. */
  connections?: ConnectionsHost
  /** Password manager setup only; never credential use or browser control. */
  browserAutomation?: BrowserAutomationHost
  prompts?: PromptCatalog
  writingVoice?: WritingDraftStore
  aboutMe?: AboutMeHost
}

export type SettingsRoutesOptions = SettingsHost

/** The keys the page may write, and where each lives in the file. */
export const SETTABLE_KEYS = {
  'dayReview.idleHours': ['dayReview', 'idleHours'],
  'dayReview.autoRefreshSummaries': ['dayReview', 'autoRefreshSummaries'],
  'dayReview.autoCloseDays': ['dayReview', 'autoCloseDays'],
  'dayReview.autoCloseAfterDays': ['dayReview', 'autoCloseAfterDays'],
  'dayReview.meetingExpireDays': ['dayReview', 'meetingExpireDays'],
  'dayReview.multiDayCatchUp': ['dayReview', 'multiDayCatchUp'],
  'reminders.autoRollover': ['reminders', 'autoRollover'],
  'reminders.expireDays': ['reminders', 'expireDays'],
  'proofread.spelling': ['proofread', 'spelling'],
  'proofread.grammar': ['proofread', 'grammar'],
  'calendar.classifyEvents': ['calendar', 'classifyEvents'],
  'web.theme': ['web', 'theme'],
  'web.textSize': ['web', 'textSize'],
  'voice.voice': ['voice', 'voice'],
  'podcast.voices.A': ['podcast', 'voices', 'A'],
  'podcast.voices.B': ['podcast', 'voices', 'B'],
  'ai.writingVoiceProfile': ['ai', 'writingVoiceProfile'],
  'ai.models.transcription': ['ai', 'models', 'transcription'],
  'ai.roles.chat': ['ai', 'roles', 'chat'],
  'ai.roles.frontier': ['ai', 'roles', 'frontier'],
  'ai.roles.reasoning': ['ai', 'roles', 'reasoning'],
  'ai.roles.fast': ['ai', 'roles', 'fast'],
  'ai.roles.balanced': ['ai', 'roles', 'balanced'],
  'ai.roles.vision': ['ai', 'roles', 'vision'],
  'ai.decisionRoles.default': ['ai', 'decisionRoles', 'default'],
  editor: ['editor'],
  openSavedIn: ['openSavedIn'],
  'experimental.contextPreflight': ['experimental', 'contextPreflight'],
  'experimental.outbox': ['experimental', 'outbox'],
  'experimental.jevBrowser': ['experimental', 'jevBrowser'],
  'slack.forYou.dms': ['slack', 'forYou', 'dms'],
  'slack.forYou.mentions': ['slack', 'forYou', 'mentions'],
  'slack.forYou.own': ['slack', 'forYou', 'own'],
} as const

export type SettableKey = keyof typeof SETTABLE_KEYS

/** Keys written as true/false, not text — the page sends the words, the file keeps the value. */
export const BOOLEAN_KEYS: ReadonlySet<SettableKey> = new Set<SettableKey>([
  'dayReview.autoRefreshSummaries',
  'dayReview.autoCloseDays',
  'dayReview.multiDayCatchUp',
  'reminders.autoRollover',
  'proofread.spelling',
  'proofread.grammar',
  'calendar.classifyEvents',
  'experimental.contextPreflight',
  'experimental.outbox',
  'experimental.jevBrowser',
  'slack.forYou.dms',
  'slack.forYou.mentions',
  'slack.forYou.own',
])

/** Keys written as JSON numbers rather than text. */
export const NUMBER_KEYS: ReadonlySet<SettableKey> = new Set<SettableKey>([
  'dayReview.idleHours',
  'dayReview.autoCloseAfterDays',
  'dayReview.meetingExpireDays',
  'reminders.expireDays',
])

/** The valid values for one settable key, against the live host. null = fine. */
async function refuse(host: SettingsHost, key: SettableKey, value: string): Promise<string | null> {
  switch (key) {
    case 'dayReview.idleHours':
      return value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 24
        ? null
        : 'Choose an idle period from 0 to 24 hours. Zero turns the automatic review off.'
    case 'dayReview.autoCloseAfterDays':
      return value.trim() !== '' && Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 30
        ? null
        : 'Choose a whole number of days from 1 to 30.'
    case 'dayReview.meetingExpireDays':
      return value.trim() !== '' && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 365
        ? null
        : 'Choose a whole number of days from 0 to 365. Zero turns meeting expiry off.'
    case 'reminders.expireDays':
      return value.trim() !== '' && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 365
        ? null
        : 'Choose a whole number of days from 0 to 365. Zero turns automatic expiry off.'
    case 'ai.models.transcription': {
      if (TRANSCRIPTION_MODELS.some((model) => model.value === value)) return null
      try {
        const selected = resolveTranscriptionModel(value)
        if (selected.provider === 'macwhisper') {
          const catalog = await host.macWhisperModels?.()
          if (catalog?.models.some((model) => model.id === selected.model)) return null
          return catalog?.error ?? 'Choose an installed MacWhisper model. Refresh the models after downloading one.'
        }
      } catch {
        return 'Choose OpenAI, Mistral, or an installed MacWhisper model.'
      }
      return 'Choose OpenAI, Mistral, or an installed MacWhisper model.'
    }
    case 'web.theme':
      return (THEMES as readonly string[]).includes(value) ? null : `theme must be one of ${THEMES.join(', ')}`
    case 'web.textSize':
      return (TEXT_SIZES as readonly string[]).includes(value)
        ? null
        : `text size must be one of ${TEXT_SIZES.join(', ')}`
    case 'voice.voice': {
      const { groups } = host.voices()
      return [...groups.male, ...groups.female].includes(value) ? null : `no such voice: ${value}`
    }
    case 'podcast.voices.A':
    case 'podcast.voices.B':
      return isPodcastVoice(value) ? null : `Unknown podcast voice: ${value}`
    case 'editor': {
      const editors = await host.editors()
      return editors.includes(value) ? null : `no such editor on this machine: ${value}`
    }
    case 'openSavedIn':
      return (OPEN_SAVED_TARGETS as readonly string[]).includes(value)
        ? null
        : `openSavedIn must be one of ${OPEN_SAVED_TARGETS.join(', ')}`
    case 'ai.writingVoiceProfile':
    case 'ai.roles.chat':
    case 'ai.roles.frontier':
    case 'ai.roles.reasoning':
    case 'ai.roles.fast':
    case 'ai.roles.balanced':
    case 'ai.roles.vision':
      return writingVoiceSettings(host, host.load().config).choices.some((choice) => choice.value === value)
        ? null
        : 'Choose an available preset.'
    case 'ai.decisionRoles.default':
      return Object.hasOwn(getAllDecisionProfiles(host.load().config.ai), value)
        ? null
        : 'Choose an available decision preset.'
    case 'dayReview.autoRefreshSummaries':
    case 'dayReview.autoCloseDays':
    case 'dayReview.multiDayCatchUp':
    case 'reminders.autoRollover':
    case 'proofread.spelling':
    case 'proofread.grammar':
    case 'experimental.contextPreflight':
    case 'experimental.outbox':
    case 'experimental.jevBrowser':
    case 'calendar.classifyEvents':
    case 'slack.forYou.dms':
    case 'slack.forYou.mentions':
    case 'slack.forYou.own':
      return value === 'true' || value === 'false' ? null : 'on is true, off is false'
  }
}

async function settingsData(host: SettingsHost): Promise<SettingsData> {
  const snapshot = host.load()
  const { config, home } = snapshot
  const [editors, memoryNotes, about] = await Promise.all([host.editors(), host.memoryNotes(), host.about()])
  const decisionProfiles = getAllDecisionProfiles(config.ai)
  const decisionProfileName = decisionRoleProfile('default', config.ai)
  const decisionProfile = decisionProfiles[decisionProfileName] ?? DECISION_PROFILES['default-typesafe-jev']
  const decisionProviders = [...new Set(Object.values(decisionProfiles).map((profile) => profile.provider))]
  const configuredDecisionProvider = new Map<DecisionProvider, boolean>(
    await Promise.all(
      decisionProviders.map(async (provider) => [provider, (await host.hasProviderKey?.(provider)) === true] as const),
    ),
  )
  const decisionChoices: DecisionChoice[] = Object.entries(decisionProfiles).map(([profile, def]) => ({
    profile,
    provider: def.provider,
    providerLabel: def.label ?? def.model,
    model: def.model,
    configured: configuredDecisionProvider.get(def.provider) === true,
  }))
  const geminiConfigured = Boolean(snapshot.env[GEMINI_SECRET.env]) || (await host.hasProviderKey?.('gemini')) === true
  return {
    theme: config.web.theme ?? 'system',
    dayReview: dayReviewConfig(config),
    reminders: remindersConfig(config),
    proofread: proofreadConfig(config),
    decisions: {
      profile: decisionProfileName,
      provider: decisionProfile.provider,
      providerLabel: decisionProfile.label ?? decisionProfile.model,
      model: decisionProfile.model,
      locked: decisionChoices.length <= 1,
      configured: configuredDecisionProvider.get(decisionProfile.provider) === true,
      choices: decisionChoices,
    },
    transcription: {
      value: transcriptionModelValue(config.ai.models.transcription),
      choices: await Promise.all(
        TRANSCRIPTION_MODELS.map(async (model) => ({
          ...model,
          configured: model.apiKeyEnv
            ? Boolean(snapshot.env[model.apiKeyEnv]) || (await host.hasProviderKey?.(model.provider)) === true
            : false,
        })),
      ),
    },
    podcast: {
      model: PODCAST_MODEL,
      configured: geminiConfigured,
      voices: resolvePodcastVoices(config.podcast?.voices),
      groups: PODCAST_VOICE_GROUPS,
    },
    calendar: { classifyEvents: config.calendar?.classifyEvents === true },
    google: { accountCategories: { ...config.google?.accountCategories } },
    textSize: config.web.textSize ?? 'default',
    voice: host.voices(),
    models: modelRows(host, config),
    taskAssignments: getTaskAssignments(config.ai),
    toolAssignments: getToolAssignments(config.ai),
    profiles: profileRows(host, config),
    writingVoice: writingVoiceSettings(host, config),
    providers: host.providers(),
    memoryNotes,
    notebook: {
      dir: contractHome(config.dir, home),
      userDataDir: contractHome(config.userDataDir, home),
      inputDir: contractHome(config.inputDir, home),
      outputDir: contractHome(config.outputDir, home),
      editor: config.editor ?? null,
      editors,
      openSavedIn: openSavedIn(config),
    },
    about,
    advanced: describeConfig(snapshot),
    experimental: {
      contextPreflight: config.experimental.contextPreflight === true,
      outbox: config.experimental.outbox === true,
      jevBrowser: config.experimental.jevBrowser === true,
    },
  }
}

export function createSettingsRoutes(options: SettingsRoutesOptions): Hono {
  const app = new Hono()

  app.get('/transcription/macwhisper', async (c) => {
    try {
      const catalog = await options.macWhisperModels?.()
      return c.json(
        catalog ?? { available: false, models: [], error: 'MacWhisper is not available on this Sky service.' },
      )
    } catch (error) {
      return c.json(
        { available: false, models: [], error: error instanceof Error ? error.message : String(error) },
        503,
      )
    }
  })

  app.post('/podcast/sample', async (c) => {
    if (!options.podcastSample) {
      return c.json({ message: 'Podcast voice samples are unavailable on this service.' }, 503)
    }
    const body = (await c.req.json().catch(() => null)) as {
      voice?: unknown
      hostA?: unknown
      hostB?: unknown
    } | null
    let request: PodcastSampleRequest
    if (typeof body?.voice === 'string') {
      if (!isPodcastVoice(body.voice)) return c.json({ message: `Unknown podcast voice: ${body.voice}` }, 400)
      request = { kind: 'voice', voice: body.voice }
    } else if (typeof body?.hostA === 'string' && typeof body?.hostB === 'string') {
      if (!isPodcastVoice(body.hostA) || !isPodcastVoice(body.hostB)) {
        return c.json({ message: 'Choose valid voices for Host A and Host B.' }, 400)
      }
      request = { kind: 'pair', voices: { A: body.hostA, B: body.hostB } }
    } else {
      return c.json({ message: 'Expected { voice } or { hostA, hostB }.' }, 400)
    }
    try {
      const wav = await options.podcastSample(request, c.req.raw.signal)
      return c.body(new Uint8Array(wav), 200, {
        'content-type': 'audio/wav',
        'cache-control': 'private, max-age=3600',
      })
    } catch (error) {
      if (c.req.raw.signal.aborted) return new Response(null, { status: 499 })
      return c.json({ message: error instanceof Error ? error.message : String(error) }, 503)
    }
  })

  // Integration keys and browser password manager setup have separate hosts.
  if (options.connections) app.route('/connections', createConnectionsRoutes(options.connections))
  if (options.browserAutomation)
    app.route('/browser-automation', createBrowserAutomationRoutes(options.browserAutomation))
  // Retire the entire inventory API, including read/OTP and generic provider writes.
  app.all('/credentials', (c) => c.json({ message: 'The credential inventory API has been removed.' }, 410))
  app.all('/credentials/*', (c) => c.json({ message: 'The credential inventory API has been removed.' }, 410))
  if (options.aboutMe) app.route('/about-me', createAboutMeRoutes(options.aboutMe))
  if (options.prompts) app.route('/prompts', createPromptRoutes(options.prompts))
  if (options.writingVoice) app.route('/writing-voice', createWritingVoiceRoutes(options.writingVoice))

  // Everything the page shows, read afresh per request.
  app.get('/settings', async (c) => {
    try {
      return c.json(await settingsData(options))
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  if (options.updates) app.route('/updates', createUpdateRoutes(options.updates.install, options.updates.headless))
  app.post('/build', async (c) => {
    if (!options.checkBuild) return c.json({ message: 'Build checks are unavailable on this service.' }, 503)
    return c.json(await options.checkBuild())
  })

  app.put('/tasks/:id', async (c) => {
    const task = SUMMARY_TASKS.find((entry) => entry.id === c.req.param('id'))
    if (!task) return c.json({ message: 'Choose a task from Models → By task.' }, 404)
    const choice: unknown = await c.req.json().catch(() => undefined)
    if (!isTaskAssignment(choice)) return c.json({ message: 'Choose a model role or a specific language preset.' }, 400)
    if (
      choice.kind === 'preset' &&
      !writingVoiceSettings(options, options.load().config).choices.some((p) => p.value === choice.value)
    )
      return c.json({ message: 'This language preset is unavailable. Choose one from the preset library.' }, 409)
    try {
      const assignment: TaskAssignment | null =
        choice.kind === 'preset'
          ? { kind: 'preset', value: choice.value }
          : choice.value === task.role
            ? null
            : { kind: 'role', value: choice.value }
      await options.writeTaskAssignment(task.id, assignment)
      return c.json({ ok: true })
    } catch (error) {
      return c.json({ message: error instanceof Error ? error.message : String(error) }, 500)
    }
  })

  app.put('/tools/:id', async (c) => {
    const tool = MODEL_TOOLS.find((entry) => entry.id === c.req.param('id'))
    if (!tool) return c.json({ message: 'Choose a tool from Models → By tool.' }, 404)
    const choice = parseToolAssignment(await c.req.json().catch(() => undefined))
    if (!choice)
      return c.json(
        { message: 'Use the chat model, follow a model role, or choose a custom preset and supported effort.' },
        400,
      )
    if (choice.kind === 'preset') {
      const profiles = availableLanguageProfiles(options, settingsProfiles(options, options.load().config))
      if (!Object.hasOwn(profiles, choice.value))
        return c.json({ message: 'This language preset is unavailable. Choose one from the preset library.' }, 409)
      if (choice.effort) {
        try {
          validateEffort(profiles[choice.value]!, choice.effort)
        } catch (error) {
          return c.json({ message: (error as Error).message }, 400)
        }
      }
    }
    try {
      await options.writeToolAssignment(tool.id, isDefaultToolAssignment(tool, choice) ? null : choice)
      return c.json({ ok: true })
    } catch (error) {
      return c.json({ message: error instanceof Error ? error.message : String(error) }, 500)
    }
  })

  // One preference into the file. The client applies the change itself.
  app.post('/set', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      key?: unknown
      value?: unknown
      effort?: unknown
      expected?: { profile?: unknown; effort?: unknown }
      inherit?: unknown
    } | null
    const key = typeof body?.key === 'string' ? body.key : ''
    if (!(key in SETTABLE_KEYS)) return c.json({ message: `not a settable key: ${key || '(missing)'}` }, 400)
    if (typeof body?.value !== 'string') return c.json({ message: 'expected { key, value }' }, 400)
    const refusal = await refuse(options, key as SettableKey, body.value)
    if (refusal) return c.json({ message: refusal }, 400)
    if (key === 'ai.roles.chat') {
      // A stale Undo in another tab must not overwrite a newer choice.
      const { config } = options.load()
      const current = modelRows(options, config).find((row) => row.role === 'chat')
      const previous = {
        profile: current?.profile,
        effort: current?.chatEffort ?? null,
        inherit: config.ai.roles?.chat === undefined,
      }
      if (body.expected && (body.expected.profile !== previous.profile || body.expected.effort !== previous.effort)) {
        return c.json(
          { message: 'The default for new chats changed elsewhere. Review it in Models.', current: previous },
          409,
        )
      }
      const shipped = options.models().find((row) => row.role === 'chat')?.profile
      if (body.inherit === true && body.value !== shipped) {
        return c.json({ message: 'Sky’s starting model has changed. Choose a preset in Models.' }, 409)
      }
      const preset = settingsProfiles(options, config)[body.value]
      if (!preset) return c.json({ message: 'Choose an available preset.' }, 409)
      try {
        validateEffort(preset, body.effort ?? 'default')
      } catch (error) {
        return c.json({ message: (error as Error).message }, 400)
      }
      try {
        await options.write(key, body.value, undefined, {
          effort: isEffort(body.effort) ? body.effort : undefined,
          inherit: body.inherit === true || (previous.inherit && body.value === shipped),
        })
        return c.json({ ok: true, previous })
      } catch (err) {
        return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
      }
    }
    let rolePreset: ProfileInput | undefined
    if (body.effort !== undefined) {
      if (!key.startsWith('ai.roles.') || (body.effort !== null && !isEffort(body.effort))) {
        return c.json({ message: 'Choose a supported effort for a model role.' }, 400)
      }
      // Work from the current effective definition so an effort edit preserves the other provider options.
      const preset = profileRows(options, options.load().config).find((row) => row.name === body.value)
      if (!preset) return c.json({ message: 'This preset is unavailable. Choose another preset.' }, 409)
      const { provider, model, baseUrl, contextWindow } = preset
      try {
        rolePreset = { provider, model, baseUrl, contextWindow, options: optionsWithEffort(preset, body.effort) }
      } catch (error) {
        return c.json({ message: (error as Error).message }, 400)
      }
    }
    try {
      await options.write(key as SettableKey, body.value, rolePreset)
      return c.json({ ok: true })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // A Google account's category — the side of the day its saved mail files under.
  app.post('/google/category', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { email?: unknown; category?: unknown } | null
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!ACCOUNT_EMAIL.test(email)) return c.json({ message: 'expected the email of a Google account' }, 400)
    const category = body?.category
    if (category !== 'Professional' && category !== 'Personal') {
      return c.json({ message: 'category must be Professional or Personal' }, 400)
    }
    try {
      await options.writeAccountCategory(email, category)
      return c.json({ ok: true })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // A folder — or the file — opened on the machine the service runs on.
  app.post('/reveal', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { target?: unknown } | null
    const target = typeof body?.target === 'string' ? body.target : ''
    if (!(REVEAL_TARGETS as readonly string[]).includes(target)) {
      return c.json({ message: `not a reveal target: ${target || '(missing)'}` }, 400)
    }
    try {
      await options.reveal(target as RevealTarget)
      return c.json({ ok: true })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // Define one model configuration — ai.profiles.<name> in the file.
  app.post('/profile', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      createOnly?: unknown
      name?: unknown
      provider?: unknown
      model?: unknown
      baseUrl?: unknown
      contextWindow?: unknown
      effort?: unknown
      options?: unknown
    } | null
    const name = typeof body?.name === 'string' ? body.name : ''
    if (!PROFILE_NAME.test(name)) {
      return c.json({ message: 'a name is letters, digits, dots, dashes — no spaces' }, 400)
    }
    if (body?.createOnly === true && profileRows(options, options.load().config).some((row) => row.name === name)) {
      return c.json(
        { message: `A preset named “${name}” already exists. Choose another name or edit that preset.` },
        409,
      )
    }
    const providers = options.providers()
    if (typeof body?.provider !== 'string' || !providers.includes(body.provider)) {
      return c.json({ message: `provider must be one of ${providers.join(', ')}` }, 400)
    }
    if (typeof body?.model !== 'string' || !body.model.trim()) {
      return c.json({ message: 'a configuration needs a model id' }, 400)
    }
    if (body.baseUrl !== undefined && (typeof body.baseUrl !== 'string' || !body.baseUrl.trim())) {
      return c.json({ message: 'baseUrl must be a URL, or left out' }, 400)
    }
    if (
      body.contextWindow !== undefined &&
      !(typeof body.contextWindow === 'number' && Number.isSafeInteger(body.contextWindow) && body.contextWindow > 0)
    ) {
      return c.json({ message: 'contextWindow must be a positive whole token count.' }, 400)
    }
    if (body.effort !== undefined && body.effort !== null && !isEffort(body.effort)) {
      return c.json({ message: 'Choose a supported effort level or the model default.' }, 400)
    }
    if (
      body.options !== undefined &&
      (typeof body.options !== 'object' || body.options === null || Array.isArray(body.options))
    ) {
      return c.json({ message: 'options must be a JSON object, or left out' }, 400)
    }
    const profile: ProfileInput = {
      provider: body.provider,
      model: body.model.trim(),
      ...(body.baseUrl ? { baseUrl: body.baseUrl.trim() } : {}),
      ...(typeof body.contextWindow === 'number' ? { contextWindow: body.contextWindow } : {}),
      ...(body.options ? { options: body.options as Record<string, unknown> } : {}),
    }
    if (body.effort !== undefined) {
      try {
        profile.options = optionsWithEffort(profile, isEffort(body.effort) ? body.effort : null)
      } catch (error) {
        return c.json({ message: (error as Error).message }, 400)
      }
    }
    try {
      await options.writeProfile(name, profile)
      return c.json({ ok: true })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // Remove one of yours. The built-ins live in code and stay.
  app.delete('/profile/:name', async (c) => {
    const name = c.req.param('name')
    const config = options.load().config
    const using = [
      ...modelRows(options, config)
        .filter((role) => role.profile === name)
        .map((role) => role.label),
      ...pinnedTasks(config, name),
      ...pinnedTools(config, name),
    ]
    if (using.length && !options.builtinProfiles().some((profile) => profile.name === name)) {
      return c.json(
        {
          message: `Choose another preset for ${using.join(' and ')} before deleting this one.`,
        },
        409,
      )
    }
    if (
      (options.load().config.ai.writingVoiceProfile ?? DEFAULT_WRITING_VOICE_PROFILE) === name &&
      !options.builtinProfiles().some((profile) => profile.name === name)
    )
      return c.json(
        { message: 'Choose another model in Settings > Me > Writing style before removing this configuration.' },
        409,
      )
    if (options.builtinProfiles().some((profile) => profile.name === name)) {
      const yours = options.load().config.ai.profiles ?? {}
      if (!(name in yours)) return c.json({ message: 'that configuration is built in — it lives in code' }, 400)
    } else if (!(options.load().config.ai.profiles ?? {})[name]) {
      return c.json({ message: `no such configuration: ${name}` }, 404)
    }
    try {
      await options.deleteProfile(name)
      return c.json({ ok: true })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // The Advanced pane's configuration view — also the whole page's first rung.
  app.get('/config', (c) => {
    try {
      return c.json(describeConfig(options.load()))
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  return app
}

/** Letters, digits, dots, dashes, underscores — a config key that needs no quoting games. */
export const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** An account's email as the keychain names it: one @, no spaces, short enough to be an address. */
const ACCOUNT_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/

/** Editing effort creates an override. Keep the preset label while its model and service tier match. */
function settingsProfiles(host: SettingsHost, config: SkyConfig): Record<string, ModelProfile> {
  const builtins = Object.fromEntries(host.builtinProfiles().map((profile) => [profile.name, profile]))
  const all = { ...builtins, ...config.ai.profiles }
  for (const [name, profile] of Object.entries(config.ai.profiles ?? {})) {
    const builtin = builtins[name]
    if (
      builtin?.label &&
      profile?.provider === builtin.provider &&
      profile.model === builtin.model &&
      profile.baseUrl === builtin.baseUrl &&
      profile.options?.serviceTier === builtin.options?.serviceTier
    ) {
      all[name] = { ...profile, label: builtin.label }
    }
  }
  return all as Record<string, ModelProfile>
}

function availableLanguageProfiles(host: SettingsHost, candidates: Record<string, ModelProfile>) {
  const providers = host.providers()
  return Object.fromEntries(
    Object.entries(candidates).filter(
      ([, profile]) =>
        profile && providers.includes(profile.provider) && typeof profile.model === 'string' && profile.model.trim(),
    ),
  )
}

function writingVoiceSettings(host: SettingsHost, config: SkyConfig): SettingsData['writingVoice'] {
  const candidates = settingsProfiles(host, config)
  const all = availableLanguageProfiles(host, candidates)
  return {
    // A choice saved on a retired built-in shows as the preset the writer runs in its place.
    profile: currentProfileName(config.ai.writingVoiceProfile ?? DEFAULT_WRITING_VOICE_PROFILE, candidates),
    choices: Object.entries(all).map(([name, profile]) => ({
      value: name,
      label: `${choiceLabel(name, all)} · ${PROVIDER_LABEL[profile.provider] ?? profile.provider}`,
    })),
  }
}

function pinnedTasks(config: SkyConfig, name: string): string[] {
  const assignments = getTaskAssignments(config.ai)
  return SUMMARY_TASKS.filter((task) => {
    const choice = assignmentFor(task, assignments)
    return choice.kind === 'preset' && choice.value === name
  }).map((task) => task.label)
}

function pinnedTools(config: SkyConfig, name: string): string[] {
  const assignments = getToolAssignments(config.ai)
  return MODEL_TOOLS.filter(({ id }) => {
    const choice = assignments[id]
    return choice?.kind === 'preset' && choice.value === name
  }).map((tool) => tool.label)
}

/** Yours first, then the built-ins; each row carries its uses. */
function profileRows(host: SettingsHost, config: SkyConfig): ProfileRow[] {
  const rolesBy = new Map<string, string[]>()
  for (const row of modelRows(host, config)) {
    rolesBy.set(row.profile, [...(rolesBy.get(row.profile) ?? []), row.label])
  }
  const builtins = host.builtinProfiles()
  const builtinNames = new Set(builtins.map((profile) => profile.name))
  const yours = Object.entries(config.ai.profiles ?? {}).map(
    ([name, profile]): ProfileRow => ({
      name,
      builtin: false,
      provider: profile.provider,
      model: profile.model,
      ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
      ...(profile.contextWindow ? { contextWindow: profile.contextWindow } : {}),
      ...(profile.options ? { options: profile.options } : {}),
      roles: rolesBy.get(name) ?? [],
      ...(builtinNames.has(name) ? { overrides: true } : {}),
    }),
  )
  const shipped = builtins.map(
    (profile): ProfileRow => ({ ...profile, builtin: true, roles: rolesBy.get(profile.name) ?? [] }),
  )
  return [...yours, ...shipped].map((row) => {
    const tasks = pinnedTasks(config, row.name)
    const tools = pinnedTools(config, row.name)
    return { ...row, ...(tasks.length ? { tasks } : {}), ...(tools.length ? { tools } : {}) }
  })
}

/** Roles are preset assignments; their labels follow edits to that preset. */
function modelRows(host: SettingsHost, config: SkyConfig): ModelRow[] {
  const all = settingsProfiles(host, config)
  return host.models().map((row) => {
    const saved = config.ai.roles?.[row.role as keyof NonNullable<SkyConfig['ai']['roles']>] ?? row.profile
    const name = currentProfileName(saved, all)
    const profile = all[name]
    const effort = config.ai.chatEffort
    return {
      ...row,
      profile: name,
      ...(row.role === 'chat'
        ? { chatEffort: profile && effort && effortLevels(profile).includes(effort) ? effort : null }
        : {}),
      value: profile
        ? `${profileLabel(profile)} · ${PROVIDER_LABEL[profile.provider] ?? profile.provider}`
        : 'Preset unavailable',
    }
  })
}

// ── The AI pane's rows ──────────────────────────────────────────────────

/** A profile's name in lists: its own label, else its model's name. */
export function profileLabel(profile: Pick<ModelProfile, 'model' | 'label'>): string {
  return profile.label ?? prettyModel(profile.model)
}

/**
 * A profile's line where models are listed: its label when it has one, else the model's
 * name, and when another unlabeled profile runs the same model, the effort that tells them
 * apart — `Claude Fable 5.2 · xhigh` beside `Claude Fable 5.2 · high`. A model only one
 * profile runs keeps its bare name.
 */
export function choiceLabel(name: string, all: Record<string, ModelProfile>): string {
  const profile = all[name]
  if (profile.label) return profile.label
  const model = prettyModel(profile.model)
  const twins = Object.values(all).filter(
    (p) => !p.label && p.provider === profile.provider && p.model === profile.model,
  )
  if (twins.length < 2) return model
  const options = (profile.options ?? {}) as { effort?: string; reasoningEffort?: string }
  const effort = presetEffort(profile) ?? options.effort ?? options.reasoningEffort
  return `${model} · ${effort ?? name}`
}

export { PROVIDER_LABEL }

export const ROLE_LABEL: Record<string, string> = {
  chat: 'Chat',
  ...TOOL_ROLES,
}
