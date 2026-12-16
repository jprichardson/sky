import type { ThreadSettings } from '#service/handler/chat/mod.ts'
import { assert, test } from '#test'
import type { EffortOverride } from '#universal/ai/effort.ts'
import { differentChoice, nextChoices } from './defaultChoice.ts'

function pick(current: string, effort: EffortOverride = 'default'): ThreadSettings {
  return {
    model: {
      current,
      default: 'starter',
      choices: ['starter', 'atlas'].map((name) => ({
        name,
        label: name,
        provider: 'Test',
        roles: [],
        effort: { default: 'medium', levels: ['low', 'medium', 'high'] },
      })),
    },
    defaultEffort: null,
    effort,
    saves: true,
    modelSettingsLocked: false,
    kept: null,
    documents: null,
    contextTokens: 0,
  }
}

test('the shortcut compares the effort people see and saves only actual overrides', () => {
  assert({
    given: 'a matching level, a new preset, an override and a return to the shared preset',
    should: 'hide unchanged choices and distinguish using the preset from saving a specific level',
    actual: [
      differentChoice(pick('starter', 'medium')),
      differentChoice(pick('atlas', 'medium')),
      differentChoice(pick('atlas', 'high')),
      differentChoice({ ...pick('starter', 'high'), defaultEffort: 'high' }),
      differentChoice({ ...pick('starter'), defaultEffort: 'high' }),
    ],
    expected: [
      null,
      { profile: 'atlas', effort: null },
      { profile: 'atlas', effort: 'high' },
      null,
      { profile: 'starter', effort: null },
    ],
  })
})

test('the suggestion appears once when an alternative reaches three of the last five chats', () => {
  const suggestions = (...choices: ThreadSettings[]) => {
    let recent: (string | null)[] = []
    return choices.flatMap((settings, index) => {
      const { history, suggest } = nextChoices(recent, settings)
      recent = history
      return suggest ? [index + 1] : []
    })
  }
  const usual = pick('starter')
  const atlas = pick('atlas')
  const high = pick('starter', 'high')
  assert({
    given: 'varying effort on an alternative model, or repeated effort changes on the default model',
    should: 'include ordinary chats in the window and let older choices expire',
    actual: [
      suggestions(atlas, usual, pick('atlas', 'high'), usual, atlas, atlas, atlas),
      suggestions(atlas, atlas, usual, usual, usual, atlas),
      suggestions(high, pick('starter', 'low'), high, high, high),
      suggestions(usual, usual, usual),
    ],
    expected: [[5], [], [4], []],
  })
})
