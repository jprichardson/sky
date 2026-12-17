import { AsyncLocalStorage } from 'node:async_hooks'
import {
  currentProfileName,
  KNOWN_PROVIDERS,
  PROFILES,
  resolveProfile,
  toolModel,
  type ModelProfile,
  type ResolvedModel,
} from '#shared/ai/models.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import { loadSkyConfig } from '#shared/config/loader.ts'
import type { SkyConfig } from '#shared/config/types.ts'
import { effectiveEffort } from '#universal/ai/effort.ts'
import { WritingVoiceError, type WriterModel } from './types.ts'

export const DEFAULT_WRITING_VOICE_PROFILE = 'default-fable-5.2-high'

/** Only keep the identity of the actual generation, never the provider's request options. */
export function writerModel({ model, providerOptions }: ResolvedModel): WriterModel {
  if (typeof model === 'string') return { model }
  const provider = model.provider.split('.')[0]!
  // The Gemini adapter reads "google". OpenAI-compatible hosts can use "openai" under their own names.
  const key = provider === 'gemini' ? 'google' : provider
  const effort = effectiveEffort({
    model: model.modelId,
    provider: provider === 'google' ? 'gemini' : provider,
    options: providerOptions?.[key] ?? providerOptions?.openai,
  })
  return { model: model.modelId, ...(effort && { effort }) }
}

// The draft store is shared by concurrent chats and Outbox. Keep the caller on this operation alone.
type WriterCall = { parent?: ResolvedModel; onModel?: (model: WriterModel) => void }
const caller = new AsyncLocalStorage<WriterCall>()

export function runGhostwriter<T>(call: WriterCall, fn: () => T): T {
  return caller.run(call, () => runWithUsageSource('me:voice', fn))
}

export function reportWriterModel(model: WriterModel): void {
  caller.getStore()?.onModel?.(model)
}

/** Read both the selection and its definition on each call, including in existing chats. */
export function createWritingVoiceModel(
  load: () => Pick<SkyConfig, 'ai'> = loadSkyConfig,
  resolve: (profile: ModelProfile) => ResolvedModel = resolveProfile,
): () => ResolvedModel {
  return () => {
    const { ai } = load()
    const parent = caller.getStore()?.parent
    if (parent) return toolModel('me_voice', parent, ai)
    const profiles = { ...PROFILES, ...ai.profiles }
    // A selection saved on a built-in that was since retired runs on its replacement.
    const name = currentProfileName(ai.writingVoiceProfile ?? DEFAULT_WRITING_VOICE_PROFILE, profiles)
    const profile = Object.hasOwn(profiles, name) ? profiles[name as keyof typeof profiles] : undefined
    if (
      !profile ||
      !(KNOWN_PROVIDERS as readonly string[]).includes(profile.provider) ||
      typeof profile.model !== 'string' ||
      !profile.model.trim()
    )
      throw new WritingVoiceError('Choose an available model configuration in Settings > Writing Voice.', 503)
    return resolve(profile as ModelProfile)
  }
}

export const writingVoiceModel = createWritingVoiceModel()
