export const SETTINGS_PAGES = {
  appearance: {
    label: 'Appearance',
    href: '/settings',
    group: null,
    description: 'Make Sky feel comfortable, from the light in the room to the size of the text.',
  },
  'about-me': {
    label: 'About me',
    href: '/settings/me',
    group: 'Me',
    description: 'Tell Sky about yourself. A little context helps it understand what matters to you.',
  },
  'writing-voice': {
    label: 'Writing style',
    href: '/settings/me/writing-style',
    group: 'Me',
    description: 'Help Sky write in your voice, with your preferences and examples it can learn from.',
  },
  'spelling-grammar': {
    label: 'Spelling & grammar',
    href: '/settings/me/spelling-grammar',
    group: 'Me',
    description: 'Catch misspelled words and grammar slips as you write, in every text input.',
  },
  models: {
    label: 'Models',
    href: '/settings/ai/models',
    group: 'AI',
    description: 'Choose which models Sky uses for conversations, tasks, tools, and background decisions.',
  },
  speech: {
    label: 'Speech & audio',
    href: '/settings/ai/speech',
    group: 'AI',
    description: '',
  },
  prompts: {
    label: 'Prompts',
    href: '/settings/ai/prompts',
    group: 'AI',
    description: 'Find the instructions behind a task and make them yours.',
  },
  connections: {
    label: 'Connections',
    href: '/settings/connections',
    group: null,
    description: 'Connect the accounts and services that help Sky work with you.',
  },
  'browser-automation': {
    label: 'Browser automation',
    href: '/settings/browser-automation',
    group: null,
    description: 'How Sky works with websites and signs in with your help.',
  },
  extensions: {
    label: 'Extensions',
    href: '/settings/extensions',
    group: null,
    description: 'Add-ons that bring more services and tools into Sky.',
  },
  'files-folders': {
    label: 'Files & folders',
    href: '/settings/notebook/files-folders',
    group: 'Notebook',
    description: 'Where your notes and attachments live, your editor, and where saved items open.',
  },
  'day-review': {
    label: 'Day review & catch-up',
    href: '/settings/notebook/day-review',
    group: 'Notebook',
    description: 'When Sky offers yesterday’s review, and optional recovery tools for travel and busy weeks.',
  },
  reminders: {
    label: 'Reminders',
    href: '/settings/notebook/reminders',
    group: 'Notebook',
    description: 'Keep unfinished reminders moving forward and drop stale ones automatically.',
  },
  advanced: {
    label: 'Advanced',
    href: '/settings/advanced',
    group: null,
    description: 'Inspect your configuration and where each setting comes from.',
  },
  experimental: {
    label: 'Experimental',
    href: '/settings/experimental',
    group: null,
    description: 'Features still taking shape. Try them early, and expect them to change.',
  },
  about: {
    label: 'About Sky',
    href: '/settings/about',
    group: null,
    description: 'Your version of Sky and the service keeping everything in sync.',
  },
} as const

export type SettingsSection = keyof typeof SETTINGS_PAGES
export type SettingsGroup = 'Me' | 'AI' | 'Notebook'

export const SPEECH_PAGES = [
  {
    id: 'file-transcription',
    label: 'File transcription',
    description: 'Turn speech in an imported audio or video file into a written transcript.',
  },
  {
    id: 'voice-chat',
    label: 'Voice chat',
    description: 'Have a two-way conversation with Sky. Choose the voice you hear on your next call.',
  },
  {
    id: 'dictation',
    label: 'Dictation',
    description: 'Tap the microphone beside a Day field to write with your voice. The words appear as you speak.',
  },
  {
    id: 'podcasts',
    label: 'Podcasts',
    description: 'Choose the two host voices Sky uses when recording a podcast episode.',
  },
] as const
export type SpeechPage = (typeof SPEECH_PAGES)[number]['id']
export const speechHref = (id: SpeechPage) => `${SETTINGS_PAGES.speech.href}/${id}`
export const fileProviderHref = (provider: string) => `${speechHref('file-transcription')}/${provider}`
export function fileProviderOf(path: string) {
  return (['openai', 'mistral', 'macwhisper'] as const).find((p) => fileProviderHref(p) === path.replace(/\/$/, ''))
}
export function speechPageOf(path: string) {
  const clean = path.replace(/\/$/, '')
  if (clean === '/settings/ai/transcription' || fileProviderOf(clean)) return SPEECH_PAGES[0]
  if (clean === '/settings/ai/voice' || clean === '/settings/voice') return SPEECH_PAGES[1]
  if (clean === '/settings/ai/podcasts' || clean === '/settings/podcasts') return SPEECH_PAGES[3]
  return SPEECH_PAGES.find((page) => speechHref(page.id) === clean)
}

export function settingsHref(section: SettingsSection): string {
  return SETTINGS_PAGES[section].href
}

export function settingsSectionOf(path: string): SettingsSection | null {
  if (path !== '/settings' && !path.startsWith('/settings/')) return null
  const clean = path.replace(/\/$/, '')
  for (const [id, page] of Object.entries(SETTINGS_PAGES)) {
    if (
      clean === page.href ||
      ((id === 'models' ||
        id === 'prompts' ||
        id === 'connections' ||
        id === 'browser-automation' ||
        id === 'extensions') &&
        clean.startsWith(`${page.href}/`))
    )
      return id as SettingsSection
  }
  if (clean === '/settings/ai' || clean === '/settings/decisions' || clean === '/settings/ai/decisions') return 'models'
  if (clean === '/settings/notebook') return 'files-folders'
  if (clean === '/settings/credentials/typesafe') return 'connections'
  if (clean === '/settings/credentials' || clean.startsWith('/settings/credentials/')) return 'browser-automation'
  if (clean === '/settings/appearance') return 'appearance'
  if (clean === '/settings/about-me' || clean === '/settings/me/about') return 'about-me'
  if (speechPageOf(clean)) return 'speech'
  if (clean === '/settings/writing-voice') return 'writing-voice'
  if (clean === '/settings/prompts' || clean.startsWith('/settings/prompts/')) return 'prompts'
  return 'appearance'
}

/** The connections that have a page of their own under Connections. */
export const CONNECTION_PAGES = [
  'beeper',
  'google',
  'notion',
  'slack',
  'typesafe',
  'anthropic',
  'openai',
  'gemini',
  'cerebras',
  'subq',
] as const
export type ConnectionPage = (typeof CONNECTION_PAGES)[number]

/** Each page's name, for the browser tab */
export const CONNECTION_PAGE_LABEL: Record<ConnectionPage, string> = {
  beeper: 'Beeper',
  google: 'Google',
  notion: 'Notion',
  slack: 'Slack',
  typesafe: 'TypeSafe',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
  cerebras: 'Cerebras',
  subq: 'SubQ',
}

export function connectionHref(page: ConnectionPage): string {
  return `${settingsHref('connections')}/${page}`
}

export function connectionPageOf(path: string): ConnectionPage | null {
  const clean = path.replace(/\/$/, '')
  if (clean === '/settings/credentials/typesafe') return 'typesafe'
  return CONNECTION_PAGES.find((page) => clean === connectionHref(page)) ?? null
}

export function promptHref(id?: string): string {
  return `${settingsHref('prompts')}${id ? `/${id.split('/').map(encodeURIComponent).join('/')}` : ''}`
}

export function promptIdOf(path: string): string | null {
  for (const root of [settingsHref('prompts'), '/settings/prompts']) {
    if (!path.startsWith(`${root}/`)) continue
    try {
      return decodeURIComponent(path.slice(root.length + 1))
    } catch {
      return null
    }
  }
  return null
}
