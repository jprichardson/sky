import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { loadSkyConfig } from './config/loader.ts'
import { notebookDirs } from './config/notebookDirs.ts'
import { AGENTS_FOLDER, DIR_SKY_LOCAL } from './config/roots.ts'
import type { AiProfileConfig } from './config/types.ts'

export type { AiProfileConfig, OpenSavedTarget, SkyConfig } from './config/types.ts'
export { SKY_CONFIG_PATH } from './config/loader.ts'
export { DIR_SKY_LOCAL }

const skyConfig = loadSkyConfig()

// Apply once at process startup so CLI commands, service clocks and child jobs agree.
export const HEADLESS = skyConfig.headless === true
export const TIMEZONE = skyConfig.timezone
if (TIMEZONE) process.env.TZ = TIMEZONE

// ── Storage roots (docs/nbfs.md) ──────────────────────────────

/** Human-readable notebook. */
export const DIR_BASE = skyConfig.dir
/** Attachments, durable files and application state that can travel with the notebook. */
export const DIR_USER_DATA = skyConfig.userDataDir

/** Host paths for one agent. Resolving a folder key never creates directories or grants access. */
export function agentRoots(key: string) {
  if (!key.trim() || key.startsWith('.') || key.includes('/') || key.includes('\\') || key.includes('\0')) {
    throw new Error('An agent needs a single, visible folder name.')
  }
  return {
    DIR_BASE: path.join(DIR_BASE, AGENTS_FOLDER, key),
    DIR_USER_DATA: path.join(DIR_USER_DATA, AGENTS_FOLDER, key),
    DIR_SKY_LOCAL: path.join(DIR_SKY_LOCAL, AGENTS_FOLDER, key),
  }
}

// ── From config ────────────────────────────────────────────────

export const DIR_CODE = skyConfig.codeDir
export const DIR_INPUT = skyConfig.inputDir
export const DIR_OUTPUT = skyConfig.outputDir
export const EDITOR = skyConfig.editor
export const OPEN_SAVED_IN = skyConfig.openSavedIn ?? 'browser'
export const CATEGORIES = skyConfig.categories
export const DEFAULT_CATEGORY = skyConfig.categories[0]
export const COMMAND_DIRS = skyConfig.commands.dirs
export const DAY_START_COMMANDS = skyConfig.commands.day.start
export const BINS = skyConfig.bins
export const AI_MODELS = skyConfig.ai.models
export const AI_PROFILES: Record<string, AiProfileConfig> = skyConfig.ai.profiles ?? {}
export const PORT_SERVER = skyConfig.server.port
export const SLACK_WORKSPACE = skyConfig.slack.workspace
export const NBFS_LAYOUT = skyConfig.nbfs.layout

// ── Derived from config (convention) ───────────────────────────

export const DIR_HOME = os.homedir()
export const DIR_DESKTOP = path.join(DIR_HOME, 'Desktop')
export const DIR_USER_SERVICES =
  process.platform === 'linux'
    ? path.join(process.env.XDG_CONFIG_HOME || path.join(DIR_HOME, '.config'), 'systemd', 'user')
    : path.join(DIR_HOME, 'Library', 'LaunchAgents')
export const DIR_TMP_SYS = os.tmpdir()

// Date-keyed day captures (`attachments/YYYY/MM/DD/`): screenshots, voice memos, PDFs,
// chat and meeting files. Kept at `attachments/` on disk to avoid moving synced history.
export const DIR_DAY_ATTACHMENTS = path.join(DIR_USER_DATA, 'attachments')
// Durable, synced binary files owned by non-day notebook entities (people, orgs, library,
// projects, places), organized under `files/<domain>/` instead of calendar dates.
export const DIR_FILES = path.join(DIR_USER_DATA, 'files')
export const DIR_FILES_PEOPLE = path.join(DIR_FILES, 'people')
export const DIR_STATE = path.join(DIR_USER_DATA, 'state')
// Run-state for automations, deliberately outside the notebook: a five-minute
// charter would otherwise rewrite its own frontmatter into notebook git and
// whatever is syncing the folder, hundreds of times a day.
export const FILE_AUTOMATIONS_STATE = path.join(DIR_STATE, 'automations.json')
export const DIR_STATE_AI_CHATS = path.join(DIR_STATE, 'ai', 'chats')
// The files Sky may edit without asking, for every chat on every host: a go
// on a file and a file a tool created are recorded here once (chat tools).
export const FILE_AI_FILE_GRANTS = path.join(DIR_STATE, 'ai', 'file-grants.json')
export const DIR_STATE_FOLLOW_EMAIL_ACTIVE = path.join(DIR_STATE, 'follow', 'email', 'active')
export const DIR_STATE_FOLLOW_EMAIL_ARCHIVE = path.join(DIR_STATE, 'follow', 'email', 'archive')
export const DIR_STATE_FOLLOW_SLACK_ACTIVE = path.join(DIR_STATE, 'follow', 'slack', 'active')
export const DIR_STATE_FOLLOW_SLACK_ARCHIVE = path.join(DIR_STATE, 'follow', 'slack', 'archive')
export const DIR_STATE_FOLLOW_SLACK_CHANNELS = path.join(DIR_STATE, 'follow', 'slack', 'channels')
/** The Slack channel cache: one file per joined channel and day, plus the roster with Sky's cursor per channel */
export const DIR_STATE_SLACK_DAYS = path.join(DIR_STATE, 'slack', 'days')
export const FILE_STATE_SLACK_CHANNELS = path.join(DIR_STATE, 'slack', 'channels.yaml')
/** The person's choices about the Slack pull (muted channels), kept apart from the roster the pull rewrites */
export const FILE_STATE_SLACK_RULES = path.join(DIR_STATE, 'slack', 'rules.yaml')
/** The landing pass's cursors and recent runs, and one record per direct or group conversation it lands */
export const FILE_STATE_SLACK_LAND = path.join(DIR_STATE, 'slack', 'land.yaml')
export const DIR_STATE_SLACK_DMS = path.join(DIR_STATE, 'slack', 'dms')
export const DIR_TMP_USER = path.join(DIR_USER_DATA, 'tmp')

export const DIR_CODE_SRC = path.join(DIR_CODE, 'src')
export const DIR_CODE_SRC_COMMANDS = path.join(DIR_CODE_SRC, 'commands')
export const DIR_CODE_SERVICES = path.join(DIR_CODE, 'services')

// AI-owned space: the assistant may create/update/delete inside ai/ (today
// just ai/memory/, the cross-session chat memory) without per-item approval —
// unlike the rest of the notebook, which only deliberate capture flows write.
export const DIR_AI = path.join(DIR_BASE, 'ai')
export const DIR_AI_MEMORY = path.join(DIR_AI, 'memory')

// Charters for work the system does on its owner's behalf, one file each
export const DIR_AUTOMATIONS = path.join(DIR_BASE, 'automations')
export const DIR_WORKSTREAMS = workstreamStoragePaths({ DIR_BASE, DIR_STATE }).dir

export const DIR_DATA = path.join(DIR_BASE, 'data')
export const DIR_DATA_ASSETS = path.join(DIR_DATA, 'assets')
export const DIR_DATA_LOCATION = path.join(DIR_DATA, 'location')
export const DIR_DATA_TRACKING = path.join(DIR_DATA, 'tracking')
export const DIR_DATA_WEATHER = path.join(DIR_DATA, 'weather')

export const DIR_DECISIONS = path.join(DIR_BASE, 'decisions')
export const DIR_GOALS = path.join(DIR_BASE, 'goals')
export const DIR_IDEAS = path.join(DIR_BASE, 'ideas')
export const DIR_LIBRARY = path.join(DIR_BASE, 'library')
export const DIR_ME = path.join(DIR_BASE, 'me')
export const DIR_PEOPLE = path.join(DIR_BASE, 'people')
export const DIR_PEOPLE_OLD = path.join(DIR_BASE, 'people-old')
export const DIR_PLACES = path.join(DIR_BASE, 'places')
export const DIR_PLACES_LOCATIONS = path.join(DIR_PLACES, 'locations')
export const DIR_PROJECTS = path.join(DIR_BASE, 'projects')
export const DIR_PROJECTS_OPEN = path.join(DIR_PROJECTS, 'open')
export const DIR_STREAKS = path.join(DIR_BASE, 'streaks')
export const DIR_TIME = path.join(DIR_BASE, 'time')
export const DIR_TRACKING = path.join(DIR_BASE, 'tracking')
export const DIR_ORGS = path.join(DIR_BASE, 'orgs')

// Walk order matters: DIR_ORGS before DIR_PROJECTS so orgs are loaded when tracking project references.
// Other visible folders in this notebook follow these. Agent notebooks have their own scans.
export const DIRS_MARKDOWN = notebookDirs(DIR_BASE, [
  DIR_AI,
  DIR_DECISIONS,
  DIR_GOALS,
  DIR_IDEAS,
  DIR_LIBRARY,
  DIR_ME,
  DIR_ORGS,
  DIR_PEOPLE,
  DIR_PEOPLE_OLD,
  DIR_PLACES,
  DIR_PROJECTS,
  DIR_STREAKS,
  DIR_TIME,
  DIR_TRACKING,
])

export const FILE_SKY_CODE_ENV = path.join(DIR_CODE_SRC, '.env')

export const FILE_NEXT_PROFESSIONAL = path.join(DIR_TIME, 'next-professional.md')
export const FILE_NEXT_PERSONAL = path.join(DIR_TIME, 'next-personal.md')

export const FILE_RECURRING_PROFESSIONAL = path.join(DIR_TIME, 'recurring-professional.md')
export const FILE_RECURRING_PERSONAL = path.join(DIR_TIME, 'recurring-personal.md')

export const FILE_SCHEDULE_PROFESSIONAL = path.join(DIR_TIME, 'schedule-professional.md')
export const FILE_SCHEDULE_PERSONAL = path.join(DIR_TIME, 'schedule-personal.md')

export const FILE_REMINDERS = path.join(DIR_TIME, 'reminders.md')
export const FILE_WHITEBOARD = path.join(DIR_TIME, 'whiteboard.md')

export const FILE_ABOUT_ME = path.join(DIR_ME, 'about.md')

export const FILE_GOALS_PERSONAL = path.join(DIR_GOALS, 'personal.md')
export const FILE_GOALS_PROFESSIONAL = path.join(DIR_GOALS, 'professional.md')
