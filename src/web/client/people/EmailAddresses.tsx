import { CloseButton, Input, TextInput } from '@mantine/core'
import { type Ref, useId } from 'react'

export function EmailAddresses({
  label,
  value,
  onChange,
  ref,
}: {
  label: string
  value: string[]
  onChange: (addresses: string[]) => void
  ref?: Ref<HTMLInputElement>
}) {
  const id = useId()
  const rows = value.length ? value : ['']
  const canAdd = rows.every((row) => row.trim()) && rows.length < 30
  const add = () => onChange([...value, ''])
  return (
    <div className="sky-people-emails">
      <div className="sky-people-emails-label">
        <Input.Label htmlFor={id}>{label}</Input.Label>
        {canAdd && (
          <button type="button" onClick={add} aria-label={`Add another ${label.toLowerCase()}`}>
            + Add
          </button>
        )}
      </div>
      {rows.map((address, i) => (
        <TextInput
          key={i}
          type="email"
          pattern={String.raw`.+@.+\..+`}
          title="Enter an email address like name@example.com."
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          id={i === 0 ? id : undefined}
          aria-label={i === 0 ? label : `${label} ${i + 1}`}
          ref={i === 0 ? ref : undefined}
          autoFocus={i > 0 && !address}
          placeholder="Add an email address"
          value={address}
          onChange={(event) => onChange(rows.with(i, event.currentTarget.value))}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            } else if ((event.key === ',' || event.key === ';') && canAdd) {
              event.preventDefault()
              add()
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData
              .getData('text')
              .split(/[,;\r\n]+/)
              .map((item) => item.trim())
              .filter(Boolean)
            if (pasted.length < 2) return
            event.preventDefault()
            // A pasted list can add addresses without overwriting the one under the caret.
            onChange(address ? rows.toSpliced(i + 1, 0, ...pasted) : rows.toSpliced(i, 1, ...pasted))
          }}
          rightSection={
            address || rows.length > 1 ? (
              <CloseButton
                size="sm"
                aria-label={`Remove ${address || 'empty email field'}`}
                onClick={() => onChange(rows.toSpliced(i, 1))}
              />
            ) : undefined
          }
        />
      ))}
    </div>
  )
}
