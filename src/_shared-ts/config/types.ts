import type { Effort } from '#universal/ai/effort.ts'
import type { PodcastHost, PodcastVoice } from '#universal/ai/podcastVoices.ts'
import type { TaskAssignments } from '#universal/ai/tasks.ts'
import type { ToolAssignments } from '#universal/ai/toolAssignments.ts'

/** The side of the day file a Google account's saved mail is filed under. */
export type GoogleAccountCategory = 'Professional' | 'Personal'

/** Where saved items from email (Sky/Follow) and Slack saved open after capture. */
export type OpenSavedTarget = 'browser' | 'code' | 'none'

export interface AiProfileConfig {
  provider: string
  model: string
  baseUrl?: string
  contextWindow?: number
  options?: Record<string, unknown>
}

/** What Sky lands in the day from Slack on its own: direct messages, mentions and thread replies, the owner's own messages. */
export type SlackForYou = { dms: boolean; mentions: boolean; own: boolean }

/** Automatic rollover on day:start and approximate expiry via the hourly reminder-expunge automation. */
export interface RemindersConfig {
  /** Move unfinished reminders from recent unclosed past days onto Today on day:start (default: true). */
  autoRollover: boolean
  /** Expunge untouched ad-hoc reminders roughly this many days after creation during active hours. Default is 3. Set 0 to disable. */
  expireDays: number
}

/** Sky's own spelling and grammar checks in every rich text input. */
export interface ProofreadConfig {
  /** Mark misspelled words with Sky's check (default: true). Off leaves the browser's own spell check in charge. */
  spelling: boolean
  /** Send the paragraph being written to the grammar model (default: true). Off sends nothing. */
  grammar: boolean
}

/** Day review, summary refresh, auto-close, meeting expiry, and multi-day catch-up settings. */
export interface DayReviewConfig {
  /** Idle hours for automatic day start and the return prompt. Zero disables both. Defaults to 5. */
  idleHours: number
  /** Allow late edits on summarized days and refresh summary.md when files change (default: false). */
  autoRefreshSummaries: boolean
  /** Automatically summarize untouched past days older than autoCloseAfterDays (default: false). */
  autoCloseDays: boolean
  /** Days to wait before auto-closing an untouched past day when autoCloseDays is enabled (default: 2). */
  autoCloseAfterDays: number
  /** Stop surfacing unfiled meetings older than this many days in Review and Catch-Up; 0 disables expiry (default: 0). */
  meetingExpireDays: number
  /** Collapse 2 or more open past days into one Multi-day Catch-Up view (default: false). */
  multiDayCatchUp: boolean
}

/** Two-host podcast voice preferences. */
export interface PodcastConfig {
  voices?: Partial<Record<PodcastHost, PodcastVoice>>
}

/** The identity this Sky represents. It grants no access or permission to act. */
export interface AgentIdentity {
  name: string
  role: string
}

export interface SkyConfig {
  version: number
  agent?: AgentIdentity
  /** Calendar days, unattended startup and no desktop interaction. */
  headless?: boolean
  /** Operating IANA time zone. Omit to follow the machine. */
  timezone?: string
  /** Notebook root (DIR_BASE). */
  dir: string
  /** Portable files and state (DIR_USER_DATA). Machine settings live under DIR_SKY_LOCAL. */
  userDataDir: string
  codeDir: string
  /** Where commands look for user-dropped files when a --from-* flag omits its path (default: ~/Desktop). */
  inputDir: string
  /** Where commands write files for the user — generated images, PDF exports, saved transcripts (default: ~/Desktop). */
  outputDir: string
  editor: string | undefined
  /** Where saved items from email (Sky/Follow) and Slack saved open after capture (default: 'browser'). */
  openSavedIn?: OpenSavedTarget
  categories: string[]
  commands: {
    dirs: string[]
    day: {
      start: string[]
    }
  }
  bins: Record<string, string>
  slack: {
    workspace?: string
    /** Filled in by the loader; see slackForYou() for the defaults */
    forYou?: SlackForYou
  }
  calendar?: {
    /** Separate meeting invitations from informational events using Jev. */
    classifyEvents?: boolean
  }
  google?: {
    /** Each account's category, by its email in lower case; an account not listed files as Professional. */
    accountCategories?: Record<string, GoogleAccountCategory>
  }
  /** The web pages' own preferences — the settings page writes these. */
  web: {
    theme?: 'system' | 'light' | 'dark'
    textSize?: 'default' | 'large'
  }
  /** Day review popup, refreshable summaries, auto-close, meeting expiry, and multi-day catch-up. */
  dayReview?: DayReviewConfig
  /** Daily reminder rollover and automatic expiry on day:start. */
  reminders?: RemindersConfig
  /** Spelling and grammar checks in every rich text input. */
  proofread?: ProofreadConfig
  voice: {
    /** The voice Sky uses in browser calls; unset means the built-in default. */
    voice?: string
  }
  /** Two-host podcast voice preferences; unset hosts fall back to the built-in defaults. */
  podcast?: PodcastConfig
  /** Features still taking shape — the Experimental page's switches. */
  experimental: {
    /** Show Outbox in the app sidebar; hidden unless explicitly enabled. */
    outbox?: boolean
    /** Before a web chat reads the notebook, TypeSafe's Jev judges whether the message needs it. */
    contextPreflight?: boolean
    /** `sky browser:task`: TypeSafe's Jev picks each move in the browser (the default); false hands the browser to the reasoning model. */
    jevBrowser?: boolean
  }
  ai: {
    models: {
      strong: string
      fast: string
      transcription: string
    }
    profiles?: Record<string, AiProfileConfig>
    /** Each role chooses a named preset from ai.profiles or the built-in catalog. */
    roles?: Partial<Record<'chat' | 'frontier' | 'reasoning' | 'fast' | 'balanced' | 'vision', string>>
    /** Starting override for new chats. Absent means follow the shared preset. */
    chatEffort?: Effort
    taskAssignments?: TaskAssignments
    toolAssignments?: ToolAssignments
    /** Decision model configurations (provider + model) for structured decision calls. */
    decisionProfiles?: Record<string, AiProfileConfig>
    /** Each decision role chooses a named preset from ai.decisionProfiles or the built-in catalog. */
    decisionRoles?: Partial<Record<'default', string>>
    /** Writing outside the Ghostwriter chat tool, including Outbox and background learning. */
    writingVoiceProfile?: string
  }
  server: {
    port: number
  }
  nbfs: {
    /** Time-tree layout pattern (e.g. "YYYY/W##/MM-DD") - see nbfs/layout. */
    layout: string
  }
}
