import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { getMacWhisperModels } from '#commands/all/audio/transcript/lib/macwhisper.ts'
import { preferredVoice, VOICE_GROUPS } from '#commands/lib/voice/sessionConfig.ts'
import { DIR_AI_MEMORY, DIR_CODE } from '#config'
import * as notebookConfig from '#config'
import { ensureReminderExpungeAutomation } from '#lib/nbfs/reminderExpungeSetup.ts'
import { podcastSampleWav } from '#lib/podcast/sample.ts'
import { speakSample } from '#lib/podcast/speak.ts'
import { isCommandAvailable } from '#lib/sys/mod.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { createWritingLessons } from '#lib/writingVoice/runtime.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import { hasKey } from '#shared/ai/keychainAuthFetch.ts'
import { GEMINI_SECRET } from '#shared/ai/llm/geminiProvider.ts'
import { PROVIDER_KEYS, type ProviderKeyId } from '#shared/ai/llm/providerKeys.ts'
import { KNOWN_PROVIDERS, PROFILES, ROLES } from '#shared/ai/models.ts'
import { TYPESAFE_SECRET } from '#shared/ai/typesafe/client.ts'
import { loadSkyConfig, readSkyConfigFile, remindersConfig, SKY_CONFIG_PATH } from '#shared/config/loader.ts'
import { removeConfigValue, setConfigValue, setConfigValues } from '#shared/config/write.ts'
import { createPromptCatalog } from '#shared/prompts/load.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createBuildReader } from './build.ts'
import { createAboutMeHost } from './createAboutMeHost.ts'
import { createBrowserAutomationHost } from './createBrowserAutomationHost.ts'
import { createConnectionsHost } from './createConnectionsHost.ts'
import {
  BOOLEAN_KEYS,
  choiceLabel,
  NUMBER_KEYS,
  PROVIDER_LABEL,
  ROLE_LABEL,
  SETTABLE_KEYS,
  type ModelRow,
  type RevealTarget,
  type SettingsRoutesOptions,
} from './mod.ts'

const run = promisify(execFile)

/** Editors worth looking for; the configured one joins the list either way. */
const EDITOR_CANDIDATES = ['code', 'cursor', 'zed', 'subl', 'typora', 'marktext', 'obsidian']

/** The settings page over the real machine: the file, the preferences, the keychain, git, Finder. */
export function createSettingsHost(): SettingsRoutesOptions {
  const connections = createConnectionsHost()
  return {
    macWhisperModels: getMacWhisperModels,
    podcastSample: (request, signal) =>
      podcastSampleWav(
        request,
        path.join(notebookConfig.DIR_STATE, 'podcast', 'samples'),
        async (req) => {
          if (!(await hasKey(connections.secrets, GEMINI_SECRET))) {
            throw new Error(
              'No Gemini API key. Add one under Settings › Connections › Gemini, then play the sample again.',
            )
          }
          try {
            return await speakSample(req)
          } catch (error) {
            const message = (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, '')
            await logAIError({ source: 'settings:podcast-sample', stage: 'sample', message })
            throw new Error(`${message}.`)
          }
        },
        signal,
      ),
    load: () => ({
      path: SKY_CONFIG_PATH,
      home: os.homedir(),
      config: loadSkyConfig(),
      file: readSkyConfigFile(),
      env: process.env,
    }),
    hasProviderKey: (provider) =>
      provider === 'typesafe'
        ? hasKey(connections.secrets, TYPESAFE_SECRET)
        : provider in PROVIDER_KEYS
          ? hasKey(connections.secrets, PROVIDER_KEYS[provider as ProviderKeyId].secret)
          : Promise.resolve(false),
    voices: () => ({ current: preferredVoice(), groups: VOICE_GROUPS }),
    models: (): ModelRow[] =>
      Object.entries(ROLES).map(([role, profileName]) => {
        const profile = PROFILES[profileName]
        return {
          role,
          label: ROLE_LABEL[role] ?? role,
          value: `${choiceLabel(profileName, PROFILES)} · ${PROVIDER_LABEL[profile.provider] ?? profile.provider}`,
          profile: profileName,
        }
      }),
    builtinProfiles: () =>
      Object.entries(PROFILES).map(([name, profile]) => ({
        name,
        provider: profile.provider,
        model: profile.model,
        ...(profile.label ? { label: profile.label } : {}),
        ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
        ...(profile.contextWindow ? { contextWindow: profile.contextWindow } : {}),
        ...(profile.options ? { options: profile.options as Record<string, unknown> } : {}),
      })),
    providers: () => [...KNOWN_PROVIDERS],
    writeProfile: (name, profile) => {
      setConfigValue(['ai', 'profiles', name], profile)
      return Promise.resolve()
    },
    deleteProfile: (name) => {
      removeConfigValue(['ai', 'profiles', name])
      return Promise.resolve()
    },
    writeTaskAssignment: async (id, assignment) => {
      const path = ['ai', 'taskAssignments', id]
      if (assignment) setConfigValue(path, assignment)
      else if (readSkyConfigFile()?.parsed.ai?.taskAssignments?.[id] !== undefined) removeConfigValue(path)
    },
    writeToolAssignment: async (id, assignment) => {
      const path = ['ai', 'toolAssignments', id]
      if (assignment) setConfigValue(path, assignment)
      else if (readSkyConfigFile()?.parsed.ai?.toolAssignments?.[id] !== undefined) removeConfigValue(path)
    },
    editors: async () => {
      const present = await Promise.all(EDITOR_CANDIDATES.map(async (c) => ((await isCommandAvailable(c)) ? c : null)))
      const editors = present.filter((c): c is string => c !== null)
      const configured = loadSkyConfig().editor
      if (configured && !editors.includes(configured)) editors.unshift(configured)
      return editors
    },
    memoryNotes: async () => {
      try {
        return (await readdir(DIR_AI_MEMORY)).filter((name) => name.endsWith('.md')).length
      } catch {
        return 0
      }
    },
    ...createBuildReader(DIR_CODE),
    updates: { install: currentInstallation(), headless: notebookConfig.HEADLESS },
    write: async (key, value, rolePreset, chat) => {
      setConfigValues([
        {
          path: [...SETTABLE_KEYS[key]],
          value: chat?.inherit
            ? undefined
            : BOOLEAN_KEYS.has(key)
              ? value === 'true'
              : NUMBER_KEYS.has(key)
                ? Number(value)
                : value,
        },
        ...(chat ? [{ path: ['ai', 'chatEffort'], value: chat.effort }] : []),
        ...(rolePreset ? [{ path: ['ai', 'profiles', value], value: rolePreset }] : []),
      ])
      if (key === 'reminders.expireDays' || key === 'reminders.autoRollover') {
        const next = remindersConfig(loadSkyConfig())
        if (next.autoRollover && next.expireDays > 0) {
          await ensureReminderExpungeAutomation(
            notebookConfig.DIR_AUTOMATIONS,
            notebookConfig.DIR_STATE,
            PlainDate.today().ymd,
            { force: true },
          ).catch(() => {})
        }
      }
    },
    writeAccountCategory: (email, category) => {
      setConfigValue(['google', 'accountCategories', email], category)
      return Promise.resolve()
    },
    connections,
    browserAutomation: createBrowserAutomationHost(),
    aboutMe: createAboutMeHost(notebookConfig),
    prompts: createPromptCatalog(),
    writingVoice: createWritingLessons(notebookConfig),
    reveal: async (target: RevealTarget) => {
      if (process.platform !== 'darwin') throw new Error('Reveal works on macOS only for now.')
      const config = loadSkyConfig()
      const at = target === 'dir' ? config.dir : target === 'userDataDir' ? config.userDataDir : SKY_CONFIG_PATH
      await run('open', [at])
    },
  }
}
