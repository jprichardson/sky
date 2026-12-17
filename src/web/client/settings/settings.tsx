/**
 * Settings — the app's preferences, one short page per section.
 *
 * The sidebar swaps to the section list the way Explorer swaps to the
 * file tree. What a person changes here is written to
 * ~/.sky/config.jsonc through the service and applied on the spot:
 * theme and text size to this page, the voice to the next call. The
 * Advanced pane keeps the whole file readable — every key, its value,
 * and where it came from. Connections manages account integrations;
 * Browser automation manages password manager setup without exposing saved credentials.
 * Experimental holds opt-in features still taking shape.
 */

import { Button, SegmentedControl, Select, useMantineColorScheme } from '@mantine/core'
import { Fragment, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { TranscriptionSettings } from '#commands/all/audio/transcript/lib/models.ts'
import type { Effort } from '#universal/ai/effort.ts'
import type { PodcastSettings } from '#universal/ai/podcastVoices.ts'
import type { TaskAssignments } from '#universal/ai/tasks.ts'
import type { ToolAssignments } from '#universal/ai/toolAssignments.ts'
import type { AboutBuild } from '../../../service/handler/settings/build.ts'
import { ExtensionsPane, extensionSettingsTitle } from '../extensions/extensions.tsx'
import { WritingVoicePane } from '../writing/writingVoice.tsx'
import { AboutPane } from './AboutPane.tsx'
import { ModelsPane } from './models/ModelsPane.tsx'
import { ProofreadSettings } from './ProofreadSettings.tsx'
import { RemindersSettings } from './RemindersSettings.tsx'
import { AboutMePane } from './settingsAboutMe.tsx'
import { BeeperMain } from './settingsBeeper.tsx'
import { Block, mono, refusalOf, Row, UNREACHABLE } from './settingsBlocks.tsx'
import { BrowserAutomationMain } from './settingsBrowserAutomation.tsx'
import { ConnectionsPane, TypeSafeMain } from './settingsConnections.tsx'
import { DayReviewSettings } from './settingsDayReview.tsx'
import { GoogleMain } from './settingsGoogle.tsx'
import { NotionMain } from './settingsNotion.tsx'
import { PromptsMain } from './settingsPrompts.tsx'
import { ProviderKeyMain, providerKeyPageOf } from './settingsProviderKeys.tsx'
import { connectionPageOf, SETTINGS_PAGES, speechPageOf, type SettingsSection } from './settingsRoutes.ts'
import { SlackMain } from './settingsSlack.tsx'
import { TranscriptionPane } from './settingsTranscription.tsx'
import { DictationPane } from './speech/DictationPane.tsx'
import { PodcastPane } from './speech/PodcastPane.tsx'
import { SpeechAudioPane } from './speech/SpeechAudioPane.tsx'
import { VoiceChatPane } from './speech/VoiceChatPane.tsx'
import './settings.css'

// ── What the service answers (mirrors handler/settings/mod.ts) ──────

export type Theme = 'system' | 'light' | 'dark'
export type TextSize = 'default' | 'large'
export type OpenSavedTarget = 'browser' | 'code' | 'none'

export interface ModelRow {
  role: string
  label: string
  value: string
  profile: string
  chatEffort?: Effort | null
}

export interface ProfileRow {
  name: string
  builtin: boolean
  provider: string
  model: string
  baseUrl?: string
  contextWindow?: number
  options?: Record<string, unknown>
  roles: string[]
  tasks?: string[]
  tools?: string[]
  overrides?: boolean
}

export interface ConfigRow {
  key: string
  value: string | number | boolean | string[] | null
  source: 'file' | 'default' | 'env'
  via?: string
}

export interface ConfigView {
  path: string
  exists: boolean
  version: number
  sections: Array<{ id: string; title: string; rows: ConfigRow[] }>
}

export interface DecisionChoice {
  profile: string
  provider: 'typesafe' | 'subq'
  providerLabel: string
  model: string
  configured: boolean
}

export interface DecisionSettings {
  profile?: string
  provider: 'typesafe' | 'subq'
  providerLabel: string
  model: string
  locked: boolean
  configured: boolean
  choices?: DecisionChoice[]
}

export interface SettingsData {
  dayReview?: {
    idleHours: number
    autoRefreshSummaries?: boolean
    autoCloseDays?: boolean
    autoCloseAfterDays?: number
    meetingExpireDays?: number
    multiDayCatchUp?: boolean
  }
  reminders?: { autoRollover: boolean; expireDays: number }
  /** The Spelling & grammar page's two switches */
  proofread?: { spelling: boolean; grammar: boolean }
  decisions?: DecisionSettings
  transcription: TranscriptionSettings
  podcast?: PodcastSettings
  calendar: { classifyEvents: boolean }
  /** Each Google account's category, by lower-case email; an account not listed files as Professional */
  google?: { accountCategories: Record<string, 'Professional' | 'Personal'> }
  theme: Theme
  textSize: TextSize
  voice: { current: string; groups: { male: string[]; female: string[] } }
  models: ModelRow[]
  taskAssignments?: TaskAssignments
  toolAssignments?: ToolAssignments
  profiles: ProfileRow[]
  writingVoice: { profile: string; choices: Array<{ value: string; label: string }> }
  providers: string[]
  memoryNotes: number
  notebook: {
    dir: string
    userDataDir: string
    inputDir: string
    outputDir: string
    editor: string | null
    editors: string[]
    openSavedIn?: OpenSavedTarget
  }
  about: AboutBuild
  advanced: ConfigView
  /** The Experimental page's switches */
  experimental: { contextPreflight: boolean; outbox?: boolean; jevBrowser?: boolean }
}

// ── Talking to the service ──────────────────────────────────────────

const SETTING_CHANGED = 'sky:setting-changed'
const SETTINGS_READ = 'sky:settings-read'
type SettingChange = { key: string; value: string }
type ShellSettings = Pick<SettingsData, 'theme' | 'textSize' | 'experimental'>

function notifySettingChange(key: string, value: string): void {
  window.dispatchEvent(new CustomEvent<SettingChange>(SETTING_CHANGED, { detail: { key, value } }))
}

/** One preference into the file. Resolves to null, or to what went wrong. */
export async function saveSetting(key: string, value: string): Promise<string | null> {
  const r = await fetch('/settings/_api/set', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value }),
  }).catch(() => null)
  const refusal = await refusalOf(r)
  if (!refusal) notifySettingChange(key, value)
  return refusal
}

function reveal(target: 'dir' | 'userDataDir' | 'config'): void {
  void fetch('/settings/_api/reveal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target }),
  }).catch(() => {})
}

/** Text size is a page-wide zoom; the browsers Sky meets all carry it. */
export function applyTextSize(size: TextSize): void {
  document.body.style.zoom = size === 'large' ? '1.15' : ''
}

/** The sidebar entries that stay hidden until switched on under Experimental. */
export type SidebarExperiments = { outbox: boolean }

const SIDEBAR_EXPERIMENTS: Record<string, keyof SidebarExperiments> = {
  'experimental.outbox': 'outbox',
}

/**
 * Apply saved appearance at app start and keep the sidebar's opt-in
 * entries in sync with successful settings writes.
 */
export function useSettingsBoot(): SidebarExperiments {
  const { setColorScheme } = useMantineColorScheme()
  // Mantine returns a new setter on every render. The shell reads settings once per mount.
  const applySavedTheme = useEffectEvent((theme: Theme) => setColorScheme(theme === 'system' ? 'auto' : theme))
  const [sidebar, setSidebar] = useState<SidebarExperiments>({ outbox: false })
  useEffect(() => {
    let awaitingBoot = true
    const changed = new Set<keyof SidebarExperiments>()
    const apply = (data: ShellSettings) => {
      applySavedTheme(data.theme)
      applyTextSize(data.textSize)
      setSidebar((current) => {
        const outbox = changed.has('outbox') ? current.outbox : data.experimental?.outbox === true
        return outbox === current.outbox ? current : { outbox }
      })
    }
    const onRead = (event: Event) => {
      // An explicit Settings read, including recovery after a refused save, supersedes a slow startup read.
      awaitingBoot = false
      changed.clear()
      apply((event as CustomEvent<ShellSettings>).detail)
    }
    const onChange = (event: Event) => {
      const { key, value } = (event as CustomEvent<SettingChange>).detail
      const entry = SIDEBAR_EXPERIMENTS[key]
      if (!entry) return
      changed.add(entry)
      const on = value === 'true'
      setSidebar((current) => (current[entry] === on ? current : { ...current, [entry]: on }))
    }
    window.addEventListener(SETTING_CHANGED, onChange)
    window.addEventListener(SETTINGS_READ, onRead)
    fetch('/settings/_api/settings')
      .then((r) => (r.ok ? (r.json() as Promise<SettingsData>) : null))
      .then((data) => {
        if (awaitingBoot && data) apply(data)
      })
      .catch(() => {})
    return () => {
      awaitingBoot = false
      window.removeEventListener(SETTING_CHANGED, onChange)
      window.removeEventListener(SETTINGS_READ, onRead)
    }
  }, [])
  return sidebar
}

export function useSettings(section?: SettingsSection) {
  const [data, setData] = useState<SettingsData | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const latestRead = useRef(0)

  const reload = useCallback(() => {
    const read = ++latestRead.current
    return fetch('/settings/_api/settings')
      .then(async (r) => {
        if (r.ok) {
          const saved = (await r.json()) as SettingsData
          if (read !== latestRead.current) return
          setData(saved)
          const { theme, textSize, experimental } = saved
          window.dispatchEvent(
            new CustomEvent<ShellSettings>(SETTINGS_READ, { detail: { theme, textSize, experimental } }),
          )
          setNote(null)
        } else {
          const body = (await r.json().catch(() => ({}))) as { message?: string }
          if (read === latestRead.current) setNote(body.message ?? `The service answered ${r.status}.`)
        }
      })
      .catch(() => {
        if (read === latestRead.current) setNote(UNREACHABLE)
      })
  }, [])

  useEffect(() => {
    void reload()
  }, [reload, section])

  /** Applies the change to the page at once; the file follows, or the page falls back. */
  const change = useCallback(
    (key: string, value: string, patch: (data: SettingsData) => SettingsData) => {
      setData((current) => (current ? patch(current) : current))
      void saveSetting(key, value).then((refusal) => {
        if (!refusal) return
        setNote(refusal)
        reload()
      })
    },
    [reload],
  )

  return { data, note, change, reload }
}

// ── The panes ───────────────────────────────────────────────────────

function AppearancePane({ data, change }: { data: SettingsData; change: ReturnType<typeof useSettings>['change'] }) {
  const { setColorScheme } = useMantineColorScheme()
  return (
    <Block>
      <Row label="Theme" sub="Follow the system, or pick one.">
        <SegmentedControl
          value={data.theme}
          onChange={(value) => {
            const theme = value as Theme
            setColorScheme(theme === 'system' ? 'auto' : theme)
            change('web.theme', theme, (current) => ({ ...current, theme }))
          }}
          data={[
            { value: 'system', label: 'System' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
      </Row>
      <Row label="Text size" sub="Everything scales together." last>
        <SegmentedControl
          value={data.textSize}
          onChange={(value) => {
            const textSize = value as TextSize
            applyTextSize(textSize)
            change('web.textSize', textSize, (current) => ({ ...current, textSize }))
          }}
          data={[
            { value: 'default', label: 'Default' },
            { value: 'large', label: 'Larger' },
          ]}
        />
      </Row>
    </Block>
  )
}

/** Features still taking shape. Each row is one switch, in plain words, with what it costs to try. */
function ExperimentalPane({ data, change }: { data: SettingsData; change: ReturnType<typeof useSettings>['change'] }) {
  const on = data.experimental.contextPreflight
  return (
    <Block>
      <Row
        label="Jev preflight for notebook context"
        sub="Before a chat reads your notebook, Jev checks whether the message needs it. When Jev is confident it does not, the reply skips the reading. Needs your TypeSafe API key, under Connections. Each turn’s context story shows what Jev judged."
      >
        <SegmentedControl
          value={on ? 'on' : 'off'}
          onChange={(value) => {
            const contextPreflight = value === 'on'
            change('experimental.contextPreflight', String(contextPreflight), (current) => ({
              ...current,
              experimental: { ...current.experimental, contextPreflight },
            }))
          }}
          data={[
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
          ]}
        />
      </Row>
      <Row
        label="Jev drives the browser"
        sub="Off by default: when Sky does a task in the browser, GPT 6.1 Sol (Ultrafast) reads the page and makes each move, or your reasoning model if you have no OpenAI key. On, Jev picks each move from a table of what is on the page, and your reasoning model reads the page when Jev is stuck, types into fields, checks the files, and writes the report. Needs your TypeSafe API key, under Connections."
      >
        <SegmentedControl
          aria-label="Jev drives the browser"
          value={data.experimental.jevBrowser === true ? 'on' : 'off'}
          onChange={(value) => {
            const jevBrowser = value === 'on'
            change('experimental.jevBrowser', String(jevBrowser), (current) => ({
              ...current,
              experimental: { ...current.experimental, jevBrowser },
            }))
          }}
          data={[
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
          ]}
        />
      </Row>
      <Row label="Outbox" sub="Show Outbox in the sidebar to review replies Sky drafts for your messages." last>
        <SegmentedControl
          aria-label="Outbox"
          value={data.experimental.outbox === true ? 'on' : 'off'}
          onChange={(value) => {
            const outbox = value === 'on'
            change('experimental.outbox', String(outbox), (current) => ({
              ...current,
              experimental: { ...current.experimental, outbox },
            }))
          }}
          data={[
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On' },
          ]}
        />
      </Row>
    </Block>
  )
}

function FilesFoldersPane({ data, change }: { data: SettingsData; change: ReturnType<typeof useSettings>['change'] }) {
  const { notebook } = data
  return (
    <>
      <Block head="Where things live">
        <Row label="Your notebook" sub="Every note, as plain files.">
          {mono(notebook.dir)}
          <Button size="sm" onClick={() => reveal('dir')}>
            Show in Finder
          </Button>
        </Row>
        <Row label="Attachments and data" sub="Images, recordings, Sky’s working files." last>
          {mono(notebook.userDataDir)}
          <Button size="sm" onClick={() => reveal('userDataDir')}>
            Show in Finder
          </Button>
        </Row>
      </Block>
      <Block head="Files">
        <Row label="Open files with" sub="For links that open a file outside Sky.">
          <Select
            size="sm"
            aria-label="Editor"
            data={notebook.editors}
            value={notebook.editor && notebook.editors.includes(notebook.editor) ? notebook.editor : null}
            placeholder={notebook.editor ?? 'Not set'}
            onChange={(value) => {
              if (!value) return
              change('editor', value, (current) => ({
                ...current,
                notebook: { ...current.notebook, editor: value },
              }))
            }}
          />
        </Row>
        <Row label="Open saved items in" sub="Where email (Sky/Follow) and Slack saved items open after capture.">
          <SegmentedControl
            aria-label="Open saved items in"
            value={notebook.openSavedIn ?? 'browser'}
            onChange={(value) => {
              const openSavedIn = value as OpenSavedTarget
              change('openSavedIn', openSavedIn, (current) => ({
                ...current,
                notebook: { ...current.notebook, openSavedIn },
              }))
            }}
            data={[
              { value: 'browser', label: 'Browser' },
              { value: 'code', label: 'Code' },
              { value: 'none', label: 'None' },
            ]}
          />
        </Row>
        <Row label="Save exports to" sub="PDFs, images, transcripts.">
          {mono(notebook.outputDir)}
        </Row>
        <Row label="Look for dropped files in" sub="When a command asks for a file and you don’t name one." last>
          {mono(notebook.inputDir)}
        </Row>
      </Block>
    </>
  )
}

function AdvancedPane({ data }: { data: SettingsData }) {
  const view = data.advanced
  return (
    <>
      <p className="sky-set-lead">
        For people who set Sky up by hand. These live in <code>{view.path}</code> — read them here, change them in the
        file. A value marked <em>default</em> is not in the file.
      </p>
      <Block head={view.exists ? `config.jsonc · version ${view.version}` : 'config.jsonc — not written yet'}>
        {view.sections.map((section) => (
          <Fragment key={section.id}>
            <div className="sky-set-adv-label">{section.title}</div>
            {section.rows.map((row) => (
              <Fragment key={row.key}>
                <div className="sky-set-adv-row" data-source={row.source}>
                  <span className="sky-set-adv-key">{row.key}</span>
                  <span className="sky-set-adv-value">
                    {row.value === null ? (
                      <span className="sky-set-unset">not set</span>
                    ) : Array.isArray(row.value) ? (
                      row.value.length === 0 ? (
                        <span className="sky-set-unset">none</span>
                      ) : (
                        <ul>
                          {row.value.map((item, i) => (
                            <li key={i}>{item}</li>
                          ))}
                        </ul>
                      )
                    ) : (
                      String(row.value)
                    )}
                  </span>
                  <span className="sky-set-adv-source">
                    {row.source === 'env' ? `env · ${row.via}` : row.source === 'default' ? 'default' : ''}
                  </span>
                </div>
              </Fragment>
            ))}
          </Fragment>
        ))}
        <div className="sky-set-foot">
          <Button size="sm" onClick={() => reveal('config')}>
            Open config file
          </Button>
        </div>
      </Block>
    </>
  )
}

// ── The page ────────────────────────────────────────────────────────

export function SettingsMain({
  section,
  path,
  navigate,
  back,
}: {
  section: SettingsSection
  path: string
  navigate: (to: string, replace?: boolean) => void
  back: { label: string; onClick: () => void }
}) {
  const { data, note, change, reload } = useSettings(section)
  useEffect(() => {
    if (section !== 'speech') return
    const refresh = () => void reload()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [section, reload])
  const page = SETTINGS_PAGES[section]
  const speech = section === 'speech' ? speechPageOf(path) : undefined
  const extension = section === 'extensions' ? extensionSettingsTitle(path) : undefined
  const heading = speech ?? page
  const parent = extension
    ? { label: SETTINGS_PAGES.extensions.label, onClick: () => navigate(SETTINGS_PAGES.extensions.href) }
    : speech
      ? { label: SETTINGS_PAGES.speech.label, onClick: () => navigate(SETTINGS_PAGES.speech.href) }
      : back
  if (section === 'browser-automation') return <BrowserAutomationMain navigate={navigate} back={back} />
  if (section === 'prompts') return <PromptsMain path={path} navigate={navigate} back={back} />
  if (section === 'connections' && connectionPageOf(path) === 'beeper') return <BeeperMain navigate={navigate} />
  if (section === 'connections' && connectionPageOf(path) === 'slack') return <SlackMain navigate={navigate} />
  if (section === 'connections' && connectionPageOf(path) === 'google')
    return <GoogleMain navigate={navigate} settings={data} onSettingsChanged={reload} />
  if (section === 'connections' && connectionPageOf(path) === 'notion') return <NotionMain navigate={navigate} />
  if (section === 'connections' && connectionPageOf(path) === 'typesafe') return <TypeSafeMain navigate={navigate} />
  const keyPage = section === 'connections' ? providerKeyPageOf(path) : null
  // Keyed by provider, so going from one provider's page to another starts fresh.
  if (keyPage)
    return (
      <Fragment key={keyPage}>
        <ProviderKeyMain provider={keyPage} navigate={navigate} />
      </Fragment>
    )

  return (
    <div className="sky-main" data-settings-section={section}>
      <header className="sky-head">
        <Button size="sm" onClick={parent.onClick} style={{ marginLeft: -10 }}>
          ‹ {parent.label}
        </Button>
        <span className="sky-set-breadcrumb">
          Settings
          {page.group && (
            <>
              <span aria-hidden="true"> / </span>
              {page.group}
            </>
          )}
        </span>
      </header>

      <div className="sky-scroll">
        <div className="sky-col sky-set" data-section={section}>
          <div className="sky-set-heading">
            <h1>{extension ?? heading.label}</h1>
            {!extension && heading.description && <p>{heading.description}</p>}
          </div>
          {note && section !== 'about' && <div className="sky-condensed">— {note} —</div>}
          {section === 'speech' ? (
            !data ? (
              note ? (
                <Button onClick={() => void reload()}>Reload speech settings</Button>
              ) : (
                <p role="status">Loading speech settings…</p>
              )
            ) : speech?.id === 'file-transcription' ? (
              <TranscriptionPane settings={data.transcription} path={path} reload={reload} navigate={navigate} />
            ) : speech?.id === 'voice-chat' ? (
              <VoiceChatPane data={data} reload={reload} />
            ) : speech?.id === 'dictation' ? (
              <DictationPane settings={data.transcription} navigate={navigate} />
            ) : speech?.id === 'podcasts' ? (
              <PodcastPane data={data} reload={reload} navigate={navigate} />
            ) : (
              <SpeechAudioPane data={data} navigate={navigate} />
            )
          ) : section === 'models' ? (
            <ModelsPane data={data} path={path} navigate={navigate} reload={reload} loadError={Boolean(note)} />
          ) : section === 'about-me' ? (
            <AboutMePane memoryNotes={data?.memoryNotes ?? 0} />
          ) : section === 'about' ? (
            <AboutPane about={data?.about} />
          ) : (
            data &&
            (section === 'experimental' ? (
              <ExperimentalPane data={data} change={change} />
            ) : section === 'appearance' ? (
              <AppearancePane data={data} change={change} />
            ) : section === 'writing-voice' ? (
              <WritingVoicePane
                model={data.writingVoice}
                onModelChange={(profile) =>
                  change('ai.writingVoiceProfile', profile, (current) => ({
                    ...current,
                    writingVoice: { ...current.writingVoice, profile },
                  }))
                }
              />
            ) : section === 'extensions' ? (
              <ExtensionsPane path={path} navigate={navigate} />
            ) : section === 'connections' ? (
              <ConnectionsPane navigate={navigate} />
            ) : section === 'files-folders' ? (
              <FilesFoldersPane data={data} change={change} />
            ) : section === 'day-review' ? (
              <DayReviewSettings dayReview={data.dayReview} change={change} />
            ) : section === 'spelling-grammar' ? (
              <ProofreadSettings
                proofread={data.proofread ?? { spelling: true, grammar: true }}
                change={change}
                navigate={navigate}
              />
            ) : section === 'reminders' ? (
              <RemindersSettings
                reminders={data.reminders ?? { autoRollover: true, expireDays: 3 }}
                change={change}
                navigate={navigate}
              />
            ) : (
              <AdvancedPane data={data} />
            ))
          )}
        </div>
      </div>
    </div>
  )
}
