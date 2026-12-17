import { Button, Modal } from '@mantine/core'
import { useState } from 'react'
import {
  effectiveEffort,
  effortLevels,
  hasCustomEffort,
  modelDefaultEffort,
  presetEffort,
  type Effort,
} from '#universal/ai/effort.ts'
import { PROVIDER_LABEL } from '#universal/ai/modelName.ts'
import { EffortControl } from '../../lib/effortControl.tsx'
import type { ModelRow, ProfileRow } from '../settings.tsx'
import { refusalOf } from '../settingsBlocks.tsx'
import { ModelPresetSelect } from './ModelPresetSelect.tsx'
import { presetTitle, presetUses, roleInfo, roleLabel } from './presets.ts'

export function AssignmentDialog({
  role,
  profiles,
  following,
  onClose,
  onSaved,
}: {
  role: ModelRow
  profiles: Map<string, ProfileRow>
  following: string[]
  onClose: () => void
  onSaved: (notice: string) => Promise<void>
}) {
  const [name, setName] = useState(role.profile)
  const [effort, setEffort] = useState<Effort | null | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const preset = profiles.get(name)
  const others = preset ? presetUses(preset, role.label) : []
  const title = role.role === 'chat' ? 'New chat preset' : `${role.label} preset`
  // While an older service waits to restart, it still edits the shared preset.
  const { chatEffort } = role
  const chatOnly = chatEffort !== undefined
  const sharedEffort = preset ? presetEffort(preset) : null
  const initialEffort = chatOnly ? (name === role.profile ? chatEffort : null) : sharedEffort
  const save = async () => {
    if (!preset || busy) return
    const changedEffort = effort !== undefined && effort !== initialEffort
    if (name === role.profile && !changedEffort) {
      onClose()
      return
    }
    setBusy(true)
    setError('')
    try {
      const failure = await refusalOf(
        await fetch('/settings/_api/set', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            key: `ai.roles.${role.role}`,
            value: name,
            effort: changedEffort ? effort : undefined,
          }),
        }).catch(() => null),
      )
      if (failure) setError(`Couldn’t save the ${role.label} assignment. ${failure}`)
      else await onSaved(`${roleLabel(role.label)} now uses ${presetTitle(preset)}.`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      opened
      centered
      title={title}
      onClose={() => !busy && onClose()}
      closeOnEscape={!busy}
      closeOnClickOutside={!busy}
    >
      <form
        className="sky-model-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <p className="sky-model-intro">{roleInfo(role.role).example}</p>
        {following.length > 0 && <p className="sky-model-caption">Following this role · {following.join(', ')}</p>}
        <ModelPresetSelect
          label="Preset"
          ariaLabel={`Default preset for ${role.label}`}
          value={preset?.name ?? null}
          profiles={profiles}
          disabled={busy}
          onChange={(value) => {
            setName(value)
            setEffort(undefined)
          }}
        />
        {preset ? (
          <>
            <p className="sky-model-caption">
              {PROVIDER_LABEL[preset.provider] ?? preset.provider} · {preset.name}
            </p>
            <div>
              <div className="sky-model-field-label">Default effort</div>
              {hasCustomEffort(preset) && !chatOnly ? (
                <span className="sky-effort-fixed">Set in advanced options</span>
              ) : (
                <EffortControl
                  key={name}
                  label={`Default effort for ${role.label}`}
                  levels={effortLevels(preset)}
                  disabled={busy}
                  value={effort === undefined ? initialEffort : effort}
                  defaultValue={chatOnly ? effectiveEffort(preset) : modelDefaultEffort(preset)}
                  resetLabel={chatOnly ? 'Use preset default' : undefined}
                  onChange={setEffort}
                />
              )}
            </div>
            {chatOnly ? (
              <p className="sky-model-caption">Effort here applies only to new chats.</p>
            ) : (
              others.length > 0 && (
                <p className="sky-model-impact">
                  {preset.tools?.length
                    ? `${others.join(' and ')} also ${others.length === 1 ? 'uses' : 'use'} this preset. Tools with their own effort keep it.`
                    : `Changing this preset’s effort also updates ${others.join(' and ')}.`}
                </p>
              )
            )}
          </>
        ) : (
          <p className="sky-model-impact">
            The assigned preset “{role.profile}” is unavailable. Choose another preset to continue.
          </p>
        )}
        {error && (
          <p className="sky-set-warn" role="alert">
            {error}
          </p>
        )}
        <div className="sky-dialog-actions">
          <Button size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" type="submit" loading={busy} disabled={!preset}>
            Save changes
          </Button>
        </div>
      </form>
    </Modal>
  )
}
