import { spyOn } from 'bun:test'
import { createAnthropic } from '@ai-sdk/anthropic'
import { generateText, jsonSchema, Output, streamText } from 'ai'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { createSecret } from '#lib/secrets/marshal.ts'
import type { SkyConfig } from '#shared/config/types.ts'
import { assert, test } from '#test'
import { withShippedConfig } from '#test/shippedConfig.ts'
import { forgetKey } from './keychainAuthFetch.ts'
import { PROVIDER_KEYS } from './llm/providerKeys.ts'
import {
  aiModel,
  aiModelByProfile,
  aiModelId,
  defineProfile,
  getAllProfiles,
  getProfile,
  getRoles,
  KNOWN_PROVIDERS,
  resolveProfile,
  roleProfile,
  taskProfile,
  toolModel,
  type ResolvedModel,
} from './models.ts'

withShippedConfig()

function modelId(m: ResolvedModel['model']): string {
  return (m as { modelId: string }).modelId
}

test('custom reasoning presets suppress unsupported sampling without an explicit thinking option', () => {
  const presets = [
    defineProfile({ provider: 'openai', model: 'gpt-6-astra' }),
    defineProfile({ provider: 'openai', model: 'gpt-6.1-sol' }),
    defineProfile({ provider: 'openai', model: 'gpt-6.2-astra' }),
    defineProfile({ provider: 'openai', model: 'gpt-6.2-sol' }),
    defineProfile({ provider: 'openai', model: 'gpt-6.3-astra' }),
    defineProfile({ provider: 'anthropic', model: 'claude-sonnet-5' }),
    defineProfile({ provider: 'anthropic', model: 'claude-sonnet-5-5' }),
    defineProfile({ provider: 'anthropic', model: 'claude-haiku-5-5' }),
    defineProfile({ provider: 'anthropic', model: 'claude-fable-5-2' }),
    defineProfile({ provider: 'gemini', model: 'gemini-4-neon' }),
    defineProfile({ provider: 'subq', model: 'subq-savant-1.4' }),
  ]
  assert({
    given: 'roles assigned to reasoning presets without a thinking option',
    should: 'drop caller sampling settings while preserving output limits',
    actual: presets.map((preset) => {
      const resolved = resolveProfile(preset, { temperature: 0, topP: 1, maxOutputTokens: 1000 })
      return [resolved.temperature, resolved.topP, resolved.maxOutputTokens]
    }),
    expected: presets.map(() => [undefined, undefined, 1000]),
  })
})

test('language-model adapters set a deliberate fetch idle policy and forward caller cancellation', async () => {
  const keys = Object.values(PROVIDER_KEYS).map(({ secret }) => secret)
  for (const key of keys) forgetKey(key)
  const list = spyOn(KeychainSecretsProvider.prototype, 'list').mockImplementation(async (category) =>
    keys.filter((key) => key.category === category).map((key) => ({ ...key, type: 'secret' })),
  )
  const get = spyOn(KeychainSecretsProvider.prototype, 'get').mockResolvedValue(createSecret('atlas-test-key'))
  try {
    for (const provider of KNOWN_PROVIDERS) {
      const abort = new AbortController()
      const cancelOnFetch = (async (_input: RequestInfo | URL): Promise<Response> => {
        abort.abort()
        throw abort.signal.reason
      }) as typeof fetch
      const request = spyOn(globalThis, 'fetch').mockImplementation(cancelOnFetch)
      try {
        const stream = streamText({
          ...resolveProfile({ provider, model: 'atlas-test-model' }),
          prompt: 'Say hello.',
          abortSignal: abort.signal,
          maxRetries: 0,
          onError: () => {},
        })
        await Promise.resolve(stream.text).catch(() => {})
        const init = request.mock.calls[0]?.[1] as (RequestInit & { timeout?: number | boolean }) | undefined
        assert({
          given: `a streamed call through the ${provider} adapter`,
          should: 'override the runtime idle default and pass through cancellation',
          actual: { requests: request.mock.calls.length, timeout: init?.timeout, aborted: init?.signal?.aborted },
          expected: { requests: 1, timeout: provider === 'anthropic' ? false : 20 * 60_000, aborted: true },
        })
      } finally {
        request.mockRestore()
      }
    }
  } finally {
    list.mockRestore()
    get.mockRestore()
    for (const key of keys) forgetKey(key)
  }
})

test('local compatible models keep a provider identity separate from OpenAI token counting', () => {
  const resolved = resolveProfile(
    defineProfile({ provider: 'lm-studio', model: 'synthetic-model', contextWindow: 8000 }),
  )
  assert({
    given: 'a local Responses-compatible model without OpenAI’s counting endpoint',
    should: 'retain the local capacity estimate and avoid OpenAI-only options',
    actual: typeof resolved.model === 'string' ? resolved.model : resolved.model.provider,
    expected: 'lm-studio.responses',
  })
})

test('preset effort is inherited, overridden per provider without mutating preset, and validated', () => {
  const profile = defineProfile({
    provider: 'openai',
    model: 'gpt-6-astra',
    options: { reasoningEffort: 'xhigh', serviceTier: 'priority' },
  })
  const override = resolveProfile(profile, { effort: 'medium' })
  const inherited = resolveProfile(profile, { effort: 'default' })
  assert({
    given: 'a call with medium effort followed by a default call',
    should: 'keep the preset and unrelated provider options (serviceTier) intact',
    actual: [override.providerOptions?.openai, inherited.providerOptions?.openai, profile.options],
    expected: [
      { reasoningEffort: 'medium', serviceTier: 'priority' },
      { reasoningEffort: 'xhigh', serviceTier: 'priority' },
      { reasoningEffort: 'xhigh', serviceTier: 'priority' },
    ],
  })
  assert({
    given: 'an Anthropic preset overridden to max',
    should: 'route effort to the Anthropic provider and preserve thinking',
    actual: resolveProfile(
      defineProfile({
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        options: { effort: 'medium', thinking: { type: 'adaptive' } },
      }),
      { effort: 'max', temperature: 0 },
    ).providerOptions,
    expected: { anthropic: { effort: 'max', thinking: { type: 'adaptive' } } },
  })
  assert({
    given: 'Gemini and SubQ reasoning profiles overridden with supported efforts',
    should: 'route effort to providerOptions.google and providerOptions.openai while dropping sampling',
    actual: [
      resolveProfile(defineProfile({ provider: 'gemini', model: 'gemini-4-neon' }), { effort: 'xhigh', temperature: 0 })
        .providerOptions,
      resolveProfile(defineProfile({ provider: 'subq', model: 'subq-savant-1.4' }), { effort: 'max', temperature: 0 })
        .providerOptions,
    ],
    expected: [{ google: { thinkingConfig: { thinkingLevel: 'xhigh' } } }, { openai: { reasoningEffort: 'max' } }],
  })
  const rejected = [
    () => resolveProfile(defineProfile({ provider: 'lm-studio', model: 'google/gemma-4-e4b' }), { effort: 'high' }),
    () => resolveProfile(defineProfile({ provider: 'gemini', model: 'gemini-4-neon' }), { effort: 'max' }),
    () => resolveProfile(defineProfile({ provider: 'subq', model: 'subq-savant-1.4' }), { effort: 'medium' }),
  ].map((fn) => {
    try {
      fn()
      return false
    } catch {
      return true
    }
  })
  assert({
    given: 'unsupported effort overrides on lm-studio, gemini, and subq',
    should: 'reject each before creating a provider request',
    actual: rejected,
    expected: [true, true, true],
  })
})

test('role assignments resolve the current preset, including overridden built-ins and preserved labels', () => {
  const config: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    roles: { reasoning: 'deep-work' },
    profiles: {
      'deep-work': { provider: 'openai', model: 'gpt-6-astra', options: { reasoningEffort: 'high' } },
      'default-sonnet-5.5': { provider: 'anthropic', model: 'claude-sonnet-5-5', options: { effort: 'low' } },
      'default-gpt-6.1-sol-ultrafast': {
        provider: 'openai',
        model: 'gpt-6.1-sol',
        options: { reasoningEffort: 'low', serviceTier: 'ultrafast' },
      },
    },
  }
  const before = getProfile(getRoles(config).reasoning, config)
  config.roles!.reasoning = 'default-sonnet-5.5'
  const after = getProfile(getRoles(config).reasoning, config)
  assert({
    given: 'a role reassigned to a customized built-in preset',
    should: 'use the latest assignment and options while preserving the built-in window and label',
    actual: [
      before.model,
      after.model,
      after.options,
      after.contextWindow,
      getProfile('default-gpt-6.1-sol-ultrafast', config).label === getProfile('default-gpt-6.1-sol-ultrafast').label,
    ],
    expected: ['gpt-6-astra', 'claude-sonnet-5-5', { effort: 'low' }, 1_000_000, true],
  })
})

test('resolveProfile demuxes generic settings from provider-specific options and applies/drops sampling', () => {
  const withGeneric = resolveProfile(
    defineProfile({
      provider: 'anthropic',
      model: 'claude-opus-4-8',
      options: { temperature: 0, maxOutputTokens: 1000, effort: 'high' },
    }),
  )
  assert({
    given: 'generic call settings alongside a provider-specific option',
    should: 'hoist generic settings and namespace provider options without leaking to top level',
    actual: [
      withGeneric.temperature,
      withGeneric.maxOutputTokens,
      withGeneric.providerOptions?.['anthropic']?.['effort'],
      (withGeneric as unknown as Record<string, unknown>)['effort'],
    ],
    expected: [0, 1000, 'high', undefined],
  })

  const nonThinking = resolveProfile(defineProfile({ provider: 'lm-studio', model: 'google/gemma-4-e4b' }), {
    temperature: 0,
  })
  const optionless = resolveProfile(defineProfile({ provider: 'lm-studio', model: 'google/gemma-4-e4b' }))
  // Guarded on a thinking profile: Opus 5.5 rejects temperature/topP/topK outright,
  // so a leak here is a 400 in production, not a quality nudge.
  const thinking = aiModelByProfile('default-opus-5.5', { temperature: 0, maxOutputTokens: 4096 })
  assert({
    given: 'non-thinking vs thinking profiles with temperature overrides',
    should: 'keep temperature on non-thinking, omit providerOptions when optionless, and drop sampling on thinking',
    actual: [nonThinking.temperature, optionless.providerOptions, thinking.temperature, thinking.maxOutputTokens],
    expected: [0, undefined, undefined, 4096],
  })
})

// Haiku 5.5's adaptive thinking spent a 64-token cap whole and returned no text, so the fast
// profile turns it off; the model still rejects sampling params with thinking off.
test('default-haiku-5.5 runs without thinking at low effort and still drops sampling', () => {
  const resolved = aiModelByProfile('default-haiku-5.5', { temperature: 0, maxOutputTokens: 64 })
  assert({
    given: 'the default-haiku-5.5 profile with a temperature override',
    should: 'disable thinking at low effort and drop temperature while keeping maxOutputTokens',
    actual: [resolved.providerOptions?.['anthropic'], resolved.temperature, resolved.maxOutputTokens],
    expected: [{ effort: 'low', thinking: { type: 'disabled' } }, undefined, 64],
  })
})

/** Adaptive thinking as Fable 5.2 receives it: reasoning that no longer matches is dropped, not refused. */
const STALE_REASONING_SET_ASIDE = { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } }

test('Fable 5.2 presets serialize adaptive thinking and native structured output', async () => {
  const requests: unknown[][] = []
  const provider = createAnthropic({
    apiKey: 'test-api-key',
    fetch: (async (_input, init) => {
      const request = JSON.parse(String(init?.body))
      requests.push([
        request.model,
        request.output_config?.effort,
        request.thinking,
        request.output_config?.format?.type,
        request.temperature ?? null,
        request.top_p ?? null,
        request.top_k ?? null,
        request.tool_choice?.type ?? null,
      ])
      return Response.json({
        id: 'msg_synthetic',
        type: 'message',
        role: 'assistant',
        model: request.model,
        content: [{ type: 'text', text: '{"summary":"Atlas is ready."}' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 20 },
      })
    }) as typeof fetch,
  })
  const summaries: string[] = []
  for (const name of ['default-fable-5.2', 'default-fable-5.2-high']) {
    const profile = getProfile(name, { models: { strong: '', fast: '', transcription: '' } })
    const result = await generateText({
      ...resolveProfile(profile, { temperature: 0, topP: 1, topK: 1 }),
      model: provider(profile.model),
      maxRetries: 0,
      maxOutputTokens: 1024,
      prompt: 'Summarize this synthetic note: Atlas is ready.',
      output: Output.object({
        schema: jsonSchema<{ summary: string }>({
          type: 'object',
          properties: { summary: { type: 'string' } },
          required: ['summary'],
          additionalProperties: false,
        }),
      }),
    })
    summaries.push(result.output.summary)
  }
  assert({
    given: 'both Fable 5.2 presets generating structured output through the installed Anthropic adapter',
    should: 'use the new model and requested effort without sampling parameters or forced tool calls',
    actual: { requests, summaries },
    expected: {
      requests: [
        ['claude-fable-5-2', 'xhigh', STALE_REASONING_SET_ASIDE, 'json_schema', null, null, null, null],
        ['claude-fable-5-2', 'high', STALE_REASONING_SET_ASIDE, 'json_schema', null, null, null, null],
      ],
      summaries: ['Atlas is ready.', 'Atlas is ready.'],
    },
  })
})

test('only the models that refuse a changed history are asked to set stale reasoning aside', () => {
  const adaptive = { type: 'adaptive' } as const
  const setAside = { prefixMismatchBehavior: 'drop_block' } as const
  const profiles = [
    defineProfile({ provider: 'anthropic', model: 'claude-fable-5-2', options: { thinking: adaptive } }),
    defineProfile({ provider: 'anthropic', model: 'claude-fable-5-2' }),
    defineProfile({
      provider: 'anthropic',
      model: 'claude-mythos-5-2',
      options: { thinking: { type: 'adaptive', display: 'summarized' } },
    }),
    defineProfile({
      provider: 'anthropic',
      model: 'claude-fable-5-2',
      options: { thinking: { type: 'adaptive', blockBinding: { prefixMismatchBehavior: 'error' } } },
    }),
    defineProfile({ provider: 'anthropic', model: 'claude-fable-5-1', options: { thinking: adaptive } }),
    defineProfile({ provider: 'anthropic', model: 'claude-opus-5-5', options: { thinking: adaptive } }),
  ]
  assert({
    given:
      'Fable 5.2 and Mythos 5.2, which refuse replayed reasoning once earlier content changed, beside models that do not',
    should: 'add the setting for those two only, with or without a thinking option, and keep a choice the profile made',
    actual: profiles.map((profile) => resolveProfile(profile).providerOptions?.['anthropic']?.['thinking']),
    expected: [
      { type: 'adaptive', blockBinding: setAside },
      { type: 'adaptive', blockBinding: setAside },
      { type: 'adaptive', display: 'summarized', blockBinding: setAside },
      { type: 'adaptive', blockBinding: { prefixMismatchBehavior: 'error' } },
      adaptive,
      adaptive,
    ],
  })
})

test('a Fable 5.2 request carries the beta header its stale-reasoning setting needs', async () => {
  const sent: unknown[][] = []
  const provider = createAnthropic({
    apiKey: 'test-api-key',
    fetch: (async (_input, init) => {
      const request = JSON.parse(String(init?.body))
      const betas = (new Headers(init?.headers).get('anthropic-beta') ?? '').split(',').map((beta) => beta.trim())
      sent.push([request.thinking, betas.includes('thinking-binding-controls-2026-08-01')])
      return Response.json({
        id: 'msg_synthetic',
        type: 'message',
        role: 'assistant',
        model: request.model,
        content: [{ type: 'text', text: 'Atlas is ready.' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 20 },
      })
    }) as typeof fetch,
  })
  const profile = getProfile('default-fable-5.2', { models: { strong: '', fast: '', transcription: '' } })
  await generateText({
    ...resolveProfile(profile),
    model: provider(profile.model),
    maxRetries: 0,
    maxOutputTokens: 1024,
    prompt: 'Summarize this synthetic note: Atlas is ready.',
  })
  assert({
    given: 'a Fable 5.2 preset sent through the installed Anthropic adapter',
    should: 'send the setting together with the beta header the API rejects it without',
    actual: sent,
    expected: [[STALE_REASONING_SET_ASIDE, true]],
  })
})

test('tool selection uses the active caller, a live model role, or a pinned language preset', () => {
  const config: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    roles: { chat: 'default-opus-5.5', vision: 'atlas', balanced: 'atlas' },
    profiles: { atlas: { provider: 'ollama', model: 'sample-image' } },
    writingVoiceProfile: 'default-fable-5.2-high',
  }
  const parent = aiModelByProfile('default-gpt-6.3-astra', { effort: 'low' })
  const second = aiModelByProfile('default-gpt-6.3-astra', { effort: 'high' })
  const defaults = [
    toolModel('me_voice', parent, config) === parent,
    modelId(toolModel('read_image', parent, config).model),
  ]
  config.toolAssignments = { read_image: { kind: 'parent' }, me_voice: { kind: 'role', value: 'balanced' } }
  const swaps = [
    toolModel('read_image', second, config) === second,
    modelId(toolModel('me_voice', parent, config).model),
  ]
  config.roles = { ...config.roles, balanced: 'default-sonnet-5.5' }
  config.toolAssignments.read_image = { kind: 'preset', value: 'atlas' }
  const pinned = modelId(toolModel('read_image', parent, config).model)
  config.profiles = { atlas: { provider: 'ollama', model: 'sample-revised' } }
  assert({
    given: 'a chat override, a separate writing preset, changes to Balanced and an edited custom preset',
    should: 'inherit the exact chat options, follow role changes, and pick up edits to pinned presets',
    actual: [
      defaults,
      swaps,
      modelId(toolModel('me_voice', parent, config).model),
      pinned,
      modelId(toolModel('read_image', second, config).model),
    ],
    expected: [[true, 'sample-image'], [true, 'sample-image'], 'claude-sonnet-5-5', 'sample-image', 'sample-revised'],
  })
  config.toolAssignments.me_voice = { kind: 'preset', value: 'missing' }
  let message = ''
  try {
    toolModel('me_voice', parent, config)
  } catch (error) {
    message = String(error)
  }
  assert({
    given: 'a tool preset removed by hand',
    should: 'identify the tool and direct the user to its settings',
    actual: /Ghostwriter.*missing.*By tool/.test(message),
    expected: true,
  })
})

test('custom tool effort stays local to the tool and follows provider-specific options', () => {
  const config: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    roles: { vision: 'atlas' },
    profiles: {
      atlas: {
        provider: 'gemini',
        model: 'gemini-4-neon',
        options: { thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } },
      },
    },
    toolAssignments: { me_voice: { kind: 'preset', value: 'atlas', effort: 'low' } },
  }
  const chat = aiModelByProfile('default-opus-5.5')
  const writer = () => toolModel('me_voice', chat, config).providerOptions
  const low = writer()
  const vision = toolModel('read_image', chat, config).providerOptions
  config.toolAssignments = { me_voice: { kind: 'preset', value: 'atlas' } }
  const reset = writer()
  config.toolAssignments = { me_voice: { kind: 'preset', value: 'atlas', effort: 'xhigh' } }
  config.profiles = {
    atlas: { provider: 'gemini', model: 'gemini-4-carbon', options: { thinkingConfig: { thinkingLevel: 'medium' } } },
  }
  const high = { google: { thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } } }
  assert({
    given: 'two tools sharing one preset, an effort reset, then a model change that removes X-high',
    should: 'apply Low only to the writer, retain other provider settings and fall back to the new preset effort',
    actual: [low, vision, reset, writer()],
    expected: [
      { google: { thinkingConfig: { thinkingLevel: 'low', includeThoughts: true } } },
      high,
      high,
      { google: { thinkingConfig: { thinkingLevel: 'medium' } } },
    ],
  })
})

test('retired Astra aliases redirect saved assignments unless explicitly customized', () => {
  const config: SkyConfig['ai'] = { models: { strong: '', fast: '', transcription: '' } }
  const current = 'default-gpt-6.3-astra'
  const fast = 'default-gpt-6.3-astra-fast'
  const retired = [
    'default-gpt-6-astra-low',
    'default-gpt-6-astra-high',
    'default-gpt-6-astra-xhigh',
    'default-gpt-6.2-astra',
  ]
  const assignments = (name: string) => {
    config.roles = { reasoning: name }
    config.taskAssignments = { 'meeting-summary': { kind: 'preset', value: name } }
    return [roleProfile('reasoning', config), taskProfile('meeting-summary', config)]
  }
  assert({
    given: 'roles and tasks saved with earlier Astra presets',
    should: 'redirect standard aliases to current standard and fast alias to current fast',
    actual: [...retired, 'default-gpt-6.2-astra-fast'].map(assignments),
    expected: [...retired.map(() => [current, current]), [fast, fast]],
  })
  const custom = 'default-gpt-6.2-astra'
  config.profiles = { [custom]: { provider: 'ollama', model: 'sample-model' } }
  assert({
    given: 'a custom preset with a retired name',
    should: 'keep the explicit assignment',
    actual: assignments(custom),
    expected: [custom, custom],
  })
})

test('aiModel, aiModelId, and aiModelByProfile stay consistent and reject unknown names', () => {
  const all = getAllProfiles({ models: { strong: '', fast: '', transcription: '' } })
  assert({
    given: 'built-in roles and profiles',
    should: 'resolve aiModelId identically to aiModel and expose a non-empty catalog',
    actual: [
      Object.keys(all).length > 0,
      aiModelId('reasoning') === modelId(aiModel('reasoning').model),
      aiModelId('fast') === modelId(aiModel('fast').model),
      modelId(aiModelByProfile('default-haiku-5.5').model) === all['default-haiku-5.5']?.model,
    ],
    expected: [true, true, true, true],
  })

  let threw = false
  try {
    aiModelByProfile('does-not-exist')
  } catch {
    threw = true
  }
  assert({
    given: 'an unknown profile name',
    should: 'throw',
    actual: threw,
    expected: true,
  })
})
