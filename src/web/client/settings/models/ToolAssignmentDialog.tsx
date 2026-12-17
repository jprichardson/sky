import { Button, Modal, SegmentedControl, Select } from '@mantine/core'
import { useState } from 'react'
import { effectiveEffort, effortLabel, effortLevels, type Effort } from '#universal/ai/effort.ts'
import { prettyModel } from '#universal/ai/modelName.ts'
import {
  isDefaultToolAssignment,
  TOOL_ROLES,
  toolEffort,
  type ModelTool,
  type ToolAssignment,
  type ToolRole,
} from '#universal/ai/toolAssignments.ts'
import { EffortControl } from '../../lib/effortControl.tsx'
import type { ProfileRow } from '../settings.tsx'
import { refusalOf } from '../settingsBlocks.tsx'
import { EffectiveModel } from './EffectiveModel.tsx'
import { ModelPresetSelect } from './ModelPresetSelect.tsx'
import { effortText, presetTitle, toolMethods, toolPreset } from './presets.ts'

export function ToolAssignmentDialog({
  tool,
  current,
  roles,
  profiles,
  onClose,
  onSaved,
}: {
  tool: ModelTool
  current: ToolAssignment
  roles: Partial<Record<ToolRole, string>>
  profiles: Map<string, ProfileRow>
  onClose: () => void
  onSaved: (message: string) => Promise<void>
}) {
  const [kind, setKind] = useState(current.kind)
  const initial = tool.defaultAssignment
  const [role, setRole] = useState<ToolRole>(
    current.kind === 'role' ? current.value : initial.kind === 'role' ? initial.value : 'reasoning',
  )
  const [name, setName] = useState(current.kind === 'preset' ? current.value : '')
  const [effort, setEffort] = useState<Effort | null>(current.kind === 'preset' ? (current.effort ?? null) : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const choice: ToolAssignment =
    kind === 'role' ? { kind, value: role } : kind === 'preset' ? { kind, value: name } : { kind }
  const preset = toolPreset(choice, roles, profiles)
  const override = kind === 'preset' && preset && effort ? toolEffort(preset, effort) : undefined
  const canSave = kind === 'parent' || !!preset
  const close = () => {
    if (!busy) onClose()
  }
  const save = async () => {
    if (busy || !canSave) return
    setBusy(true)
    setError('')
    try {
      const failure = await refusalOf(
        await fetch(`/settings/_api/tools/${tool.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(override ? { ...choice, effort: override } : choice),
        }).catch(() => null),
      )
      if (failure) setError(`Couldn’t save the model for ${tool.label}. ${failure}`)
      else if (kind === 'role') await onSaved(`${tool.label} now follows ${TOOL_ROLES[role]}.`)
      else if (kind === 'parent') await onSaved(`${tool.label} now uses the chat model.`)
      else if (preset)
        await onSaved(
          `${tool.label} now uses ${presetTitle(preset)}${override ? ` with ${effortLabel(override)} effort` : ''}.`,
        )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      opened
      centered
      title={
        <span className="sky-tool-assignment-title">
          {tool.label}
          <span>
            {kind === 'parent'
              ? 'Same as AI Chat'
              : preset
                ? `${prettyModel(preset.model)} · ${override ? effortLabel(override) + ' effort' : effortText(preset, true)}`
                : name || kind === 'role'
                  ? 'Preset unavailable'
                  : 'Choose a preset'}
          </span>
        </span>
      }
      onClose={close}
      closeOnEscape={!busy}
      closeOnClickOutside={!busy}
      classNames={{ inner: 'sky-sheet-inner', content: 'sky-sheet-content' }}
    >
      <form
        className="sky-model-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <p className="sky-model-intro">
          {tool.id === 'read_image'
            ? 'Choose a model that can read images and screenshots.'
            : 'Choose how Ghostwriter drafts and revises messages in chat.'}
        </p>
        <SegmentedControl
          aria-label="Assignment method"
          className="sky-tool-method"
          fullWidth
          disabled={busy}
          value={kind}
          data={Object.entries(toolMethods).map(([value, { label }]) => ({ value, label }))}
          onChange={(value) => {
            setError('')
            setKind(value as ToolAssignment['kind'])
          }}
        />
        {kind === 'role' && (
          <Select
            label="Model role"
            disabled={busy}
            classNames={{ option: 'sky-sheet-option' }}
            allowDeselect={false}
            value={role}
            data={Object.entries(TOOL_ROLES).map(([value, label]) => ({
              value,
              label: initial.kind === 'role' && value === initial.value ? `${label} · Sky default` : label,
            }))}
            onChange={(value) => {
              if (value && Object.hasOwn(TOOL_ROLES, value)) setRole(value as ToolRole)
              setError('')
            }}
          />
        )}
        {kind === 'preset' && (
          <ModelPresetSelect
            label="Model preset"
            disabled={busy}
            profiles={profiles}
            value={preset?.name ?? null}
            labelDefaultEffort
            onChange={(value) => {
              if (value !== name) setEffort(null)
              setName(value)
              setError('')
            }}
          />
        )}
        <p className="sky-model-caption">{toolMethods[kind].hint}</p>
        {kind === 'preset' && preset && (
          <div>
            <div className="sky-model-field-label">Effort for {tool.label}</div>
            {effortLevels(preset).length > 1 ? (
              <EffortControl
                key={name}
                label={`Effort for ${tool.label}`}
                levels={effortLevels(preset)}
                value={override ?? null}
                defaultValue={effectiveEffort(preset)}
                resetLabel="Use preset default"
                disabled={busy}
                onChange={(value) => {
                  setEffort(value)
                  setError('')
                }}
              />
            ) : (
              <p className="sky-model-caption">This model uses fixed effort. Choose another preset to adjust it.</p>
            )}
            {effort && !override && (
              <p className="sky-model-caption">
                {effortLabel(effort)} effort is no longer available. This tool is using the preset default.
              </p>
            )}
          </div>
        )}
        {kind !== 'parent' && (kind === 'role' || name) && (
          <EffectiveModel
            preset={preset}
            effort={override}
            unavailable={
              kind === 'role'
                ? `Choose an available preset for ${TOOL_ROLES[role]} in Assignments.`
                : `Choose a replacement for “${name}”.`
            }
          />
        )}
        {!isDefaultToolAssignment(tool, choice) && (
          <div className="sky-task-links">
            <Button
              variant="subtle"
              size="compact-sm"
              disabled={busy}
              onClick={() => {
                setKind(initial.kind)
                if (initial.kind === 'role') setRole(initial.value)
                setError('')
              }}
            >
              {initial.kind === 'parent' ? 'Reset to chat model' : `Reset to ${TOOL_ROLES[initial.value]} role`}
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="sky-set-warn">
            {error}
          </p>
        )}
        <div className="sky-dialog-actions">
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!canSave}>
            Save assignment
          </Button>
        </div>
      </form>
    </Modal>
  )
}
