import { createCerebras } from '@ai-sdk/cerebras'
import { createOpenAI } from '@ai-sdk/openai'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { keychainAuthFetch } from '#shared/ai/keychainAuthFetch.ts'
import { createModelFetch } from './modelFetch.ts'

/**
 * Cerebras provider for the Vercel AI SDK.
 *
 * Inkling uses the Cerebras adapter to replay reasoning between tool calls.
 * Existing Cerebras models use the OpenAI chat adapter. Both use the OS
 * keychain (Settings › Connections › Cerebras, or `sky secrets:set cerebras main`),
 * with CEREBRAS_API_KEY as a fallback, and is read on the first request by the shared
 * keychain fetch (../keychainAuthFetch.ts): a missing key fails on the first
 * call with where to add it, and storing the key needs no restart.
 */
export const CEREBRAS_BASE_URL = 'https://api.cerebras.ai/v1'
export const CEREBRAS_SECRET = { category: 'cerebras', name: 'main', env: 'CEREBRAS_API_KEY' } as const
export const INKLING_2_SMALL_MODEL = 'inkling-2-small'

export const MISSING_CEREBRAS_KEY =
  'No Cerebras API key. Add one under Settings › Connections › Cerebras, or run ' +
  `\`sky secrets:set ${CEREBRAS_SECRET.category} ${CEREBRAS_SECRET.name}\`, or set CEREBRAS_API_KEY.`

/** Give the AI SDK's bounded retries time to recover from a Cerebras minute-token throttle. */
function withCerebrasRateLimitRetry(base: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await base(input, init)
    if (response.status !== 429 || response.headers.has('retry-after') || response.headers.has('retry-after-ms')) {
      return response
    }
    const body = await response
      .clone()
      .text()
      .catch(() => '')
    if (!/\btokens per minute limit exceeded\b/i.test(body)) return response

    const resetMs = Math.ceil(Number(response.headers.get('x-ratelimit-reset-tokens-minute')) * 1_000)
    // A minute refills the bucket. The SDK only honors delays below 60 seconds.
    const headers = new Headers(response.headers)
    headers.set('retry-after-ms', String(resetMs > 0 && resetMs < 60_000 ? resetMs : 59_000))
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }) as typeof fetch
}

export function createCerebrasProvider(options: { secrets: SecretsProvider; fetch?: typeof fetch }) {
  const settings = {
    baseURL: CEREBRAS_BASE_URL,
    // The SDK insists on a key at construction; the real one rides in on the fetch.
    apiKey: 'keychain',
    fetch: keychainAuthFetch(
      options.secrets,
      CEREBRAS_SECRET,
      MISSING_CEREBRAS_KEY,
      withCerebrasRateLimitRetry(createModelFetch({ fetch: options.fetch })),
    ),
  }
  const openaiChat = createOpenAI({ name: 'cerebras', ...settings })
  const cerebrasChat = createCerebras(settings)
  return {
    chat(modelId: string) {
      return modelId === INKLING_2_SMALL_MODEL ? cerebrasChat.chat(modelId) : openaiChat.chat(modelId)
    },
  }
}

let _cerebras: ReturnType<typeof createCerebrasProvider> | null = null

/** The process-wide Cerebras provider, keyed from the OS keychain. */
export function cerebras(): ReturnType<typeof createCerebrasProvider> {
  _cerebras ??= createCerebrasProvider({ secrets: new KeychainSecretsProvider() })
  return _cerebras
}
