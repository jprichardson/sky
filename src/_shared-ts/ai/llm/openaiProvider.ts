import { createOpenAI } from '@ai-sdk/openai'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { withOpenAITokenCount } from '#shared/ai/inputTokenLimit.ts'
import { keychainAuthFetch, readKey } from '#shared/ai/keychainAuthFetch.ts'
import { modelTransport, sharingModels } from '../sharedInference.ts'
import { createModelFetch } from './modelFetch.ts'
import { withOpenAIStreaming } from './openaiStreamFetch.ts'

/** OpenAI's key: the keychain's, stored under Settings › Connections › OpenAI, else OPENAI_API_KEY from src/.env. */
export const OPENAI_SECRET = { category: 'openai', name: 'main', env: 'OPENAI_API_KEY' } as const

export const MISSING_OPENAI_KEY =
  'No OpenAI API key. Add one under Settings › Connections › OpenAI, or run `sky secrets:set openai main`.'

const keychain = new KeychainSecretsProvider()

export const openai = createOpenAI({
  // The SDK insists on a key at construction; the real one rides in on the fetch.
  apiKey: 'keychain',
  fetch: keychainAuthFetch(
    keychain,
    OPENAI_SECRET,
    MISSING_OPENAI_KEY,
    // A plain request goes out streamed (`openaiStreamFetch.ts`), so its connection is never quiet for long.
    withOpenAITokenCount(withOpenAIStreaming(createModelFetch())),
  ),
})

/** The key itself, for the openai package's clients: voice calls, transcription, images. */
export function openaiKey(secrets: SecretsProvider = keychain): Promise<string> {
  return readKey(secrets, OPENAI_SECRET, MISSING_OPENAI_KEY)
}

/** Limit the relay to approved HTTP clients. Realtime session keys must stay separate. */
export async function openaiMediaOptions() {
  return sharingModels('openai')
    ? { apiKey: 'shared', fetch: modelTransport(), maxRetries: 0 }
    : { apiKey: await openaiKey() }
}
