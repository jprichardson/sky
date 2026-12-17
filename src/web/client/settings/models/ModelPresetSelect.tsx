import { Select } from '@mantine/core'
import { effectiveEffort } from '#universal/ai/effort.ts'
import { prettyModel, PROVIDER_LABEL } from '#universal/ai/modelName.ts'
import type { ProfileRow } from '../settings.tsx'
import { effortText, presetTitle } from './presets.ts'

export function ModelPresetSelect({
  label,
  ariaLabel,
  labelDefaultEffort = false,
  value,
  disabled,
  profiles,
  onChange,
}: {
  label: string
  ariaLabel?: string
  labelDefaultEffort?: boolean
  value: string | null
  disabled: boolean
  profiles: Map<string, ProfileRow>
  onChange: (name: string) => void
}) {
  const presets = [...profiles.values()]
  const providers = [...new Set(presets.map((p) => p.provider))]
  const groups = providers
    .map((provider) => ({
      group: PROVIDER_LABEL[provider] ?? provider,
      items: presets
        .filter((p) => p.provider === provider)
        .map((p) => ({
          value: p.name,
          label: `${presetTitle(p)} · ${labelDefaultEffort && effectiveEffort(p) ? effortText(p) + ' by default' : effortText(p, true)}`,
        })),
    }))
    .sort((a, b) => a.group.localeCompare(b.group))
  return (
    <Select
      label={label}
      aria-label={ariaLabel}
      allowDeselect={false}
      searchable
      placeholder="Choose a preset"
      nothingFoundMessage="No matching presets"
      value={value}
      disabled={disabled}
      classNames={{ groupLabel: 'sky-model-provider-heading', option: 'sky-model-preset-option' }}
      data={groups}
      filter={({ search }) => {
        const query = search.trim().toLowerCase()
        if (!query) return groups
        return groups.flatMap(({ group, items }) => {
          const matches = items.filter(({ label, value }) =>
            `${group} ${label} ${value} ${profiles.get(value)?.model}`.toLowerCase().includes(query),
          )
          return matches.length ? [{ group, items: matches }] : []
        })
      }}
      renderOption={({ option }) => {
        const preset = profiles.get(option.value)
        return (
          <span className="sky-model-option">
            {option.label}
            <small>{preset && !preset.builtin && !preset.overrides ? prettyModel(preset.model) : option.value}</small>
          </span>
        )
      }}
      onChange={(name) => {
        if (name) onChange(name)
      }}
    />
  )
}
