import { Button, Checkbox, Select, TagsInput, Textarea, TextInput } from '@mantine/core'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  profileHref,
  type ProfileDetail,
  type ProfileFields,
  type ProfileSummary,
  type ProfileType,
} from '../../../service/handler/people/types.ts'
import { LocationPicker } from '../places/LocationPicker.tsx'
import type { LightboxImage } from './CardLightbox.tsx'
import { EmailAddresses } from './EmailAddresses.tsx'
import { OrganizationFields } from './OrganizationFields.tsx'
import { contactReview } from './organizations.ts'
import { PersonTags } from './PersonTags.tsx'
import type { OrganizationEditor } from './useOrganizationEditor.ts'

export interface AttachedCardPreview {
  id: string
  side: 'front' | 'back'
  url: string
}

export function ProfileFormFields({
  type,
  profile,
  organizations,
  draft,
  notes,
  more,
  duplicates,
  namesake,
  attachedCards,
  autoFocusName = true,
  onFieldChange,
  onNotesChange,
  onMoreToggle,
  onNamesakeChange,
  onDuplicateClick,
  onPreviewCard,
  onRemoveCards,
}: {
  type: ProfileType
  profile?: ProfileDetail
  organizations: OrganizationEditor
  draft: ProfileFields
  notes: string
  more: boolean
  duplicates: ProfileSummary[]
  namesake: boolean
  attachedCards?: AttachedCardPreview[]
  autoFocusName?: boolean
  onFieldChange: <K extends keyof ProfileFields>(key: K, value: ProfileFields[K]) => void
  onNotesChange: (value: string) => void
  onMoreToggle: () => void
  onNamesakeChange: (value: boolean) => void
  onDuplicateClick: (href: string) => void
  onPreviewCard?: (image: LightboxImage) => void
  onRemoveCards?: () => void
}) {
  const contacts = useRef<HTMLDivElement>(null)
  const reviewInput = useRef<HTMLInputElement>(null)
  const [reviewing, setReviewing] = useState<ReturnType<typeof contactReview>>(null)
  const [kept, setKept] = useState<string>()
  const review = profile && type === 'person' ? contactReview(profile.current, draft, organizations.orgs) : null
  const reviewField = reviewing?.business ? 'emailBusiness' : reviewing?.personalEmail ? 'emailPersonal' : 'sites'
  // Undo and subsequent affiliation changes start a fresh review. Editing contact values keeps it open.
  useLayoutEffect(() => {
    setReviewing(null)
    setKept(undefined)
  }, [draft.current, draft.past])

  const reviewContacts = () => {
    if (reviewing) {
      setKept(review?.message)
      setReviewing(null)
      return
    }
    setReviewing(review)
  }
  useLayoutEffect(() => {
    if (!reviewing) return
    contacts.current?.scrollIntoView({ block: 'nearest' })
    reviewInput.current?.focus({ preventScroll: true })
  }, [reviewing])

  const emails = (key: 'emailBusiness' | 'emailPersonal', label: string) => (
    <EmailAddresses
      label={label}
      ref={reviewing && key === reviewField ? reviewInput : undefined}
      value={draft[key]}
      onChange={(values) => onFieldChange(key, values)}
    />
  )
  const list = (key: 'phoneBusiness' | 'phonePersonal' | 'sites', label: string, placeholder: string) => (
    <TagsInput
      label={label}
      ref={reviewing && key === reviewField ? reviewInput : undefined}
      placeholder={draft[key].length ? undefined : placeholder}
      value={draft[key]}
      onChange={(values) => onFieldChange(key, values)}
      splitChars={key === 'sites' ? [';'] : [',', ';']}
    />
  )
  const aliases = (
    <TagsInput
      label="Also known as"
      placeholder={draft.aliases.length ? undefined : 'Nickname, handle, or alternate spelling'}
      value={draft.aliases}
      onChange={(value) => onFieldChange('aliases', value)}
      splitChars={[';']}
    />
  )
  const websites = list('sites', 'Websites', 'https://linkedin.com/in/… or https://example.com')
  const showPersonal = Boolean(
    profile?.emailPersonal.length ||
    profile?.phonePersonal.length ||
    reviewing?.personalEmail ||
    (!more && (draft.emailPersonal.some(Boolean) || draft.phonePersonal.length)),
  )
  const personal = (
    <div className="sky-people-form-row">
      {emails('emailPersonal', 'Personal email')}
      {list('phonePersonal', 'Personal phone', 'Personal phone number')}
    </div>
  )
  return (
    <div className="sky-people-form-fields" data-type={type}>
      <div className={type === 'person' ? 'sky-people-form-row' : undefined}>
        <TextInput
          label="Name"
          placeholder={type === 'person' ? 'Full name' : 'Organization name'}
          required
          autoFocus={autoFocusName}
          value={draft.name}
          onChange={(event) => onFieldChange('name', event.currentTarget.value)}
          maxLength={300}
        />

        {type === 'person' && (
          <TextInput
            label="Role"
            placeholder="What they do"
            value={draft.title}
            onChange={(event) => onFieldChange('title', event.currentTarget.value)}
          />
        )}
      </div>
      {duplicates.length > 0 && (
        <div className="sky-people-duplicates">
          <p>Already in your notebook:</p>
          {duplicates.map((item) => (
            <a
              key={item.id}
              href={profileHref(item)}
              onClick={(event) => {
                if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                onDuplicateClick(profileHref(item))
              }}
            >
              {item.name} · {item.title || item.sites[0] || item.id}
            </a>
          ))}
          {type === 'person' ? (
            <Checkbox
              label="This is a different person with the same name"
              checked={namesake}
              onChange={(event) => onNamesakeChange(event.currentTarget.checked)}
            />
          ) : (
            <p>An organization needs a name of its own.</p>
          )}
        </div>
      )}

      {type === 'org' && aliases}
      {type === 'person' ? (
        <>
          <OrganizationFields editor={organizations} name={draft.name} />
          <div className="sky-people-contacts" ref={contacts}>
            {review && kept !== review.message && (
              <div className="sky-people-contact-review" role="status">
                <svg
                  width="19"
                  height="19"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  fill="none"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 11v5m0-9v.3" />
                </svg>
                <span>{review.message}</span>
                <Button size="compact-sm" variant="primary-quiet" onClick={reviewContacts}>
                  {reviewing ? 'Keep details' : 'Review'}
                </Button>
              </div>
            )}
            <div className="sky-people-form-row">
              {emails('emailBusiness', 'Work email')}
              {list('phoneBusiness', 'Work phone', 'Add a phone number')}
            </div>
            {showPersonal && personal}
            {reviewing?.website && websites}
          </div>
          <PersonTags value={draft.tags ?? []} onChange={(value) => onFieldChange('tags', value)} />
        </>
      ) : (
        <div className="sky-people-form-row">
          {list('sites', 'Websites', 'https://example.com')}
          <Select
            label="Type"
            value={draft.kind}
            onChange={(value) => onFieldChange('kind', (value ?? 'unknown') as ProfileFields['kind'])}
            data={[
              { value: 'unknown', label: 'Not specified' },
              { value: 'company', label: 'Company' },
              { value: 'nonprofit', label: 'Nonprofit' },
              { value: 'government', label: 'Government' },
            ]}
          />
        </div>
      )}

      {attachedCards && attachedCards.length > 0 && (
        <div className="sky-people-card-strip">
          <div className="sky-people-card-thumbs">
            {attachedCards.map((card) => {
              const label = card.side === 'front' ? 'Business card (front)' : 'Business card (back)'
              return (
                <button
                  key={card.id}
                  type="button"
                  className="sky-people-card-thumb"
                  onClick={() => onPreviewCard?.({ src: card.url, label })}
                  aria-label={`Inspect ${label}`}
                >
                  <img src={card.url} alt={label} />
                </button>
              )
            })}
          </div>
          <div className="sky-people-card-strip-copy">
            <strong>Business card attached ({attachedCards.length === 2 ? 'front & back' : 'front'})</strong>
            <span>Saved with this person’s profile. Tap a thumbnail to inspect.</span>
          </div>
          {onRemoveCards && (
            <Button size="compact-sm" onClick={onRemoveCards}>
              Remove
            </Button>
          )}
        </div>
      )}

      {!profile && (
        <Textarea
          label={type === 'person' ? 'Notes' : 'About'}
          placeholder={
            type === 'person' ? 'How you met, context, or anything to remember…' : 'What does this organization do?'
          }
          autosize
          minRows={3}
          maxRows={10}
          value={notes}
          onChange={(event) => onNotesChange(event.currentTarget.value)}
        />
      )}

      <button type="button" className="sky-people-more" aria-expanded={more} onClick={onMoreToggle}>
        {more ? 'Fewer details' : 'More details'}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={more ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
      </button>

      {more && (
        <div className="sky-people-more-section">
          {type === 'person' && aliases}
          <LocationPicker
            value={draft.location}
            valueLabel={profile?.location === draft.location ? profile.locationLabel : ''}
            onChange={(value) => onFieldChange('location', value)}
          />
          {type === 'person' ? (
            <>
              {!reviewing?.website && websites}
              {!showPersonal && personal}
              <div className="sky-people-met-row">
                <TextInput
                  label="First met"
                  placeholder="YYYY-MM-DD"
                  description="A year or year and month is fine too."
                  value={draft.met === 'Never' ? '' : draft.met}
                  disabled={draft.met === 'Never'}
                  onChange={(event) => onFieldChange('met', event.currentTarget.value)}
                />
                <Checkbox
                  className="sky-people-never-met"
                  label="Never met"
                  checked={draft.met === 'Never'}
                  onChange={(event) => onFieldChange('met', event.currentTarget.checked ? 'Never' : '')}
                />
              </div>
            </>
          ) : (
            <TextInput
              label="Sector"
              value={draft.sector}
              onChange={(event) => onFieldChange('sector', event.currentTarget.value)}
            />
          )}
        </div>
      )}
    </div>
  )
}
