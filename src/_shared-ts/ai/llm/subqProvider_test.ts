import { generateText } from 'ai'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { noul } from '#shared/ai/decisions.ts'
import { assert, test } from '#test'
import { withShippedConfig } from '#test/shippedConfig.ts'
import { getProfile, resolveProfile } from '../models.ts'
import {
  createSubQDecisionClient,
  createSubQProvider,
  MISSING_SUBQ_KEY,
  SUBQ_BASE_URL,
  SUBQ_ORIGIN,
  SUBQ_SAVANT_MODEL,
  SUBQ_SNAP_MODEL,
} from './subqProvider.ts'

withShippedConfig()

test('createSubQProvider signs Chat Completions requests, drops sampling overrides, and sends reasoning_effort', async () => {
  const secrets = new TestSecretsProvider({ 'subq/main': createSecret('sk-atlas-subq-key') })
  const calls: Array<{
    url: string
    auth: string | null
    reasoningEffort: unknown
    temperature: unknown
    maxTokens: unknown
  }> = []
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    const body = JSON.parse(String(init?.body)) as {
      reasoning_effort?: unknown
      temperature?: unknown
      max_tokens?: unknown
    }
    calls.push({
      url: String(input),
      auth: headers.get('authorization'),
      reasoningEffort: body.reasoning_effort,
      temperature: body.temperature,
      maxTokens: body.max_tokens,
    })
    return Response.json({
      id: 'chatcmpl-atlas',
      object: 'chat.completion',
      created: 1_796_350_000,
      model: SUBQ_SAVANT_MODEL,
      choices: [{ index: 0, message: { role: 'assistant', content: 'Atlas is ready.' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 45,
        total_tokens: 165,
        prompt_tokens_details: { cached_tokens: 80 },
        completion_tokens_details: { reasoning_tokens: 30 },
      },
    })
  }) as typeof fetch

  const provider = createSubQProvider({ secrets, fetch: fetchFn })
  const model = provider.chat(SUBQ_SAVANT_MODEL)

  assert({
    given: 'a SubQ chat model',
    should: 'carry the requested id and subq.chat provider identity',
    actual: [model.modelId, model.provider],
    expected: [SUBQ_SAVANT_MODEL, 'subq.chat'],
  })

  const profile = getProfile('default-subq-savant-1.4', { models: { strong: '', fast: '', transcription: '' } })
  const high = await generateText({
    ...resolveProfile(profile, { temperature: 0, maxOutputTokens: 2048 }),
    model,
    maxRetries: 0,
    prompt: 'Ping Atlas.',
  })
  const max = await generateText({
    ...resolveProfile(profile, { effort: 'max', temperature: 0.2 }),
    model,
    maxRetries: 0,
    prompt: 'Ping Atlas deeply.',
  })

  assert({
    given: 'default-subq-savant-1.4 at default high and overridden to max with caller temperature',
    should:
      'hit Chat Completions with Bearer auth, omit temperature, send max_tokens and reasoning_effort, and read cached usage',
    actual: {
      calls,
      texts: [high.text, max.text],
      cached: high.usage.inputTokenDetails?.cacheReadTokens,
      reasoning: high.usage.outputTokenDetails?.reasoningTokens,
    },
    expected: {
      calls: [
        {
          url: `${SUBQ_BASE_URL}/chat/completions`,
          auth: 'Bearer sk-atlas-subq-key',
          reasoningEffort: 'high',
          temperature: undefined,
          maxTokens: 2048,
        },
        {
          url: `${SUBQ_BASE_URL}/chat/completions`,
          auth: 'Bearer sk-atlas-subq-key',
          reasoningEffort: 'max',
          temperature: undefined,
          maxTokens: undefined,
        },
      ],
      texts: ['Atlas is ready.', 'Atlas is ready.'],
      cached: 80,
      reasoning: 30,
    },
  })
})

test('createSubQDecisionClient signs /v1/systemone requests and fails before network when no key is stored', async () => {
  const emptySecrets = new TestSecretsProvider()
  let networkCalls = 0
  const missingClient = createSubQDecisionClient({
    secrets: emptySecrets,
    fetch: (async () => {
      networkCalls++
      return new Response('{}')
    }) as unknown as typeof fetch,
  })
  let missingCause = ''
  try {
    await missingClient.systemOne(
      { state: 'Atlas ping', questions: { ok: noul('Is it ok?') } },
      { retry: { maxRetries: 0 } },
    )
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause
    missingCause = cause instanceof Error ? cause.message : String(error)
  }

  const secrets = new TestSecretsProvider({ 'subq/main': createSecret('sk-atlas-subq-key') })
  const seen: Array<{ url: string; auth: string | null; model: string }> = []
  const client = createSubQDecisionClient({
    secrets,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization'), model: body.model })
      return Response.json({
        model: body.model,
        answers: { ok: { type: 'noul', noul: 0.94 } },
        usage: { input_tokens: 55, output_tokens: 0 },
      })
    }) as typeof fetch,
  })
  const result = await client.systemOne({ state: 'Atlas ping', questions: { ok: noul('Is it ok?') } })

  assert({
    given: 'a SubQ decision client without a key and then with subq/main stored',
    should: 'explain the missing key with zero network calls, then post the pinned Snap release with Bearer auth',
    actual: [missingCause, networkCalls, seen, result.answers.ok.noul],
    expected: [
      MISSING_SUBQ_KEY,
      0,
      [{ url: `${SUBQ_ORIGIN}/v1/systemone`, auth: 'Bearer sk-atlas-subq-key', model: SUBQ_SNAP_MODEL }],
      0.94,
    ],
  })
})
