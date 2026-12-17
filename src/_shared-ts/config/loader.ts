import { readFileSync, existsSync, realpathSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { parse } from 'jsonc-parser'
import { DEFAULT_LAYOUT_PATTERN, LAYOUT_PATTERNS, layoutByPattern } from '../nbfs/layout/registry.ts'
import { isEffort } from '../universal/ai/effort.ts'
import {
  DEFAULT_PODCAST_VOICES,
  resolvePodcastVoices,
  type PodcastHost,
  type PodcastVoice,
} from '../universal/ai/podcastVoices.ts'
import isValidTimezoneIANA from '../universal/dates/timezones/isValidTimezoneIANA.ts'
import { DIR_SKY_LOCAL } from './roots.ts'
import type {
  AgentIdentity,
  DayReviewConfig,
  GoogleAccountCategory,
  OpenSavedTarget,
  ProofreadConfig,
  RemindersConfig,
  SkyConfig,
  SlackForYou,
} from './types.ts'

export const SKY_CONFIG_PATH = path.join(DIR_SKY_LOCAL, 'config.jsonc')

/** The environment variables that outrank the file, and the key each one sets. */
export const ENV_OVERRIDES: ReadonlyArray<{
  env: string
  key: 'dir' | 'userDataDir' | 'codeDir' | 'inputDir' | 'outputDir'
}> = [
  { env: 'SKY_DIR', key: 'dir' },
  { env: 'SKY_DATA_DIR', key: 'userDataDir' },
  { env: 'SKY_CODE_DIR', key: 'codeDir' },
  { env: 'SKY_INPUT_DIR', key: 'inputDir' },
  { env: 'SKY_OUTPUT_DIR', key: 'outputDir' },
]

function detectCodeDir(): string {
  // Walk up from this file: config/ → _shared-ts/ → src/ → sky/
  // Use realpathSync to canonicalize case (macOS is case-insensitive but
  // Bun's module cache keys on exact path strings — mismatched case causes
  // duplicate module instances and broken instanceof checks)
  // Note: import.meta.dirname is undefined in webpack bundles (e.g. VSCode extension)
  if (!import.meta.dirname) return ''
  return realpathSync(path.resolve(import.meta.dirname, '..', '..', '..'))
}

function expandTilde(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
}

/** Google accounts' categories as the file lists them: emails in lower case, any other value dropped. */
function accountCategories(value: unknown): Record<string, GoogleAccountCategory> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const categories: Record<string, GoogleAccountCategory> = {}
  for (const [email, category] of Object.entries(value)) {
    if (category === 'Professional' || category === 'Personal') categories[email.trim().toLowerCase()] = category
  }
  return Object.keys(categories).length > 0 ? categories : null
}

/**
 * Canonicalize path case on macOS.
 * macOS is case-insensitive but Bun's module cache keys on exact path strings.
 * Mismatched case causes duplicate module instances
 * and broken instanceof checks. This walks each path component and matches the
 * actual filesystem case via readdir.
 */
function canonicalizePath(p: string): string {
  try {
    const { readdirSync } = require('node:fs') as typeof import('node:fs')
    const segments = p.split(path.sep)
    let resolved = segments[0] === '' ? path.sep : segments[0]

    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i]
      if (!seg) continue
      try {
        const entries = readdirSync(resolved)
        const match = entries.find((e: string) => e.toLowerCase() === seg.toLowerCase())
        resolved = path.join(resolved, match ?? seg)
      } catch {
        // Directory doesn't exist yet — use as-is for remaining segments
        resolved = path.join(resolved, ...segments.slice(i))
        break
      }
    }
    return resolved
  } catch {
    return p
  }
}

function defaults(): SkyConfig {
  return {
    version: 1,
    dir: path.join(os.homedir(), 'Sky'),
    userDataDir: path.join(os.homedir(), 'Sky-Data'),
    codeDir: detectCodeDir(),
    inputDir: path.join(os.homedir(), 'Desktop'),
    outputDir: path.join(os.homedir(), 'Desktop'),
    editor: undefined,
    openSavedIn: DEFAULT_OPEN_SAVED_IN,
    categories: ['Professional', 'Personal'],
    commands: {
      dirs: [],
      day: {
        start: ['day:sr:update', 'prices:all:fetch', 'util:weather'],
      },
    },
    bins: {},
    slack: { forYou: { ...SLACK_FOR_YOU_DEFAULTS } },
    calendar: { classifyEvents: false },
    web: {},
    voice: {},
    podcast: { voices: { ...DEFAULT_PODCAST_VOICES } },
    dayReview: { ...DAY_REVIEW_DEFAULTS },
    reminders: { ...REMINDERS_DEFAULTS },
    proofread: { ...PROOFREAD_DEFAULTS },
    experimental: {},
    ai: {
      models: {
        strong: 'anthropic/claude-sonnet-5',
        fast: 'openai/gpt-4o-mini',
        transcription: 'openai/gpt-transcribe',
      },
      profiles: {},
    },
    server: { port: 9999 },
    nbfs: { layout: DEFAULT_LAYOUT_PATTERN },
  }
}

/** The file as written — its text and what it parses to; null when there is none. */
export function readSkyConfigFile(configPath = SKY_CONFIG_PATH): { text: string; parsed: Partial<SkyConfig> } | null {
  if (!existsSync(configPath)) return null
  const text = readFileSync(configPath, 'utf-8')
  return { text, parsed: parse(text) as Partial<SkyConfig> }
}

export const SLACK_FOR_YOU_DEFAULTS: SlackForYou = { dms: true, mentions: true, own: true }

export const REMINDERS_DEFAULTS: RemindersConfig = { autoRollover: true, expireDays: 3 }

/** Both checks are on until switched off. Grammar still needs its model's key, and is skipped without one. */
export const PROOFREAD_DEFAULTS: ProofreadConfig = { spelling: true, grammar: true }

export const PODCAST_DEFAULTS: { voices: Record<PodcastHost, PodcastVoice> } = {
  voices: { ...DEFAULT_PODCAST_VOICES },
}

export const DAY_REVIEW_DEFAULTS: DayReviewConfig = {
  idleHours: 5,
  autoRefreshSummaries: false,
  autoCloseDays: false,
  autoCloseAfterDays: 2,
  meetingExpireDays: 0,
  multiDayCatchUp: false,
}

export const OPEN_SAVED_TARGETS: readonly OpenSavedTarget[] = ['browser', 'code', 'none']

export const DEFAULT_OPEN_SAVED_IN: OpenSavedTarget = 'browser'

/** Where saved items from email (Sky/Follow) and Slack saved open, defaulting to browser (Explorer). */
export function openSavedIn(config?: Pick<SkyConfig, 'openSavedIn'>): OpenSavedTarget {
  return config?.openSavedIn ?? DEFAULT_OPEN_SAVED_IN
}

/** The For you rules, whole, whatever the file left out. */
export function slackForYou(config: Pick<SkyConfig, 'slack'>): SlackForYou {
  return { ...SLACK_FOR_YOU_DEFAULTS, ...config.slack.forYou }
}

/** Daily reminder rollover and expiry settings, with defaults filled in. */
export function remindersConfig(config?: Pick<SkyConfig, 'reminders'>): RemindersConfig {
  return { ...REMINDERS_DEFAULTS, ...config?.reminders }
}

/** The spelling and grammar switches, with defaults filled in. */
export function proofreadConfig(config?: Pick<SkyConfig, 'proofread'>): ProofreadConfig {
  return { ...PROOFREAD_DEFAULTS, ...config?.proofread }
}

/** Podcast host voices, with built-in defaults filled in for unset or invalid entries. */
export function podcastConfig(config?: Pick<SkyConfig, 'podcast'>): { voices: Record<PodcastHost, PodcastVoice> } {
  return { voices: resolvePodcastVoices(config?.podcast?.voices) }
}

/** Day review, refreshable summary, auto-close, meeting expiry, and multi-day catch-up settings. */
export function dayReviewConfig(config?: Pick<SkyConfig, 'dayReview'>): DayReviewConfig {
  return { ...DAY_REVIEW_DEFAULTS, ...config?.dayReview }
}

export function operatingTimezone(zone: unknown): string {
  if (typeof zone !== 'string' || !zone || /^[+-]/.test(zone) || !isValidTimezoneIANA(zone)) {
    throw new Error(
      'Invalid Sky timezone. Use an IANA name such as America/Chicago or UTC, or omit timezone to follow the system.',
    )
  }
  return zone
}

/** Only these two display fields may leave the local agent configuration. */
export function agentIdentity(value: unknown): AgentIdentity | undefined {
  if (!value || typeof value !== 'object' || !('name' in value) || !('role' in value)) return
  if (typeof value.name !== 'string' || typeof value.role !== 'string') return
  const name = value.name.trim()
  const role = value.role.trim()
  if (!name || !role || name.length > 40 || role.length > 80 || /[\r\n]/.test(name + role)) return
  return { name, role }
}

export function loadSkyConfig(configPath = SKY_CONFIG_PATH): SkyConfig {
  const config = defaults()

  const file = readSkyConfigFile(configPath)
  if (file) {
    const { parsed } = file

    if (parsed.version && parsed.version > 1) {
      console.warn(
        `sky.config.jsonc version ${parsed.version} is newer than supported (1). Unknown fields use defaults.`,
      )
    }

    if (parsed.agent !== undefined) config.agent = agentIdentity(parsed.agent)
    if (parsed.timezone !== undefined) config.timezone = operatingTimezone(parsed.timezone)
    if (parsed.headless === true) {
      config.headless = true
      config.openSavedIn = 'none'
      config.commands.day.start = ['day:sr:update']
    }
    if (parsed.dir) config.dir = expandTilde(parsed.dir)
    if (parsed.userDataDir) config.userDataDir = expandTilde(parsed.userDataDir)
    if (parsed.codeDir) config.codeDir = expandTilde(parsed.codeDir)
    if (parsed.inputDir) config.inputDir = expandTilde(parsed.inputDir)
    if (parsed.outputDir) config.outputDir = expandTilde(parsed.outputDir)
    if (parsed.editor) config.editor = parsed.editor
    if (
      typeof parsed.openSavedIn === 'string' &&
      (OPEN_SAVED_TARGETS as readonly string[]).includes(parsed.openSavedIn)
    ) {
      config.openSavedIn = parsed.openSavedIn as OpenSavedTarget
    }
    if (parsed.categories) config.categories = parsed.categories
    if (parsed.commands?.dirs) config.commands.dirs = parsed.commands.dirs.map(expandTilde)
    if (parsed.commands?.day?.start) config.commands.day.start = parsed.commands.day.start
    if (parsed.bins) config.bins = { ...config.bins, ...parsed.bins }
    if (parsed.slack?.workspace) config.slack.workspace = parsed.slack.workspace
    const forYou = { ...SLACK_FOR_YOU_DEFAULTS }
    for (const key of ['dms', 'mentions', 'own'] as const) {
      const value = parsed.slack?.forYou?.[key]
      if (typeof value === 'boolean') forYou[key] = value
    }
    config.slack.forYou = forYou
    if (typeof parsed.calendar?.classifyEvents === 'boolean') {
      config.calendar = { classifyEvents: parsed.calendar.classifyEvents }
    }
    const byAccount = accountCategories(parsed.google?.accountCategories)
    if (byAccount) config.google = { accountCategories: byAccount }
    if (parsed.web?.theme && ['system', 'light', 'dark'].includes(parsed.web.theme)) config.web.theme = parsed.web.theme
    if (parsed.web?.textSize && ['default', 'large'].includes(parsed.web.textSize)) {
      config.web.textSize = parsed.web.textSize
    }
    const review = { ...DAY_REVIEW_DEFAULTS }
    if (
      typeof parsed.dayReview?.idleHours === 'number' &&
      Number.isFinite(parsed.dayReview.idleHours) &&
      parsed.dayReview.idleHours >= 0 &&
      parsed.dayReview.idleHours <= 24
    ) {
      review.idleHours = parsed.dayReview.idleHours
    }
    if (typeof parsed.dayReview?.autoRefreshSummaries === 'boolean') {
      review.autoRefreshSummaries = parsed.dayReview.autoRefreshSummaries
    }
    if (typeof parsed.dayReview?.autoCloseDays === 'boolean') {
      review.autoCloseDays = parsed.dayReview.autoCloseDays
    }
    if (
      typeof parsed.dayReview?.autoCloseAfterDays === 'number' &&
      Number.isInteger(parsed.dayReview.autoCloseAfterDays) &&
      parsed.dayReview.autoCloseAfterDays >= 1 &&
      parsed.dayReview.autoCloseAfterDays <= 30
    ) {
      review.autoCloseAfterDays = parsed.dayReview.autoCloseAfterDays
    }
    if (
      typeof parsed.dayReview?.meetingExpireDays === 'number' &&
      Number.isInteger(parsed.dayReview.meetingExpireDays) &&
      parsed.dayReview.meetingExpireDays >= 0 &&
      parsed.dayReview.meetingExpireDays <= 365
    ) {
      review.meetingExpireDays = parsed.dayReview.meetingExpireDays
    }
    if (typeof parsed.dayReview?.multiDayCatchUp === 'boolean') {
      review.multiDayCatchUp = parsed.dayReview.multiDayCatchUp
    }
    config.dayReview = review
    const reminders = { ...REMINDERS_DEFAULTS }
    if (typeof parsed.reminders?.autoRollover === 'boolean') {
      reminders.autoRollover = parsed.reminders.autoRollover
    }
    if (
      typeof parsed.reminders?.expireDays === 'number' &&
      Number.isInteger(parsed.reminders.expireDays) &&
      parsed.reminders.expireDays >= 0 &&
      parsed.reminders.expireDays <= 365
    ) {
      reminders.expireDays = parsed.reminders.expireDays
    }
    config.reminders = reminders
    const proofread = { ...PROOFREAD_DEFAULTS }
    if (typeof parsed.proofread?.spelling === 'boolean') proofread.spelling = parsed.proofread.spelling
    if (typeof parsed.proofread?.grammar === 'boolean') proofread.grammar = parsed.proofread.grammar
    config.proofread = proofread
    if (parsed.voice?.voice) config.voice.voice = parsed.voice.voice
    config.podcast = { voices: resolvePodcastVoices(parsed.podcast?.voices) }
    if (typeof parsed.experimental?.contextPreflight === 'boolean') {
      config.experimental.contextPreflight = parsed.experimental.contextPreflight
    }
    if (typeof parsed.experimental?.outbox === 'boolean') {
      config.experimental.outbox = parsed.experimental.outbox
    }
    if (typeof parsed.experimental?.jevBrowser === 'boolean') {
      config.experimental.jevBrowser = parsed.experimental.jevBrowser
    }
    if (parsed.ai?.models) config.ai.models = { ...config.ai.models, ...parsed.ai.models }
    if (parsed.ai?.profiles) config.ai.profiles = parsed.ai.profiles
    if (parsed.ai?.roles) config.ai.roles = parsed.ai.roles
    if (isEffort(parsed.ai?.chatEffort)) config.ai.chatEffort = parsed.ai.chatEffort
    if (parsed.ai?.taskAssignments) config.ai.taskAssignments = parsed.ai.taskAssignments
    if (parsed.ai?.toolAssignments) config.ai.toolAssignments = parsed.ai.toolAssignments
    if (parsed.ai?.decisionProfiles) config.ai.decisionProfiles = parsed.ai.decisionProfiles
    if (parsed.ai?.decisionRoles) config.ai.decisionRoles = parsed.ai.decisionRoles
    if (typeof parsed.ai?.writingVoiceProfile === 'string')
      config.ai.writingVoiceProfile = parsed.ai.writingVoiceProfile
    if (parsed.server?.port) config.server.port = parsed.server.port
    if (parsed.nbfs?.layout) {
      if (layoutByPattern(parsed.nbfs.layout)) {
        config.nbfs.layout = parsed.nbfs.layout
      } else {
        console.warn(
          `sky config: unknown nbfs.layout "${parsed.nbfs.layout}" - using ${DEFAULT_LAYOUT_PATTERN}. Supported: ${LAYOUT_PATTERNS.join(', ')}`,
        )
      }
    }
  }

  // Env var overrides (highest precedence)
  for (const { env, key } of ENV_OVERRIDES) {
    const value = process.env[env]
    if (value) config[key] = value
  }

  // Canonicalize path case (macOS is case-insensitive but Bun's module
  // cache keys on exact strings — mismatched case breaks instanceof)
  config.dir = canonicalizePath(config.dir)
  config.userDataDir = canonicalizePath(config.userDataDir)
  if (config.headless) {
    if (!file?.parsed.inputDir && !process.env.SKY_INPUT_DIR) config.inputDir = path.join(config.userDataDir, 'input')
    if (!file?.parsed.outputDir && !process.env.SKY_OUTPUT_DIR)
      config.outputDir = path.join(config.userDataDir, 'output')
  }
  config.codeDir = canonicalizePath(config.codeDir)

  return config
}
