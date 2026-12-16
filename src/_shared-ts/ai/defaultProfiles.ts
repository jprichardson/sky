import { INKLING_2_SMALL_MODEL } from './llm/cerebrasProvider.ts'
import { SUBQ_SAVANT_MODEL } from './llm/subqProvider.ts'
import { defineProfile, type ModelProfile } from './models.ts'

export const ASTRA_PROFILE = 'default-gpt-6.3-astra'

/**
 * Built-in ("default-") model profiles — the shipped catalog of named configs.
 *
 * The `default-` prefix marks these as the built-in set; user-defined profiles
 * (eventually from ~/.sky/config.jsonc) can be named freely. Adding a profile here
 * only makes it *available* — it goes live when a role points at it (see ROLES in
 * models.ts) or you address it directly via aiModelByProfile(name).
 *
 * Model ids stay in their canonical API form (claude-opus-5-5, gpt-6.3-astra); the profile
 * key is just a label. Sampling params (temperature/topP) belong only on profiles
 * whose model accepts them — thinking/reasoning models (Fable 5.2, Opus 5.5,
 * Sonnet 5.5, Haiku 5.5, GPT-6.3 Astra) 400 on them, so those carry effort/thinking instead.
 */
export const PROFILES = {
  // Fable 5.2 thinks unconditionally (no `disabled`, no budget) and rejects forced tool
  // choice; nothing in the registry's callers forces one. Effort steers the depth,
  // `thinking` keeps resolveProfile's sampling guard armed.
  'default-fable-5.2': defineProfile({
    provider: 'anthropic',
    model: 'claude-fable-5-2',
    contextWindow: 1_000_000,
    options: { effort: 'xhigh', thinking: { type: 'adaptive' } },
  }),
  // Same model one effort rung down: the API's default depth, for work that does
  // not repay xhigh's longer turns.
  'default-fable-5.2-high': defineProfile({
    provider: 'anthropic',
    model: 'claude-fable-5-2',
    contextWindow: 1_000_000,
    options: { effort: 'high', thinking: { type: 'adaptive' } },
  }),
  // Opus 5.5 thinks unconditionally (no `disabled`, no budget) and rejects forced
  // tool choice, the Fable 5.2 shape. `thinking` is redundant to the API, but it is
  // what resolveProfile's thinkingEnabled() reads to strip sampling params, and this
  // model 400s on temperature/topP/topK. Stating it keeps that guard armed. The API's
  // own default effort is medium; xhigh keeps the depth the reasoning role ran at.
  'default-opus-5.5': defineProfile({
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    contextWindow: 1_000_000,
    options: { effort: 'xhigh', thinking: { type: 'adaptive' } },
  }),
  // Opus with its thinking reined in: for hands work on a brief already
  // reasoned through — a google:agent mission — where xhigh spent ~46 s a
  // step deliberating (measured 2026-09-06 on Opus 5) and medium keeps the judgment.
  'default-opus-5.5-medium': defineProfile({
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    contextWindow: 1_000_000,
    options: { effort: 'medium', thinking: { type: 'adaptive' } },
  }),
  // Sonnet 5.5 thinks by default; `disabled` and forced tool choice 400 (the AI SDK turns
  // them into `between_tools` and `auto`, with a warning). Effort stays the API default (high).
  'default-sonnet-5.5': defineProfile({ provider: 'anthropic', model: 'claude-sonnet-5-5', contextWindow: 1_000_000 }),
  // Haiku 5.5 thinks by default, and thinking spends maxOutputTokens: on the fast role's
  // short caps (a 64-token tool summary) it used the whole cap and returned no text
  // (measured 2026-10-07). So it runs as Haiku 4.5 always did, without thinking, at low
  // effort; `disabled` holds up to high. It still 400s on sampling params, so
  // thinkingEnabled() lists the model to keep resolveProfile's guard armed.
  'default-haiku-5.5': defineProfile({
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    contextWindow: 1_000_000,
    options: { effort: 'low', thinking: { type: 'disabled' } },
  }),
  // GPT-6.1 Sol reasons by default (it has no `none` effort).
  'default-gpt-6.1-sol': defineProfile({
    provider: 'openai',
    model: 'gpt-6.1-sol',
    contextWindow: 1_050_000,
    options: { reasoningEffort: 'high' },
  }),
  // The same model on OpenAI's Ultrafast tier, at 6x the price ($12/$60 per MTok) and with its
  // own rate limits. The same short answer took 2.8 s instead of 9.9 s (measured 2026-10-08).
  'default-gpt-6.1-sol-ultrafast': defineProfile({
    provider: 'openai',
    model: 'gpt-6.1-sol',
    label: 'GPT 6.1 Sol (Ultrafast)',
    contextWindow: 1_050_000,
    options: { reasoningEffort: 'high', serviceTier: 'ultrafast' },
  }),
  [ASTRA_PROFILE]: defineProfile({
    provider: 'openai',
    model: 'gpt-6.3-astra',
    contextWindow: 1_050_000,
    options: { reasoningEffort: 'high' },
  }),
  'default-gpt-6.3-astra-fast': defineProfile({
    provider: 'openai',
    model: 'gpt-6.3-astra',
    label: 'GPT 6.3 Astra (Fast)',
    contextWindow: 1_050_000,
    options: { reasoningEffort: 'high', serviceTier: 'fast' },
  }),
  'default-gpt-6.2-sol': defineProfile({
    provider: 'openai',
    model: 'gpt-6.2-sol',
    contextWindow: 1_050_000,
    options: { reasoningEffort: 'high' },
  }),
  'default-gpt-6.2-sol-ultrafast': defineProfile({
    provider: 'openai',
    model: 'gpt-6.2-sol',
    label: 'GPT 6.2 Sol (Ultrafast)',
    contextWindow: 1_050_000,
    options: { reasoningEffort: 'high', serviceTier: 'ultrafast' },
  }),
  // Gemini 4 Neon thinks by default (API default is high; supports low, medium, high, xhigh).
  // Unified 1M context window (1,048,576 input tokens) and 65,536 max output tokens.
  'default-gemini-4-neon': defineProfile({
    provider: 'gemini',
    model: 'gemini-4-neon',
    contextWindow: 1_048_576,
    options: { thinkingConfig: { thinkingLevel: 'high' } },
  }),
  'default-local-reasoning': defineProfile({
    provider: 'lm-studio',
    model: 'qwen3.6-35b-a3b',
  }),
  'default-local-fast': defineProfile({
    provider: 'lm-studio',
    model: 'google/gemma-4-e4b',
  }),
  // Qwen 3.8 27B on Cerebras: ~1500 tok/s, reasoning on (`high` is the host's default;
  // stated so a glance at the profile says what runs). The model's own window is 262K;
  // Cerebras serves 131,072 tokens a request on the paid tier (64K free), so a chat's
  // reading budget is fitted to that. Checked 2026-10-25: on a paid key, a 140,058-token
  // request was refused with "limit is 131072", as the model's docs page says
  // (inference-docs.cerebras.ai/models/qwen-3.8-27b). The public model list at
  // api.cerebras.ai/public/v1/models shows the free tier's 65,536 instead; that is no
  // reason to lower the window. The key is the keychain entry cerebras/main — see
  // llm/cerebrasProvider.ts.
  'default-cerebras-qwen-3.8': defineProfile({
    provider: 'cerebras',
    model: 'qwen-3.8-27b',
    contextWindow: 131_072,
    options: { reasoningEffort: 'high' },
  }),
  // Cerebras Developer serves 256K tokens per request. Free Trial presets can override this to 64K.
  'default-cerebras-inkling-2-small': defineProfile({
    provider: 'cerebras',
    model: INKLING_2_SMALL_MODEL,
    contextWindow: 262_144,
    options: { reasoningEffort: 'high' },
  }),
  // SubQ Savant 1.4: 4M-token context window (shared input + output) served via Chat
  // Completions, where prompt caching and inline files/images are supported. Always
  // reasons before answering (low, high, max; API default is high) and fixes temperature
  // at 1, so thinkingEnabled() drops caller sampling overrides. Key lives in subq/main
  // (or SUBQ_API_KEY in src/.env) — see llm/subqProvider.ts.
  'default-subq-savant-1.4': defineProfile({
    provider: 'subq',
    model: SUBQ_SAVANT_MODEL,
    contextWindow: 4_000_000,
    options: { reasoningEffort: 'high' },
  }),
} satisfies Record<string, ModelProfile>

/**
 * Built-ins that were removed from PROFILES, and the built-in that replaced each one.
 *
 * A choice saved before the removal still holds the old name. Without an entry here that
 * name finds nothing, and the feature that reads it stops until the person picks again:
 * the day Fable 5.1 left, a Writing Voice choice saved on it refused every draft. When a
 * preset is removed, add it here in the same change. The type keeps every replacement a
 * preset that still ships, so removing one later forces its entries to be repointed.
 */
export const RETIRED_PROFILES = {
  'default-gpt-6-astra-low': ASTRA_PROFILE,
  'default-gpt-6-astra-high': ASTRA_PROFILE,
  'default-gpt-6-astra-xhigh': ASTRA_PROFILE,
  'default-gpt-6.2-astra': ASTRA_PROFILE,
  'default-gpt-6.2-astra-fast': 'default-gpt-6.3-astra-fast',
  'default-fable-5.1': 'default-fable-5.2',
  'default-fable-5.1-high': 'default-fable-5.2-high',
} satisfies Record<string, keyof typeof PROFILES>

/**
 * The name a saved choice runs under now. `profiles` holds everything the caller can run:
 * the built-ins and the person's own. A name found there is kept, so a person's own
 * configuration under a retired name still wins. A retired built-in becomes its replacement.
 * Any other name comes back unchanged, for the caller to report as unavailable.
 */
export function currentProfileName(name: string, profiles: Readonly<Record<string, unknown>>): string {
  if (Object.hasOwn(profiles, name) || !Object.hasOwn(RETIRED_PROFILES, name)) return name
  return RETIRED_PROFILES[name as keyof typeof RETIRED_PROFILES]
}
