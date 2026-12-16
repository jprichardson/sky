import { APICallError, generateText } from 'ai'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { assert, test } from '#test'
import { findKey } from '../keychainAuthFetch.ts'
import { aiModelByProfile } from '../models.ts'
import { CEREBRAS_BASE_URL, CEREBRAS_SECRET, createCerebrasProvider } from './cerebrasProvider.ts'

test('Cerebras can run with an environment key on an unattended server', async () => {
  const secrets = new TestSecretsProvider()
  const found = await findKey(secrets, CEREBRAS_SECRET, (name) =>
    name === 'CEREBRAS_API_KEY' ? 'atlas-test' : undefined,
  )
  assert({
    given: 'a provider key in the environment and no keychain entries',
    should: 'read CEREBRAS_API_KEY',
    actual: found,
    expected: { source: 'env', key: 'atlas-test' },
  })
})

function recordingFetch() {
  const calls: { url: string; auth: string | null; body: Record<string, unknown> }[] = []
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      auth: new Headers(init?.headers).get('authorization'),
      body: JSON.parse(String(init?.body)),
    })
    return Response.json({
      choices: [{ index: 0, message: { role: 'assistant', content: 'Atlas' }, finish_reason: 'stop' }],
    })
  }) as typeof fetch
  return { calls, fetch: fetchFn }
}

test('createCerebrasProvider builds chat models against the Cerebras host', async () => {
  const secrets = new TestSecretsProvider({ 'cerebras/main': createSecret('csk-test-key') })
  const recorder = recordingFetch()
  const provider = createCerebrasProvider({ secrets, fetch: recorder.fetch })
  const model = provider.chat('qwen-3.8-27b')

  assert({ given: 'a chat model', should: 'carry the requested id', actual: model.modelId, expected: 'qwen-3.8-27b' })
  assert({
    given: 'a chat model',
    should: 'name its provider cerebras',
    actual: model.provider,
    expected: 'cerebras.chat',
  })

  await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })
  assert({
    given: 'a generate call',
    should: 'hit the chat-completions endpoint on the Cerebras host',
    actual: recorder.calls[0]?.url,
    expected: `${CEREBRAS_BASE_URL}/chat/completions`,
  })
})

test('the default Cerebras profile resolves to Qwen with reasoning on', () => {
  const resolved = aiModelByProfile('default-cerebras-qwen-3.8')
  assert({
    given: 'the default-cerebras-qwen-3.8 profile',
    should: 'resolve to the qwen-3.8-27b model',
    actual: (resolved.model as { modelId: string }).modelId,
    expected: 'qwen-3.8-27b',
  })
  assert({
    given: 'the default-cerebras-qwen-3.8 profile',
    should: 'namespace its options where the OpenAI chat model reads them',
    actual: resolved.providerOptions,
    expected: { openai: { reasoningEffort: 'high' } },
  })
})

test('the Inkling profile preserves reasoning when continuing after a tool call', async () => {
  const profile = 'default-cerebras-inkling-2-small'
  const resolved = aiModelByProfile(profile, { effort: 'medium' })
  assert({
    given: 'the Inkling preset',
    should: 'use the hosted context window and default to high effort',
    actual: [resolved.contextWindow, aiModelByProfile(profile).providerOptions],
    expected: [262_144, { cerebras: { reasoningEffort: 'high' } }],
  })

  const recorder = recordingFetch()
  const secrets = new TestSecretsProvider({ 'cerebras/main': createSecret('csk-test-key') })
  const model = createCerebrasProvider({ secrets, fetch: recorder.fetch }).chat(
    (resolved.model as { modelId: string }).modelId,
  )
  await model.doGenerate({
    providerOptions: resolved.providerOptions,
    maxOutputTokens: 1_024,
    prompt: [
      { role: 'user', content: [{ type: 'text', text: 'Look up the project name.' }] },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'I should look up the name.' },
          { type: 'tool-call', toolCallId: 'call-atlas', toolName: 'lookup', input: {} },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call-atlas',
            toolName: 'lookup',
            output: { type: 'text', value: 'Atlas' },
          },
        ],
      },
    ],
  })

  const [{ auth, body }] = recorder.calls
  const messages = body['messages'] as Array<Record<string, unknown>>
  assert({
    given: 'an Inkling continuation with a tool result and a per-call effort override',
    should: 'send the Cerebras key, completion budget, effort, and assistant reasoning',
    actual: {
      auth,
      model: body['model'],
      effort: body['reasoning_effort'],
      maxOutputTokens: body['max_completion_tokens'],
      reasoning: messages[1]?.['reasoning'],
    },
    expected: {
      auth: 'Bearer csk-test-key',
      model: 'inkling-2-small',
      effort: 'medium',
      maxOutputTokens: 1_024,
      reasoning: 'I should look up the name.',
    },
  })
})

test('the Inkling profile forwards both highest effort settings to Cerebras', async () => {
  const recorder = recordingFetch()
  const secrets = new TestSecretsProvider({ 'cerebras/main': createSecret('csk-test-key') })
  const model = createCerebrasProvider({ secrets, fetch: recorder.fetch }).chat('inkling-2-small')

  for (const effort of ['xhigh', 'max'] as const) {
    const { providerOptions } = aiModelByProfile('default-cerebras-inkling-2-small', { effort })
    await model.doGenerate({
      providerOptions,
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Reply with Atlas.' }] }],
    })
  }

  assert({
    given: 'Inkling requests at xhigh and max effort',
    should: 'send both effort values even though the SDK type lists fewer levels',
    actual: recorder.calls.map(({ body }) => body['reasoning_effort']),
    expected: ['xhigh', 'max'],
  })
})

test('Cerebras minute token errors give the SDK a quota-aware retry delay', async () => {
  const minuteError = { message: 'Tokens per minute limit exceeded - too many tokens processed.' }
  const replies = [
    Response.json(minuteError, { status: 429 }),
    Response.json(minuteError, { status: 429, headers: { 'retry-after': '10' } }),
    Response.json({ message: 'Tokens per day limit exceeded.' }, { status: 429 }),
    Response.json(minuteError, { status: 429, headers: { 'x-ratelimit-reset-tokens-minute': '0.01' } }),
    Response.json({
      choices: [{ index: 0, message: { role: 'assistant', content: 'Atlas' }, finish_reason: 'stop' }],
    }),
  ]
  const secrets = new TestSecretsProvider({ 'cerebras/main': createSecret('csk-test-key') })
  const model = createCerebrasProvider({
    secrets,
    fetch: (async (_input: RequestInfo | URL) => replies.shift()!) as typeof fetch,
  }).chat('inkling-2-small')

  const retryHeaders: Record<string, string>[] = [{ 'retry-after-ms': '59000' }, { 'retry-after': '10' }, {}]
  for (const expected of retryHeaders) {
    const error = await Promise.resolve(
      model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Reply with Atlas.' }] }] }),
    ).catch((error: unknown) => error)
    assert({
      given: 'a Cerebras quota rejection',
      should: 'supply a fallback for minute tokens and preserve other retry timing',
      actual: APICallError.isInstance(error)
        ? Object.fromEntries(
            Object.entries(error.responseHeaders ?? {}).filter(([key]) => key.startsWith('retry-after')),
          )
        : undefined,
      expected,
    })
  }

  const answer = await generateText({ model, prompt: 'Reply with Atlas.', maxRetries: 1 })
  assert({
    given: 'Cerebras rejecting a request until its minute token quota refills',
    should: 'let the AI SDK retry the rejected request and use its successful response',
    actual: answer.text,
    expected: 'Atlas',
  })
})
