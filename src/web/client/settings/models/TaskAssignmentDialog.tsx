import { Button, Modal, SegmentedControl, Select } from '@mantine/core'
import { useEffect, useState } from 'react'
import {
  assignedPreset,
  TASK_ROLES,
  type SummaryTask,
  type TaskAssignment,
  type TaskId,
  type TaskRole,
} from '#universal/ai/tasks.ts'
import type { ProfileRow } from '../settings.tsx'
import { refusalOf } from '../settingsBlocks.tsx'
import { promptHref } from '../settingsRoutes.ts'
import { EffectiveModel } from './EffectiveModel.tsx'
import { ModelIcon } from './ModelIcon.tsx'
import { ModelPresetSelect } from './ModelPresetSelect.tsx'
import { presetTitle } from './presets.ts'

// Visiting the linked instructions can take the person out of the picker mid-edit.
const visitingPrompt = new Map<TaskId, TaskAssignment>()

export function TaskAssignmentDialog({
  task,
  current,
  roles,
  profiles,
  navigate,
  onClose,
  onSaved,
}: {
  task: SummaryTask
  current: TaskAssignment
  roles: Partial<Record<TaskRole, string>>
  profiles: Map<string, ProfileRow>
  navigate: (to: string) => void
  onClose: () => void
  onSaved: (message: string) => Promise<void>
}) {
  const [choice, setChoice] = useState(() => visitingPrompt.get(task.id) ?? current)
  useEffect(() => {
    visitingPrompt.delete(task.id)
  }, [task.id])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const name = assignedPreset(choice, roles)
  const preset = name ? profiles.get(name) : undefined
  const follows = choice.kind === 'role'
  const close = () => {
    if (busy) return
    visitingPrompt.delete(task.id)
    onClose()
  }
  const save = async () => {
    if (busy || !preset) return
    setBusy(true)
    setError('')
    try {
      const failure = await refusalOf(
        await fetch(`/settings/_api/tasks/${task.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(choice),
        }).catch(() => null),
      )
      if (failure) setError(`Couldn’t save the ${task.label.toLowerCase()} assignment. ${failure}`)
      else {
        visitingPrompt.delete(task.id)
        await onSaved(
          `${task.label} ${choice.kind === 'role' ? 'now follows ' + TASK_ROLES[choice.value] : 'now uses ' + presetTitle(preset)}.`,
        )
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      opened
      centered
      title={task.label}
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
        <p className="sky-model-intro">Choose what writes your {task.label.toLowerCase()}.</p>
        <SegmentedControl
          aria-label="Assignment method"
          fullWidth
          disabled={busy}
          value={choice.kind}
          data={[
            { value: 'role', label: 'Follow a role' },
            { value: 'preset', label: 'Specific preset' },
          ]}
          onChange={(kind) =>
            setChoice(kind === 'role' ? { kind: 'role', value: task.role } : { kind: 'preset', value: name ?? '' })
          }
        />
        {follows ? (
          <Select
            label="Model role"
            classNames={{ option: 'sky-sheet-option' }}
            allowDeselect={false}
            disabled={busy}
            value={choice.value}
            data={Object.entries(TASK_ROLES).map(([value, label]) => ({
              value,
              label: value === task.role ? `${label} · Sky default` : label,
            }))}
            onChange={(value) => {
              if (value && Object.hasOwn(TASK_ROLES, value)) setChoice({ kind: 'role', value: value as TaskRole })
            }}
          />
        ) : (
          <ModelPresetSelect
            label="Model preset"
            disabled={busy}
            profiles={profiles}
            value={preset?.name ?? null}
            onChange={(value) => setChoice({ kind: 'preset', value })}
          />
        )}
        <p className="sky-model-caption">
          {follows
            ? 'This task follows future changes to the role.'
            : 'This task keeps this preset when a role changes.'}
        </p>
        <EffectiveModel preset={preset} unavailable="Choose an available role or preset to save." />
        <div className="sky-task-links">
          <Button
            variant="subtle"
            size="compact-sm"
            disabled={busy}
            onClick={() => {
              visitingPrompt.set(task.id, choice)
              navigate(promptHref(task.prompt))
            }}
          >
            <ModelIcon name="notes" /> Edit instructions
          </Button>
          {(!follows || choice.value !== task.role) && (
            <Button
              variant="subtle"
              size="compact-sm"
              disabled={busy}
              onClick={() => setChoice({ kind: 'role', value: task.role })}
            >
              Reset to default
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="sky-set-warn">
            {error}
          </p>
        )}
        <div className="sky-dialog-actions">
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!preset}>
            Save assignment
          </Button>
        </div>
      </form>
    </Modal>
  )
}
