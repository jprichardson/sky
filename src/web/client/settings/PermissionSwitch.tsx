import { Switch } from '@mantine/core'
import { type ReactNode, useState } from 'react'
import { refusalOf, Row } from './settingsBlocks.tsx'

/** Reflect the saved permission only after the service confirms the change. */
export function PermissionSwitch({
  label,
  ariaLabel,
  sub,
  enabled,
  last,
  save,
  onChanged,
}: {
  label: string
  ariaLabel: string
  sub: ReactNode
  enabled: boolean
  last?: boolean
  save: (enabled: boolean) => Promise<Response | null>
  onChanged: (enabled: boolean) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const change = async (value: boolean) => {
    setSaving(true)
    setError('')
    const refusal = await refusalOf(await save(value))
    if (refusal) setError(refusal)
    else onChanged(value)
    setSaving(false)
  }
  return (
    <Row
      label={label}
      last={last}
      sub={
        <>
          {sub}
          {error && (
            <p role="alert" className="sky-set-warn">
              {error}
            </p>
          )}
        </>
      }
    >
      <Switch
        size="md"
        checked={enabled}
        disabled={saving}
        onChange={(event) => void change(event.currentTarget.checked)}
        aria-label={ariaLabel}
      />
    </Row>
  )
}
