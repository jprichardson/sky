import { ActionIcon, Button, Modal } from '@mantine/core'
import { useRef, useState } from 'react'
import type { SocialImport } from '#lib/social/types.ts'
import {
  blankProfile,
  type PeopleIndex,
  type ProfileDetail,
  type ProfileFields,
  type ProfileType,
} from '../../../service/handler/people/types.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { AddPersonWizard } from './AddPersonWizard.tsx'
import { OrganizationUndo } from './OrganizationUndo.tsx'
import { peopleApi } from './peopleApi.ts'
import { ProfileFormFields } from './ProfileFormFields.tsx'
import { useOrganizationEditor } from './useOrganizationEditor.ts'

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.')
const plain = (value: string) => value.trim().toLowerCase()

function DirectProfileEditor({
  type,
  profile,
  index,
  onClose,
  onSaved,
  navigate,
}: {
  type: ProfileType
  profile?: ProfileDetail
  index: PeopleIndex
  onClose: () => void
  onSaved: (profile: ProfileDetail) => void
  navigate: (path: string) => void
}) {
  const narrow = useNarrowLayout()
  const [draft, setDraft] = useState<ProfileFields>(() => (profile ? { ...profile } : blankProfile(type)))
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [more, setMore] = useState(type === 'org' && Boolean(profile))
  const [namesake, setNamesake] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [leaveFor, setLeaveFor] = useState<string | null>(null)
  const initial = useRef(JSON.stringify(draft))

  const title = `${profile ? 'Edit' : 'Add'} ${type === 'person' ? 'person' : 'organization'}`
  useDialogTitle(`sky · ${profile ? `Edit ${draft.name.trim() || profile.name}` : title}`)

  const setField = <K extends keyof ProfileFields>(key: K, value: ProfileFields[K]) => {
    setDraft((old) => ({ ...old, [key]: value }))
    setDiscard(false)
  }
  const duplicates = (type === 'person' ? index.people : index.orgs).filter(
    (item) => item.id !== profile?.id && plain(item.name) === plain(draft.name) && Boolean(draft.name.trim()),
  )
  const organizations = useOrganizationEditor(draft, index.orgs, (next) => {
    setDraft((old) => ({ ...old, ...next }))
    setDiscard(false)
  })
  const dirty = initial.current !== JSON.stringify(draft) || Boolean(notes.trim())

  const close = () => {
    if (busy) return
    if (organizations.picker) return organizations.setPicker(null)
    if (dirty && !discard) {
      setDiscard(true)
      return
    }
    onClose()
  }
  const discardDraft = () => {
    onClose()
    if (leaveFor) navigate(leaveFor)
  }

  const canSave = Boolean(draft.name.trim()) && (!duplicates.length || namesake) && !organizations.blocked
  const save = async () => {
    if (!canSave || busy) return
    setBusy(true)
    setError('')
    try {
      const saved = await peopleApi<ProfileDetail>('/profile', {
        ...draft,
        id: profile?.id,
        revision: profile?.revision,
        notes: profile ? undefined : notes,
        allowNamesake: namesake,
      })
      onSaved(saved)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      opened
      onClose={close}
      withCloseButton={false}
      padding={0}
      size={700}
      centered={!narrow}
      fullScreen={narrow}
      closeOnClickOutside={false}
      closeOnEscape={!organizations.picker}
      className="sky-people-dialog"
    >
      <div className="sky-people-dialog-shell">
        <header className="sky-people-dialog-header">
          <div className="sky-people-dialog-title-wrap">
            <h2 className="sky-dialog-title sky-people-dialog-title">{title}</h2>
          </div>
          <ActionIcon variant="secondary" size="lg" aria-label="Close" disabled={busy} onClick={close}>
            <span aria-hidden="true">×</span>
          </ActionIcon>
        </header>

        <div className="sky-people-dialog-body">
          <form
            id="sky-people-direct-form"
            className="sky-people-form"
            autoComplete="off"
            inert={busy}
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <ProfileFormFields
              type={type}
              profile={profile}
              organizations={organizations}
              draft={draft}
              notes={notes}
              more={more}
              duplicates={duplicates}
              namesake={namesake}
              onFieldChange={setField}
              onNotesChange={(value) => {
                setNotes(value)
                setDiscard(false)
              }}
              onMoreToggle={() => setMore((open) => !open)}
              onNamesakeChange={setNamesake}
              onDuplicateClick={(href) => {
                if (!dirty || discard) {
                  onClose()
                  navigate(href)
                } else {
                  setLeaveFor(href)
                  setDiscard(true)
                }
              }}
            />
            {error && (
              <p role="alert" className="sky-people-error">
                {error}
              </p>
            )}
          </form>
        </div>

        <footer className="sky-people-dialog-footer" data-person={type === 'person'}>
          {discard ? (
            <div className="sky-people-discard-bar">
              <span>Discard your changes?</span>
              <Button
                onClick={() => {
                  setDiscard(false)
                  setLeaveFor(null)
                }}
              >
                Keep editing
              </Button>
              <Button variant="danger" onClick={discardDraft}>
                Discard
              </Button>
            </div>
          ) : (
            <>
              {organizations.undo && <OrganizationUndo onClick={organizations.undo} disabled={busy} />}
              <div className="sky-people-dialog-footer-actions">
                <Button onClick={close} disabled={busy}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  form="sky-people-direct-form"
                  variant="primary"
                  loading={busy}
                  disabled={!canSave}
                >
                  {profile ? 'Save changes' : type === 'person' ? 'Add person' : 'Add org'}
                </Button>
              </div>
            </>
          )}
        </footer>
      </div>
    </Modal>
  )
}

export function PeopleEditor({
  type,
  profile,
  index,
  initialImport,
  onClose,
  onSaved,
  navigate,
}: {
  type: ProfileType
  profile?: ProfileDetail
  index: PeopleIndex
  initialImport?: SocialImport
  onClose: () => void
  onSaved: (profile: ProfileDetail) => void
  navigate: (path: string) => void
}) {
  if (!profile && type === 'person') {
    return (
      <AddPersonWizard
        index={index}
        initialImport={initialImport}
        onClose={onClose}
        onSaved={onSaved}
        navigate={navigate}
      />
    )
  }
  return (
    <DirectProfileEditor
      type={type}
      profile={profile}
      index={index}
      onClose={onClose}
      onSaved={onSaved}
      navigate={navigate}
    />
  )
}
