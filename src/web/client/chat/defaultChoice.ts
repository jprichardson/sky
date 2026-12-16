import type { ThreadSettings } from '#service/handler/chat/mod.ts'
import type { Effort } from '#universal/ai/effort.ts'

export interface ChatDefault {
  profile: string
  effort: Effort | null
  inherit?: boolean
}

export function savedDefault(settings: ThreadSettings): ChatDefault {
  return { profile: settings.model.default, effort: settings.defaultEffort ?? null }
}

/** Choosing the level the preset already uses needn't pin it against later preset edits. */
export function differentChoice(settings: ThreadSettings): ChatDefault | null {
  const { current, choices } = settings.model
  const choice = choices.find((item) => item.name === current)
  if (!choice) return null
  const preset = choice.effort?.default ?? null
  const level = settings.effort && settings.effort !== 'default' ? settings.effort : preset
  if (current === settings.model.default && level === (settings.defaultEffort ?? preset)) return null
  return { profile: current, effort: level === preset ? null : level }
}

const HISTORY = 'sky-chat-default-choices'

/** A changed model counts across effort levels. On the usual model, count each effort separately. */
export function nextChoices(recent: (string | null)[], settings: ThreadSettings) {
  const choice = differentChoice(settings)
  const key =
    choice &&
    (choice.profile === settings.model.default
      ? JSON.stringify([choice.profile, choice.effort])
      : JSON.stringify([choice.profile]))
  const history = [...recent, key].slice(-5)
  const count = (items: (string | null)[]) => items.filter((item) => item === key).length
  // Only surface the shortcut on crossing the threshold, even if they keep choosing it.
  return { history, suggest: key !== null && count(history) >= 3 && count(recent) < 3 }
}

/** Called on the first accepted message. Store only choices, never messages or thread identifiers. */
export function recordChoice(settings: ThreadSettings): boolean {
  if (settings.modelSettingsLocked || !settings.saves) return false
  try {
    let recent: unknown
    try {
      recent = JSON.parse(localStorage.getItem(HISTORY) ?? '[]')
    } catch {
      recent = []
    }
    const { history, suggest } = nextChoices(Array.isArray(recent) ? recent.slice(-5) : [], settings)
    localStorage.setItem(HISTORY, JSON.stringify(history))
    return suggest
  } catch {
    // Browser storage is optional. The explicit action still works without it.
    return false
  }
}

export function clearChoices() {
  try {
    localStorage.removeItem(HISTORY)
  } catch {
    // The service has already saved the preference.
  }
}
