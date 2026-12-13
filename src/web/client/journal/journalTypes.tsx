import { Autocomplete, Button, Checkbox, Select } from '@mantine/core'
import { useState } from 'react'
import type { MultiselectAtAnswer, MultiselectAtPrompt } from '#commands/lib/prompt/Prompter.ts'
import { typedWhen } from '#lib/journal/typedWhen.ts'
import { isMiscJournalType, normalizeJournalType, selectedJournalTypes } from '#lib/journal/typeSelection.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'

const MISC_TARGET = '__misc__'
const typeKey = (name: string) => name.replaceAll(' ', '-').toLowerCase()

/** The corrected recording has been read before these suggestions arrive. */
export function JournalTypesReview({
  prompt,
  onAnswer,
}: {
  prompt: MultiselectAtPrompt
  onAnswer: (answer: MultiselectAtAnswer) => Promise<void>
}) {
  const [picked, setPicked] = useState(() => new Set(prompt.initial ?? []))
  const [names, setNames] = useState(() => new Map<string, string>())
  const [uncheckedTargets, setUncheckedTargets] = useState(() => new Map<string, string>())
  const [when, setWhen] = useState(prompt.when)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const suggested = new Set(prompt.initial ?? [])
  const suggestedOptions = prompt.options.filter((option) => suggested.has(option.value))
  const otherOptions = prompt.options.filter((option) => !suggested.has(option.value))
  const orderedOptions = [...suggestedOptions, ...otherOptions]
  const optionByValue = new Map(prompt.options.map((option) => [option.value, option]))
  const rawName = (value: string, label: string) => names.get(value) ?? label
  const displayName = (value: string, label: string) => rawName(value, label).trim() || label

  // The weekday beside the date is what catches a wrong day at a glance.
  const filedAt = typedWhen(when)
  const whenNote = filedAt
    ? `${new PlainDateTime(filedAt).plainDate.dayLong} · ${filedAt === prompt.when ? prompt.whenNote : 'yours'}`
    : `Write it like ${prompt.when}`

  const checkedOptions = orderedOptions.filter((option) => picked.has(option.value))
  const targetGroups: { value: string; label: string; key: string }[] = []
  const targetAlias = new Map<string, string>()
  for (const option of checkedOptions) {
    const label = displayName(option.value, option.label)
    const key = typeKey(label)
    const existing = targetGroups.find((target) => target.key === key)
    if (existing) {
      targetAlias.set(option.value, existing.value)
    } else {
      targetGroups.push({ value: option.value, label: key === 'misc' ? 'Misc' : label, key })
      targetAlias.set(option.value, option.value)
    }
  }
  const hasCheckedMisc = targetGroups.some((target) => target.key === 'misc')
  const destinationData = [
    ...targetGroups.map((target) => ({
      value: target.value,
      label: target.key === 'misc' ? 'Separate Misc journal' : `Merge into ${target.label}`,
    })),
    ...(!hasCheckedMisc ? [{ value: MISC_TARGET, label: 'Separate Misc journal' }] : []),
  ]

  const resolveTarget = (optionValue: string): string => {
    if (targetGroups.length === 0) return MISC_TARGET
    const stored = uncheckedTargets.get(optionValue)
    if (stored === MISC_TARGET) {
      return hasCheckedMisc ? targetGroups.find((target) => target.key === 'misc')!.value : MISC_TARGET
    }
    if (stored && picked.has(stored)) return targetAlias.get(stored) ?? stored
    const index = suggestedOptions.findIndex((option) => option.value === optionValue)
    for (let i = index - 1; i >= 0; i--) {
      if (picked.has(suggestedOptions[i].value)) {
        return targetAlias.get(suggestedOptions[i].value) ?? suggestedOptions[i].value
      }
    }
    return targetGroups[0].value
  }

  const assignedNonMiscKeys = new Set<string>()
  let hasMiscFromUnchecked = false
  for (const option of suggestedOptions) {
    if (picked.has(option.value)) {
      const key = typeKey(displayName(option.value, option.label))
      if (key !== 'misc') assignedNonMiscKeys.add(key)
    } else {
      const target = resolveTarget(option.value)
      if (target === MISC_TARGET) {
        hasMiscFromUnchecked = true
      } else {
        const targetGroup = targetGroups.find((group) => group.value === target)
        if (!targetGroup || targetGroup.key === 'misc') hasMiscFromUnchecked = true
        else assignedNonMiscKeys.add(targetGroup.key)
      }
    }
  }

  const checkedNonMisc = targetGroups.filter((target) => target.key !== 'misc')
  const needsResorting =
    suggestedOptions.length === 0
      ? checkedNonMisc.length > 0
      : checkedNonMisc.some((target) => !assignedNonMiscKeys.has(target.key))
  const hasMisc = targetGroups.length === 0 || hasCheckedMisc || hasMiscFromUnchecked
  const plannedNames =
    checkedNonMisc.length === 0
      ? ['Misc']
      : [...checkedNonMisc.map((target) => target.label), ...(hasMisc ? ['Misc'] : [])]

  const intro =
    suggestedOptions.length > 1
      ? 'Each checked topic gets its own journal. Uncheck a topic to merge it into another journal or move it to Misc.'
      : suggestedOptions.length === 1
        ? 'Choose an existing type or enter a new one, or uncheck to file as Misc.'
        : 'Choose an existing type or enter a new one. Leave all unchecked to file as one Misc journal.'

  const outcomeNote = needsResorting
    ? `Sorts the recording into ${checkedNonMisc.map((target) => target.label).join(', ')}${
        hasMisc || suggestedOptions.length === 0 ? ' (and Misc for anything else)' : ''
      }. The original recording is kept with every journal.`
    : plannedNames.length === 1
      ? `Creates 1 journal: ${plannedNames[0]}. The original recording is kept with it.`
      : `Creates ${plannedNames.length} journals: ${plannedNames.join(', ')}. The original recording is kept with every journal.`

  const submitLabel = needsResorting
    ? 'Create journals'
    : plannedNames.length === 1
      ? 'Create 1 journal'
      : `Create ${plannedNames.length} journals`

  const showCombineAll = suggestedOptions.length > 1 && (needsResorting || plannedNames.length > 1)

  const combineIntoOne = () => {
    const primary = checkedOptions[0] ?? suggestedOptions[0]
    if (!primary) return
    setError(null)
    setPicked(new Set([primary.value]))
    setUncheckedTargets(new Map())
  }

  const choices = (detected: boolean) =>
    (detected ? suggestedOptions : otherOptions).map((option) => {
      const checked = picked.has(option.value)
      const label = displayName(option.value, option.label)
      const canonicalTarget = checked ? targetAlias.get(option.value) : undefined
      const combinesWith =
        checked && canonicalTarget && canonicalTarget !== option.value
          ? targetGroups.find((target) => target.value === canonicalTarget)?.label
          : undefined
      const uncheckedTarget = !checked && detected ? resolveTarget(option.value) : undefined
      const selectedTarget = uncheckedTarget ?? MISC_TARGET
      const selectedTargetLabel = destinationData.find((item) => item.value === selectedTarget)?.label ?? ''
      return (
        <div className="sky-journal-type-option" data-checked={checked ? 'true' : 'false'} key={option.value}>
          <Checkbox
            className="sky-journal-type-check"
            aria-label={label}
            checked={checked}
            disabled={saving}
            onChange={(event) => {
              const nextChecked = event.currentTarget.checked
              setError(null)
              setPicked((previous) => {
                const next = new Set(previous)
                if (nextChecked) next.add(option.value)
                else next.delete(option.value)
                return next
              })
              if (nextChecked) {
                setUncheckedTargets((previous) => {
                  if (!previous.has(option.value)) return previous
                  const next = new Map(previous)
                  next.delete(option.value)
                  return next
                })
              }
            }}
          />
          <div className="sky-journal-type-content">
            {detected && !checked ? (
              <div className="sky-journal-type-unchecked">
                <span className="sky-journal-type-muted">{option.label}</span>
                {targetGroups.length > 0 ? (
                  <Select
                    className="sky-journal-type-target"
                    size="sm"
                    aria-label={`Where ${option.label} goes`}
                    allowDeselect={false}
                    disabled={saving}
                    data={destinationData}
                    value={selectedTarget}
                    searchValue={selectedTargetLabel}
                    onChange={(value) => {
                      if (!value) return
                      setError(null)
                      setUncheckedTargets((previous) => new Map(previous).set(option.value, value))
                    }}
                  />
                ) : (
                  <span className="sky-journal-type-fallback">Included in Misc</span>
                )}
              </div>
            ) : (
              <div className="sky-journal-type-head">
                <Autocomplete
                  className="sky-journal-type-name"
                  aria-label={`Journal type for ${option.label}`}
                  value={rawName(option.value, option.label)}
                  data={prompt.options.map((choice) => choice.label)}
                  disabled={saving || !checked}
                  onChange={(name) => {
                    setError(null)
                    setNames((previous) => new Map(previous).set(option.value, name))
                  }}
                  placeholder="Choose or enter a type"
                />
                {combinesWith && <span className="sky-journal-type-merged">Combines with {combinesWith}</span>}
              </div>
            )}
            {option.hint && <p className="sky-journal-type-hint">{option.hint}</p>}
          </div>
        </div>
      )
    })

  const submit = async () => {
    if (saving || !filedAt) return
    setSaving(true)
    setError(null)
    try {
      const known = prompt.options.map((option) => option.value)
      const values = selectedJournalTypes(
        checkedOptions.map((option) => rawName(option.value, option.label)),
        known,
      )
      let assignments: Record<string, string | null> | undefined
      if (suggestedOptions.length > 0) {
        assignments = {}
        for (const option of suggestedOptions) {
          if (picked.has(option.value)) {
            const canonical = normalizeJournalType(rawName(option.value, option.label), known)
            assignments[option.value] = isMiscJournalType(canonical) ? null : canonical
          } else {
            const target = resolveTarget(option.value)
            if (target === MISC_TARGET) {
              assignments[option.value] = null
            } else {
              const targetOption = optionByValue.get(target)!
              const canonical = normalizeJournalType(rawName(targetOption.value, targetOption.label), known)
              assignments[option.value] = isMiscJournalType(canonical) ? null : canonical
            }
          }
        }
      }
      await onAnswer({
        values,
        when: filedAt,
        ...(assignments ? { assignments } : {}),
      })
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not save your choices. Try again.')
      setSaving(false)
    }
  }

  return (
    <section className="sky-journal-types" aria-label="Journal types">
      <h2>Choose journal types</h2>
      <p>{intro}</p>
      <div className="sky-choice-inline">
        <span className="sky-choice-label">When</span>
        <input
          className="sky-when-input"
          value={when}
          aria-label="When"
          aria-invalid={!filedAt}
          disabled={saving}
          onChange={(event) => {
            setError(null)
            setWhen(event.currentTarget.value)
          }}
        />
        <span className="sky-when-note">{whenNote}</span>
      </div>
      {suggestedOptions.length > 0 && <div className="sky-journal-type-options">{choices(true)}</div>}
      {otherOptions.length > 0 && (
        <details open={suggestedOptions.length === 0}>
          <summary>{suggestedOptions.length ? 'Other journal types' : 'Choose a type for this recording'}</summary>
          <div className="sky-journal-type-options">{choices(false)}</div>
        </details>
      )}
      <p className="sky-lead" role="status" aria-live="polite">
        {outcomeNote}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="sky-form-foot">
        <Button variant="primary" loading={saving} disabled={!filedAt} onClick={() => void submit()}>
          {submitLabel}
        </Button>
        {showCombineAll && (
          <Button disabled={saving} onClick={combineIntoOne}>
            Keep as one journal
          </Button>
        )}
      </div>
    </section>
  )
}
