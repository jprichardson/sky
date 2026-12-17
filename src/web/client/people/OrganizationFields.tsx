import './OrganizationFields.css'
import { ActionIcon, Button, CloseButton, Combobox, InputBase, Menu, useCombobox, VisuallyHidden } from '@mantine/core'
import { useEffect, useState } from 'react'
import { organizationMatches, type OrganizationChoice } from '../../../service/handler/people/types.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { SidebarIcon } from '../shell/sidebarIcon.tsx'
import { organizationSite, organizationSuggestions, type Destination } from './organizations.ts'
import type { OrganizationEditor } from './useOrganizationEditor.ts'

const plus = (
  <svg
    width="17"
    height="17"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M5 12h14M12 5v14" />
  </svg>
)

function Identity({ name, hint, current }: { name: string; hint?: string; current?: boolean }) {
  return (
    <div className="sky-people-org-identity">
      <span className="sky-people-avatar" data-kind="org" data-current={current}>
        <SidebarIcon name="orgs" />
      </span>
      <div>
        <strong>{name}</strong>
        {hint && <span>{hint}</span>}
      </div>
    </div>
  )
}

function OrganizationPicker({
  editor,
  destination,
  name,
}: {
  editor: OrganizationEditor
  destination: Destination
  name: string
}) {
  const [query, setQuery] = useState('')
  const combo = useCombobox({ onDropdownClose: () => combo.resetSelectedOption() })
  const { status, replacing } = destination
  const { results, create } = organizationSuggestions(query, editor.orgs, editor)
  const cancel = () => editor.setPicker(null)
  const select = (choice: OrganizationChoice) => editor.assign(destination, choice)
  const firstName = name.trim().split(/\s+/)[0]
  const heading = replacing ? `Where does ${firstName || 'this person'} work now?` : `Add ${status} organization`
  useDialogTitle(`sky · ${replacing ? 'Change job' : 'Add organization'}${name.trim() ? ' for ' + name.trim() : ''}`)

  useEffect(() => {
    if (combo.dropdownOpened) {
      combo.resetSelectedOption()
      combo.selectFirstOption()
    }
  }, [combo.dropdownOpened, query])

  return (
    <div className="sky-people-org-picker">
      <div className="sky-people-org-heading">
        <div>
          <h3>{heading}</h3>
          {replacing && <p>{replacing.name} will move to Past when you choose an organization.</p>}
        </div>
        <Button size="compact-sm" onClick={cancel} aria-label="Cancel search">
          Cancel
        </Button>
      </div>
      <Combobox
        store={combo}
        withinPortal
        position="bottom-start"
        shadow="md"
        onOptionSubmit={(value) => {
          if (value === 'create' && create) select({ name: create })
          else {
            const result = results[Number(value)]
            if (result && result.status !== status) select(result.choice)
          }
        }}
      >
        <Combobox.Target withExpandedAttribute>
          <InputBase
            autoFocus
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            data-form-type="other"
            aria-label="Search organizations"
            placeholder="Search or create an organization"
            value={query}
            maxLength={300}
            spellCheck={false}
            leftSection={<SidebarIcon name="search" />}
            onChange={(event) => {
              const next = event.currentTarget.value
              setQuery(next)
              if (next.trim()) combo.openDropdown()
              else combo.closeDropdown()
            }}
            onFocus={() => {
              if (query.trim()) combo.openDropdown()
            }}
            onBlur={() => combo.closeDropdown()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') event.preventDefault()
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                cancel()
              }
            }}
            rightSection={
              query && (
                <CloseButton
                  size="sm"
                  aria-label="Clear search"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setQuery('')
                    combo.closeDropdown()
                  }}
                />
              )
            }
          />
        </Combobox.Target>
        <Combobox.Dropdown className="sky-people-org-results" hidden={!results.length && !create}>
          <Combobox.Options mah="min(300px, 37dvh)" style={{ overflowY: 'auto' }}>
            {results.map(({ choice, site, status: where }, i) => (
              <Combobox.Option key={choice.id ?? choice.name} value={String(i)} disabled={where === status}>
                <Identity name={choice.name} hint={site} />
                {where && <span>{where === status ? `Already ${where}` : `Move to ${status}`}</span>}
              </Combobox.Option>
            ))}
            {create && (
              <Combobox.Option className="sky-people-org-create" value="create">
                {plus}
                <span>Create “{create}”</span>
              </Combobox.Option>
            )}
          </Combobox.Options>
        </Combobox.Dropdown>
      </Combobox>
    </div>
  )
}

function OrganizationRow({
  editor,
  choice,
  status,
}: {
  editor: OrganizationEditor
  choice: OrganizationChoice
  status: Destination['status']
}) {
  const current = status === 'current'
  const matches = organizationMatches(choice, editor.orgs)
  const hint =
    matches.length > 1
      ? undefined
      : matches.length === 1
        ? organizationSite(matches[0]) || 'Links to an existing organization'
        : 'Creates an organization when you save'
  return (
    <div className="sky-people-org-row" role="group" aria-label={choice.name}>
      <Identity name={choice.name} hint={hint} current={current} />
      <div className="sky-people-org-actions">
        {current && (
          <Button
            size="compact-sm"
            variant="primary-quiet"
            leftSection={
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4" />
              </svg>
            }
            onClick={() => editor.setPicker({ status, replacing: choice })}
          >
            Change job
          </Button>
        )}
        <Button size="compact-sm" onClick={() => editor.assign({ status: current ? 'past' : 'current' }, choice)}>
          {current ? 'Move to past' : 'Make current'}
        </Button>
      </div>
      <Menu shadow="md" position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon size="lg" aria-label={`More actions for ${choice.name}`}>
            <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.65" />
              <circle cx="12" cy="12" r="1.65" />
              <circle cx="19" cy="12" r="1.65" />
            </svg>
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item color="red" onClick={() => editor.remove(status, choice)}>
            Remove from profile
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      {matches.length > 1 && (
        <p role="alert" className="sky-people-error">
          More than one organization matches {choice.name}. Remove it from this profile and choose the organization by
          its unique name before saving.
        </p>
      )}
    </div>
  )
}

export function OrganizationFields({ editor, name }: { editor: OrganizationEditor; name: string }) {
  return (
    <div className="sky-people-organizations">
      <VisuallyHidden aria-live="polite">{editor.announcement}</VisuallyHidden>
      {(['current', 'past'] as const).map((status) => {
        const list = editor[status]
        const label = status === 'current' ? 'Current organizations' : 'Past organizations'
        const picker = editor.picker?.status === status ? editor.picker : null
        const open = () => editor.setPicker({ status })
        if (!list.length && !picker)
          return editor.picker ? null : (
            <Button key={status} size="compact-sm" variant="primary-quiet" leftSection={plus} onClick={open}>
              Add {status} organization
            </Button>
          )
        const input = picker && <OrganizationPicker editor={editor} destination={picker} name={name} />
        return (
          <section key={status} role="group" aria-label={label} data-current={status === 'current'}>
            {list.length > (picker?.replacing ? 1 : 0) && (
              <div className="sky-people-org-heading">
                <h3>{label}</h3>
                {!editor.picker && (
                  <Button
                    size="compact-sm"
                    variant="primary-quiet"
                    aria-label={`Add ${status} organization`}
                    leftSection={plus}
                    onClick={open}
                  >
                    Add
                  </Button>
                )}
              </div>
            )}
            {!picker?.replacing && input}
            {list.map((choice, i) =>
              choice === picker?.replacing ? (
                <div key={i}>{input}</div>
              ) : (
                <OrganizationRow key={i} editor={editor} choice={choice} status={status} />
              ),
            )}
          </section>
        )
      })}
    </div>
  )
}
