/** Shared by the registry and both UIs: effort is a preset default with a per-call override. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]
export type EffortOverride = Effort | 'default'

export interface EffortProfile {
  provider: string
  model: string
  options?: object
}

export function isEffort(value: unknown): value is Effort {
  return typeof value === 'string' && (EFFORTS as readonly string[]).includes(value)
}

export function isEffortOverride(value: unknown): value is EffortOverride {
  return value === 'default' || isEffort(value)
}

export function effortLabel(value: EffortOverride | null): string {
  return value === null || value === 'default'
    ? 'Default'
    : value === 'xhigh'
      ? 'X-high'
      : value[0].toUpperCase() + value.slice(1)
}

function rawEffortValue(profile: EffortProfile): unknown {
  const options = profile.options as Record<string, unknown> | undefined
  if (profile.provider === 'anthropic') return options?.effort
  if (profile.provider === 'gemini') {
    const thinking = options?.thinkingConfig
    return thinking && typeof thinking === 'object' && !Array.isArray(thinking)
      ? (thinking as Record<string, unknown>).thinkingLevel
      : undefined
  }
  return options?.reasoningEffort
}

export function presetEffort(profile: EffortProfile): Effort | null {
  const value = rawEffortValue(profile)
  return isEffort(value) ? value : null
}

/** True when a preset sets a provider-specific effort outside Sky's standard levels (e.g. `none` or `minimal`). */
export function hasCustomEffort(profile: EffortProfile): boolean {
  return rawEffortValue(profile) !== undefined && presetEffort(profile) === null
}

function isCerebrasInkling(profile: EffortProfile): boolean {
  return profile.provider === 'cerebras' && profile.model === 'inkling-2-small'
}

/** Known API defaults, without adding an explicit option to the preset or request. */
export function modelDefaultEffort(profile: EffortProfile): Effort | null {
  // https://developers.openai.com/api/docs/models/gpt-6.1-sol
  if (profile.provider === 'openai' && /^gpt-6\.1-sol(?:$|-)/.test(profile.model)) return 'medium'
  // https://platform.claude.com/docs/en/build-with-claude/effort
  if (profile.provider === 'anthropic' && effortLevels(profile).length > 1)
    return /^claude-(?:opus|haiku)-5-5(?:$|-\d{8}$)/.test(profile.model) ? 'medium' : 'high'
  if (profile.provider === 'gemini' && /^gemini-4-(?:neon|carbon|hydrogen|argon)(?:$|-)/.test(profile.model))
    return 'high'
  if (isCerebrasInkling(profile)) return 'high'
  // https://docs.subq.ai/endpoints/chat-completions-api/#reasoning-effort
  if (requiresSubQReasoning(profile)) return 'high'
  return null
}

/** The effort a preset runs at; preserve unfamiliar explicit values instead of guessing. */
export function effectiveEffort(profile: EffortProfile): Effort | null {
  const value = rawEffortValue(profile)
  return value === undefined ? modelDefaultEffort(profile) : presetEffort(profile)
}

/** Known OpenAI models that always reason and reject sampling parameters. */
export function requiresOpenAIReasoning(profile: EffortProfile): boolean {
  return (
    profile.provider === 'openai' && /^gpt-6(?:-astra|\.1-sol|\.2-(?:astra|sol)|\.3-astra)(?:$|-)/.test(profile.model)
  )
}

/** Known Gemini models that reason by default and expect default sampling parameters. */
export function requiresGeminiReasoning(profile: EffortProfile): boolean {
  return profile.provider === 'gemini' && /^gemini-4-(?:neon|carbon|hydrogen|argon)(?:$|-)/.test(profile.model)
}

/** Known SubQ models that always reason and reject temperature values other than 1. */
export function requiresSubQReasoning(profile: EffortProfile): boolean {
  return profile.provider === 'subq' && /^subq-savant(?:$|-)/.test(profile.model)
}

/** Only advertise levels the model accepts; an unfamiliar model keeps its existing options. */
export function effortLevels(profile: EffortProfile): readonly Effort[] {
  if (profile.provider === 'anthropic') {
    // https://platform.claude.com/docs/en/build-with-claude/effort
    if (
      /^claude-(?:opus-(?:5(?:-5)?|4-[78])|sonnet-5(?:-5)?|fable-5(?:-[12])?|mythos-5(?:-1)?|haiku-5-5)(?:$|-\d{8}$)/.test(
        profile.model,
      )
    )
      // With thinking off the API stops at high; xhigh and max 400.
      return thinkingOff(profile) ? EFFORTS.slice(0, EFFORTS.indexOf('high') + 1) : EFFORTS
    if (/^claude-(?:opus|sonnet)-4-6(?:$|-\d{8}$)/.test(profile.model)) return ['low', 'medium', 'high', 'max']
  }
  if (profile.provider === 'gemini') {
    if (/^gemini-4-(?:neon|hydrogen)(?:$|-)/.test(profile.model)) return ['low', 'medium', 'high', 'xhigh']
    if (/^gemini-4-(?:carbon|argon)(?:$|-)/.test(profile.model)) return ['low', 'medium', 'high']
  }
  // Cerebras accepts both xhigh and max for Inkling and maps them to the same level.
  if (isCerebrasInkling(profile)) return EFFORTS
  if (requiresSubQReasoning(profile)) return ['low', 'high', 'max']
  if (requiresOpenAIReasoning(profile)) return EFFORTS
  const current = presetEffort(profile)
  return current ? [current] : []
}

export function validateEffort(profile: EffortProfile, value: unknown): asserts value is EffortOverride {
  if (!isEffortOverride(value)) throw new Error(`Effort must be default, ${EFFORTS.join(', ')}.`)
  // Checked first: the model takes these levels, just not with thinking off.
  if (profile.provider === 'anthropic' && (value === 'xhigh' || value === 'max') && thinkingOff(profile)) {
    throw new Error('Enable thinking before choosing X-high or Max effort.')
  }
  if (value !== 'default' && !effortLevels(profile).includes(value)) {
    throw new Error(
      `${profile.model} does not support ${value} effort. Choose the preset default${effortLevels(profile).length ? ` or ${effortLevels(profile).join(', ')}` : ''}.`,
    )
  }
}

function thinkingOff(profile: EffortProfile): boolean {
  return (profile.options as { thinking?: { type?: string } } | undefined)?.thinking?.type === 'disabled'
}

/** Provider options with any effort setting removed, leaving unrelated options intact. */
export function optionsWithoutEffort(profile: EffortProfile): Record<string, unknown> {
  const options: Record<string, unknown> = { ...profile.options }
  delete options.effort
  delete options.reasoningEffort
  if (profile.provider === 'gemini' && options.thinkingConfig && typeof options.thinkingConfig === 'object') {
    const { thinkingLevel: _level, ...rest } = options.thinkingConfig as Record<string, unknown>
    if (Object.keys(rest).length > 0) options.thinkingConfig = rest
    else delete options.thinkingConfig
  }
  return options
}

/** Change only effort; provider options such as service tier and thinking stay intact. */
export function optionsWithEffort(profile: EffortProfile, effort: Effort | null): Record<string, unknown> {
  if (effort !== null) validateEffort(profile, effort)
  const options = optionsWithoutEffort(profile)
  if (effort !== null) {
    if (profile.provider === 'anthropic') {
      options.effort = effort
    } else if (profile.provider === 'gemini') {
      const existing =
        options.thinkingConfig && typeof options.thinkingConfig === 'object' && !Array.isArray(options.thinkingConfig)
          ? (options.thinkingConfig as Record<string, unknown>)
          : {}
      options.thinkingConfig = { ...existing, thinkingLevel: effort }
    } else {
      options.reasoningEffort = effort
    }
  }
  return options
}
