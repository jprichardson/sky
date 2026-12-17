import { assert, test } from '#test'
import { editableEffort, effortText, presetTitle } from './models/presets.ts'
import { modelsRoute, presetHref, roleHref, taskHref, toolHref, toolsHref } from './models/routes.ts'
import type { ProfileRow } from './settings.tsx'
import {
  connectionHref,
  connectionPageOf,
  fileProviderHref,
  fileProviderOf,
  promptHref,
  promptIdOf,
  settingsSectionOf,
  speechPageOf,
} from './settingsRoutes.ts'

test('settings routes resolve canonical paths, legacy redirects, speech pages, connections, and encoded prompts', () => {
  assert({
    given: 'legacy and canonical settings URLs across AI, credentials, speech, connections, and prompts',
    should: 'route every bookmark to its owning section and subpage without breaking legacy links',
    actual: {
      sections: [
        settingsSectionOf('/settings/credentials'),
        settingsSectionOf('/settings/credentials/typesafe'),
        settingsSectionOf('/settings/ai'),
        settingsSectionOf('/settings/decisions'),
        settingsSectionOf('/settings/ai/decisions'),
        settingsSectionOf('/settings/writing-voice'),
        settingsSectionOf('/settings/about-me'),
        settingsSectionOf('/settings/voice'),
        settingsSectionOf('/settings/ai/transcription'),
        settingsSectionOf('/settings/ai/podcasts'),
        settingsSectionOf('/settings/prompts/daily.md'),
        settingsSectionOf('/outside'),
      ],
      connections: [
        connectionPageOf('/settings/credentials/typesafe'),
        connectionPageOf(connectionHref('google')),
        connectionPageOf(connectionHref('beeper')),
        connectionPageOf(connectionHref('slack')),
        connectionPageOf('/settings/connections/unknown'),
      ],
      speech: [
        speechPageOf('/settings/ai/transcription')?.id,
        speechPageOf('/settings/voice')?.id,
        speechPageOf('/settings/ai/podcasts')?.id,
        fileProviderOf(fileProviderHref('macwhisper')),
        fileProviderOf('/settings/ai/speech/file-transcription/unknown'),
      ],
      prompts: [
        promptIdOf(promptHref('commands/all/summary/prompts/doc.prompt.md')),
        promptIdOf('/settings/prompts/a%20b/c.md'),
        promptIdOf('/settings/prompts/%E0%A4%A'),
      ],
    },
    expected: {
      sections: [
        'browser-automation',
        'connections',
        'models',
        'models',
        'models',
        'writing-voice',
        'about-me',
        'speech',
        'speech',
        'speech',
        'prompts',
        null,
      ],
      connections: ['typesafe', 'google', 'beeper', 'slack', null],
      speech: ['file-transcription', 'voice-chat', 'podcasts', 'macwhisper', undefined],
      prompts: ['commands/all/summary/prompts/doc.prompt.md', 'a b/c.md', null],
    },
  })
})

test('models routes and preset helpers resolve roles, tasks, library edits, and custom effort preservation', () => {
  const builtin: ProfileRow = {
    name: 'default-opus-5.5',
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    builtin: true,
    roles: ['Reasoning'],
    options: { effort: 'xhigh' },
  }
  const customEffort: ProfileRow = {
    name: 'custom-effort',
    provider: 'lm-studio',
    model: 'sample-model',
    builtin: false,
    roles: [],
    options: { reasoningEffort: 'none', temperature: 0.4 },
  }
  const fastTier: ProfileRow = {
    name: 'default-gpt-6.3-astra-fast',
    provider: 'openai',
    model: 'gpt-6.3-astra',
    builtin: true,
    roles: [],
    options: { serviceTier: 'fast' },
  }
  assert({
    given: 'models subroutes (including legacy decisions links and malformed URI) and built-in vs custom presets',
    should: 'resolve every subview cleanly and keep custom provider effort out of the standard effort picker',
    actual: {
      routes: [
        modelsRoute('/settings/ai/models'),
        modelsRoute('/settings/decisions'),
        modelsRoute('/settings/ai/models/presets/decisions'),
        modelsRoute('/settings/ai/models/presets/new'),
        modelsRoute(presetHref('default-sonnet-5.5')),
        modelsRoute(roleHref('reasoning')),
        modelsRoute(taskHref('meeting-summary')),
        modelsRoute(toolsHref),
        modelsRoute(toolHref('read_image')),
        modelsRoute('/settings/ai/models/presets/edit/%E0%A4%A'),
      ],
      titles: [presetTitle(builtin), presetTitle(customEffort), presetTitle(fastTier)],
      efforts: [
        [effortText(builtin, true), editableEffort(builtin)],
        [effortText(customEffort, true), editableEffort(customEffort)],
      ],
    },
    expected: {
      routes: [
        { view: 'assignments', detail: null },
        { view: 'assignments', detail: { kind: 'decisions' } },
        { view: 'library', detail: { kind: 'decisions' } },
        { view: 'library', detail: { kind: 'new' } },
        { view: 'library', detail: { kind: 'preset', name: 'default-sonnet-5.5' } },
        { view: 'assignments', detail: { kind: 'role', name: 'reasoning' } },
        { view: 'tasks', detail: { kind: 'task', name: 'meeting-summary' } },
        { view: 'tools', detail: null },
        { view: 'tools', detail: { kind: 'tool', name: 'read_image' } },
        { view: 'library', detail: null },
      ],
      titles: ['Claude Opus 5.5', 'custom-effort', 'GPT 6.3 Astra · Fast'],
      efforts: [
        ['X-high effort', 'xhigh'],
        ['Custom effort', undefined],
      ],
    },
  })
})
