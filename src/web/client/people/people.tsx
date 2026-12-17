import './people.css'
import { ActionIcon, Button, Modal, Select, Textarea, TextInput } from '@mantine/core'
import { type MouseEvent, type ReactNode, useCallback, useEffect, useState } from 'react'
import { SOCIAL_NETWORK_LABEL, type SocialImport } from '#lib/social/types.ts'
import {
  profileHref,
  type PeopleIndex,
  type ProfileDetail,
  type ProfileSummary,
  type ProfileType,
} from '../../../service/handler/people/types.ts'
import { placeHref } from '../../../service/handler/places/types.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { ExtensionProfileCards } from '../extensions/extensions.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { CardLightbox, type LightboxImage } from './CardLightbox.tsx'
import { peopleApi } from './peopleApi.ts'
import { PeopleEditor } from './peopleEditor.tsx'
import { ReferencesDialog, RenameFileLink, SpellingsNotice } from './peopleReferences.tsx'

interface PeopleRoute {
  type: ProfileType
  slug: string
}
export function peopleRouteOf(path: string): PeopleRoute | null {
  const match = /^\/(people|orgs)(?:\/(.*))?$/.exec(path)
  if (!match) return null
  try {
    return { type: match[1] === 'people' ? 'person' : 'org', slug: decodeURIComponent(match[2] ?? '') }
  } catch {
    return { type: match[1] === 'people' ? 'person' : 'org', slug: match[2] ?? '' }
  }
}

function AppLink({
  href,
  navigate,
  children,
  className,
}: {
  href: string
  navigate: (path: string) => void
  children: ReactNode
  className?: string
}) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(href)
  }
  return (
    <a href={href} className={className} onClick={open}>
      {children}
    </a>
  )
}

function Avatar({ profile, large = false }: { profile: Pick<ProfileSummary, 'type' | 'name'>; large?: boolean }) {
  return (
    <span className="sky-people-avatar" data-large={large} data-kind={profile.type} aria-hidden="true">
      {profile.type === 'person' ? (
        profile.name
          .split(/\s+/)
          .filter(Boolean)
          .map((word) => word[0])
          .slice(0, 2)
          .join('')
          .toUpperCase()
      ) : (
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M4 21V4h11v17M15 10h5v11M1 21h22M8 8h3M8 12h3M8 16h3" />
        </svg>
      )}
    </span>
  )
}
const orgLabel = (profile: ProfileSummary) =>
  profile.kind === 'unknown'
    ? profile.sector
    : [profile.kind[0].toUpperCase() + profile.kind.slice(1), profile.sector].filter(Boolean).join(' · ')
const personLabel = (profile: ProfileSummary) =>
  [profile.title, profile.current.map((org) => org.name).join(', ')].filter(Boolean).join(' · ')

function ProfileRow({ profile, navigate }: { profile: ProfileSummary; navigate: (path: string) => void }) {
  return (
    <AppLink href={profileHref(profile)} navigate={navigate} className="sky-people-row">
      <Avatar profile={profile} />
      <span className="sky-people-row-text">
        <strong>{profile.name || 'Unnamed profile'}</strong>
        <span>{profile.type === 'person' ? personLabel(profile) : orgLabel(profile)}</span>
      </span>
      <span className="sky-people-row-date">
        {profile.lastInteraction ? (
          <time dateTime={profile.lastInteraction}>{profile.lastInteraction.slice(0, 10)}</time>
        ) : (
          '—'
        )}
      </span>
      <span className="sky-people-row-arrow" aria-hidden="true">
        ›
      </span>
    </AppLink>
  )
}

function OrganizationLookupError({
  name,
  error,
  refresh,
}: {
  name: string
  error: string
  refresh: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const retry = async () => {
    setBusy(true)
    try {
      await peopleApi('/organization/retry', { name })
      await refresh()
      setProblem('')
    } catch {
      setProblem('Sky couldn’t restart the lookup. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <p className="sky-people-notice" role="status">
      {name} is saved on this profile. {problem || error}{' '}
      <Button
        variant="primary-quiet"
        size="compact-sm"
        loading={busy}
        onClick={retry}
        aria-label={`Retry lookup for ${name}`}
      >
        Retry
      </Button>
    </p>
  )
}

function ProfilePage({
  profile,
  refresh,
  navigate,
  edit,
  addNote,
  updateReferences,
  unlinkActivity,
  unlinking,
  activityError,
  onInspectCard,
}: {
  profile: ProfileDetail
  refresh: () => Promise<void>
  navigate: (path: string) => void
  edit: () => void
  addNote: () => void
  updateReferences: () => void
  unlinkActivity: (path: string) => void
  unlinking: string | null
  activityError: string
  onInspectCard: (image: LightboxImage) => void
}) {
  const emails = [...new Set([...profile.emailBusiness, ...profile.emailPersonal])]
  const phones = [...new Set([...profile.phoneBusiness, ...profile.phonePersonal])]
  const pending = profile.organizationLookups?.filter((job) => !job.error).map((job) => job.name)
  const hasDetails = Boolean(
    emails.length ||
    phones.length ||
    profile.sites.length ||
    profile.location ||
    profile.met ||
    profile.aliases.length ||
    profile.current.length ||
    profile.past.length ||
    profile.tags.length,
  )
  const orgs = (values: ProfileDetail['current']) =>
    values.map((org, index) => (
      <li key={`${org.name}-${index}`}>
        {org.slug ? (
          <AppLink href={profileHref({ type: 'org', slug: org.slug })} navigate={navigate}>
            {org.name}
          </AppLink>
        ) : (
          org.name
        )}
      </li>
    ))
  return (
    <>
      <div className="sky-people-breadcrumb">
        <AppLink href={profile.type === 'person' ? '/people' : '/orgs'} navigate={navigate}>
          ‹ {profile.type === 'person' ? 'People' : 'Organizations'}
        </AppLink>
      </div>
      <header className="sky-people-profile-header">
        <Avatar profile={profile} large />
        <div>
          <h1>{profile.name || 'Unnamed profile'}</h1>
          <p>{profile.type === 'person' ? profile.title : orgLabel(profile)}</p>
          <SpellingsNotice profile={profile} open={updateReferences} />
          {profile.type === 'person' && profile.current.length > 0 && (
            <ul className="sky-people-inline-orgs">{orgs(profile.current)}</ul>
          )}
          {emails[0] && (
            <a className="sky-people-contact" href={`mailto:${emails[0]}`}>
              {emails[0]}
            </a>
          )}
        </div>
        <span className="sky-people-profile-actions">
          <Button onClick={addNote}>Add note</Button>
          <Button onClick={edit}>Edit</Button>
        </span>
      </header>
      {pending && pending.length > 0 && (
        <p className="sky-people-muted" role="status">
          Looking up {pending.length > 2 ? `${pending.length} organizations` : pending.join(' and ')}…
        </p>
      )}
      {profile.organizationLookups?.map(({ name, error }) =>
        error ? <OrganizationLookupError key={name} name={name} error={error} refresh={refresh} /> : null,
      )}
      <div className="sky-people-profile-columns">
        <div className="sky-people-profile-content">
          {profile.html && (
            <section>
              {!/^<h[1-6]\b/.test(profile.html) && <h2>{profile.type === 'person' ? 'About' : 'Overview'}</h2>}
              <RenderedHtml html={profile.html} className="sky-people-prose" />
            </section>
          )}
          {profile.type === 'person' && profile.cards.length > 0 && (
            <section className="sky-people-cards-section">
              <h2>Business card</h2>
              <p>Attached to this profile. Tap to inspect.</p>
              <div className="sky-people-card-gallery">
                {profile.cards.map((card) => (
                  <button
                    key={card.file}
                    type="button"
                    className="sky-people-card-item"
                    onClick={() => onInspectCard({ src: card.url, label: card.label })}
                  >
                    <img src={card.url} alt={card.label} />
                    <span>{card.label}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {profile.type === 'org' && profile.people.length > 0 && (
            <section>
              <h2>
                People <span className="sky-people-count">{profile.people.length}</span>
              </h2>
              {profile.people.map((person) => (
                <ProfileRow key={person.id} profile={person} navigate={navigate} />
              ))}
            </section>
          )}
          {profile.activity.length > 0 && (
            <section>
              <h2>Recent activity</h2>
              {activityError && (
                <p className="sky-people-error" role="alert">
                  {activityError}
                </p>
              )}
              <ul className="sky-people-activity">
                {profile.activity.map((item) => (
                  <li key={item.path}>
                    <AppLink href={fileHref(item.path)} navigate={navigate}>
                      {item.label}
                    </AppLink>
                    {item.date && <time dateTime={item.date}>{item.date.slice(0, 10)}</time>}
                    {item.via === 'rel' && (
                      <ActionIcon
                        variant="danger-quiet"
                        size="sm"
                        className="sky-people-activity-remove"
                        aria-label={`Unlink ${item.label} from ${profile.name}`}
                        title={`Remove ${profile.name} from this file's rel field`}
                        loading={unlinking === item.path}
                        disabled={unlinking !== null}
                        onClick={() => unlinkActivity(item.path)}
                      >
                        <span aria-hidden="true">×</span>
                      </ActionIcon>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <aside className="sky-people-details" aria-label="Profile details">
          {hasDetails && <h2>Details</h2>}
          <dl>
            {emails.length > 0 && (
              <>
                <dt>Email</dt>
                <dd>
                  {emails.map((email) => (
                    <a key={email} href={`mailto:${email}`}>
                      {email}
                    </a>
                  ))}
                </dd>
              </>
            )}
            {phones.length > 0 && (
              <>
                <dt>Phone</dt>
                <dd>
                  {phones.map((phone) => (
                    <a key={phone} href={`tel:${phone.replace(/[^\d+]/g, '')}`}>
                      {phone}
                    </a>
                  ))}
                </dd>
              </>
            )}
            {profile.sites.length > 0 && (
              <>
                <dt>Links</dt>
                <dd>
                  {profile.sites.map((site) =>
                    /^https?:\/\//i.test(site) ? (
                      <a key={site} href={site} target="_blank" rel="noreferrer">
                        {site.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/$/, '')}
                      </a>
                    ) : (
                      <span key={site}>{site}</span>
                    ),
                  )}
                </dd>
              </>
            )}
            {profile.location && (
              <>
                <dt>Location</dt>
                <dd>
                  {profile.locationRef ? (
                    <AppLink href={placeHref(profile.locationRef)} navigate={navigate}>
                      {profile.locationLabel}
                    </AppLink>
                  ) : (
                    profile.locationLabel
                  )}
                </dd>
              </>
            )}
            {profile.met && (
              <>
                <dt>First met</dt>
                <dd>{profile.met}</dd>
              </>
            )}
            {profile.aliases.length > 0 && (
              <>
                <dt>Also known as</dt>
                <dd>{profile.aliases.join(', ')}</dd>
              </>
            )}
          </dl>
          {profile.current.length > 0 && (
            <section>
              <h3>Current organizations</h3>
              <ul>{orgs(profile.current)}</ul>
            </section>
          )}
          {profile.past.length > 0 && (
            <section>
              <h3>Past organizations</h3>
              <ul>{orgs(profile.past)}</ul>
            </section>
          )}
          {profile.tags.length > 0 && (
            <section>
              <h3>Tags</h3>
              <div className="sky-people-tags">
                {profile.tags.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>
            </section>
          )}
          <ExtensionProfileCards profile={{ id: profile.id, type: profile.type, name: profile.name }} />
          <AppLink href={fileHref(profile.id)} navigate={navigate} className="sky-people-source">
            Open notebook file ↗
          </AppLink>
          <RenameFileLink profile={profile} open={updateReferences} />
        </aside>
      </div>
    </>
  )
}

export function PeopleMain({ route, navigate }: { route: PeopleRoute; navigate: (path: string) => void }) {
  const [index, setIndex] = useState<PeopleIndex | null>(null)
  const [profile, setProfile] = useState<ProfileDetail | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<string | null>(null)
  const [sort, setSort] = useState<string | null>('name')
  const [editing, setEditing] = useState(false)
  const [job, setJob] = useState<SocialImport | undefined>()
  const [resume, setResume] = useState<SocialImport | undefined>()
  const [cardLightbox, setCardLightbox] = useState<LightboxImage | null>(null)
  const [dismissError, setDismissError] = useState<{ id: string; message: string }>()
  const [noteOpen, setNoteOpen] = useState(false)
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState('')
  const [savingNote, setSavingNote] = useState(false)
  const [unlinking, setUnlinking] = useState<string | null>(null)
  const [activityError, setActivityError] = useState('')
  const [referencesOpen, setReferencesOpen] = useState(false)
  /** The name a save just replaced, which the references dialog starts with */
  const [replaced, setReplaced] = useState<string>()
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [next, detail] = await Promise.all([
          peopleApi<PeopleIndex>('', undefined, signal),
          route.slug
            ? peopleApi<ProfileDetail>(
                `/profile?type=${route.type}&slug=${encodeURIComponent(route.slug)}`,
                undefined,
                signal,
              )
            : Promise.resolve(null),
        ])
        setIndex(next)
        setProfile(detail)
        setError('')
      } catch (error) {
        if (!signal?.aborted) setError(error instanceof Error ? error.message : 'Could not load your profiles.')
      }
    },
    [route.type, route.slug],
  )
  useEffect(() => {
    const abort = new AbortController()
    void load(abort.signal)
    return () => abort.abort()
  }, [load])
  const section = route.type === 'person' ? 'People' : 'Organizations'
  useEffect(() => {
    document.title = `sky · ${profile?.name || section}`
  }, [profile?.name, section])
  const socialAvailable = Boolean(
    index &&
    (index.linkedInAvailable ||
      index.socialNetworks?.linkedin ||
      index.socialNetworks?.x ||
      index.socialNetworks?.instagram),
  )
  useEffect(() => {
    if (!socialAvailable || editing) return
    const abort = new AbortController()
    const refreshImport = () => {
      void peopleApi<SocialImport | null>('/social', undefined, abort.signal)
        .then((value) => setJob(value && !value.dismissed && value.status !== 'failed' ? value : undefined))
        .catch(() => {})
    }
    refreshImport()
    const timer = job?.status === 'running' ? setInterval(refreshImport, 3000) : undefined
    return () => {
      abort.abort()
      clearInterval(timer)
    }
  }, [socialAvailable, editing, job?.status])
  const lookups = profile?.organizationLookups
  useEffect(() => {
    if (editing || noteOpen || referencesOpen || unlinking !== null) return
    const abort = new AbortController()
    const refresh = () => {
      if (!document.hidden) void load(abort.signal)
    }
    window.addEventListener('focus', refresh)
    const timer = setInterval(refresh, 30_000)
    // Check the small queue while research runs. Reload the directory only when a result is ready.
    const pending = lookups?.filter((job) => !job.error)
    const lookupTimer = pending?.length
      ? setInterval(() => {
          if (document.hidden) return
          void peopleApi<string[]>('/organization/pending', undefined, abort.signal)
            .then((names) => {
              if (!abort.signal.aborted && pending.some((job) => !names.includes(job.name))) refresh()
            })
            .catch(() => {})
        }, 2000)
      : undefined
    return () => {
      abort.abort()
      clearInterval(timer)
      clearInterval(lookupTimer)
      window.removeEventListener('focus', refresh)
    }
  }, [load, editing, noteOpen, referencesOpen, unlinking, lookups])
  const saved = (next: ProfileDetail) => {
    // A new name leaves the old one in other files: offer to update them, as a rename does
    if (profile && profile.id === next.id && profile.name !== next.name)
      if (next.renameFile || next.spellings.some((spelling) => spelling.name === profile.name)) {
        setReplaced(profile.name)
        setReferencesOpen(true)
      }
    setEditing(false)
    setResume(undefined)
    setJob(undefined)
    if (route.slug === next.slug) {
      setProfile(next)
      void load()
    } else navigate(profileHref(next))
  }
  const saveNote = async () => {
    if (!profile) return
    setSavingNote(true)
    setNoteError('')
    try {
      setProfile(
        await peopleApi<ProfileDetail>('/note', {
          type: profile.type,
          id: profile.id,
          revision: profile.revision,
          text: note,
        }),
      )
      setNoteOpen(false)
      setNote('')
    } catch (error) {
      setNoteError(error instanceof Error ? error.message : 'Could not save your note.')
    } finally {
      setSavingNote(false)
    }
  }
  const unlinkActivity = async (path: string) => {
    if (!profile || unlinking !== null) return
    setUnlinking(path)
    setActivityError('')
    try {
      setProfile(
        await peopleApi<ProfileDetail>('/activity/unlink', {
          type: profile.type,
          id: profile.id,
          path,
        }),
      )
    } catch (error) {
      setActivityError(error instanceof Error ? error.message : 'Could not unlink this activity. Try again.')
    } finally {
      setUnlinking(null)
    }
  }
  const rows = index ? (route.type === 'person' ? index.people : index.orgs) : []
  const needle = query.trim().toLowerCase()
  const visible = rows
    .filter(
      (item) =>
        (!needle ||
          [
            item.name,
            ...item.aliases,
            item.title,
            item.locationLabel,
            ...item.sites,
            ...item.emailBusiness,
            ...item.emailPersonal,
            ...item.phoneBusiness,
            ...item.phonePersonal,
            ...item.current.map((org) => org.name),
          ]
            .join(' ')
            .toLowerCase()
            .includes(needle)) &&
        (!filter || (route.type === 'person' ? item.current.some((org) => org.id === filter) : item.kind === filter)),
    )
    .sort((a, b) =>
      needle
        ? b.score - a.score || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
        : sort === 'recent'
          ? (b.lastInteraction ?? '').localeCompare(a.lastInteraction ?? '') || a.name.localeCompare(b.name)
          : a.name.localeCompare(b.name),
    )
  const filterOptions =
    route.type === 'person'
      ? (index?.orgs ?? [])
          .filter((org) => rows.some((person) => person.current.some((choice) => choice.id === org.id)))
          .map((org) => ({ value: org.id, label: org.name }))
      : [
          { value: 'company', label: 'Companies' },
          { value: 'nonprofit', label: 'Nonprofits' },
          { value: 'government', label: 'Government' },
          { value: 'unknown', label: 'Not specified' },
        ].filter((option) => rows.some((org) => org.kind === option.value))

  return (
    <main className="sky-main sky-people-main">
      {error && (
        <div className="sky-people-error" role="alert">
          {error}{' '}
          <Button
            onClick={() => {
              void load()
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {!index && !error && (
        <p role="status" className="sky-people-muted">
          Loading {section}…
        </p>
      )}
      {index &&
        (route.slug ? (
          profile && (
            <ProfilePage
              profile={profile}
              refresh={load}
              navigate={navigate}
              edit={() => setEditing(true)}
              addNote={() => setNoteOpen(true)}
              updateReferences={() => setReferencesOpen(true)}
              unlinkActivity={(path) => void unlinkActivity(path)}
              unlinking={unlinking}
              activityError={activityError}
              onInspectCard={setCardLightbox}
            />
          )
        ) : (
          <>
            <header className="sky-people-heading">
              <div>
                <h1>{section}</h1>
                <p>People, organizations, and your shared history.</p>
              </div>
              <Button variant="primary" onClick={() => setEditing(true)}>
                ＋ {route.type === 'person' ? 'Add person' : 'Add org'}
              </Button>
            </header>
            <nav className="sky-people-tabs" aria-label="People and organizations">
              <AppLink href="/people" navigate={navigate} className={route.type === 'person' ? 'active' : ''}>
                People <span>{index.people.length}</span>
              </AppLink>
              <AppLink href="/orgs" navigate={navigate} className={route.type === 'org' ? 'active' : ''}>
                Organizations <span>{index.orgs.length}</span>
              </AppLink>
            </nav>
            {job && (
              <div className="sky-people-resume">
                <span>
                  {job.status === 'running'
                    ? `A ${SOCIAL_NETWORK_LABEL[job.network]} import is in progress.`
                    : `Your ${SOCIAL_NETWORK_LABEL[job.network]} draft is ready.`}
                </span>
                <Button
                  onClick={() => {
                    setResume(job)
                    setEditing(true)
                  }}
                >
                  Open import
                </Button>
                <Button
                  size="compact-sm"
                  onClick={() => {
                    setDismissError(undefined)
                    void peopleApi('/social/dismiss', { id: job.id })
                      .then(() => setJob(undefined))
                      .catch((error) =>
                        setDismissError({
                          id: job.id,
                          message: `Couldn’t dismiss this notice. ${error instanceof Error ? error.message : 'Try again.'}`,
                        }),
                      )
                  }}
                >
                  Dismiss
                </Button>
                {dismissError?.id === job.id && (
                  <p className="sky-people-error" role="alert">
                    {dismissError.message}
                  </p>
                )}
              </div>
            )}
            {rows.length > 0 && (
              <div className="sky-people-tools">
                <TextInput
                  aria-label={route.type === 'person' ? 'Search people' : 'Search organizations'}
                  placeholder={route.type === 'person' ? 'Search people…' : 'Search organizations…'}
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                />
                <Select
                  aria-label={route.type === 'person' ? 'Filter by organization' : 'Filter by type'}
                  placeholder={route.type === 'person' ? 'All organizations' : 'All types'}
                  value={filter}
                  clearable
                  searchable
                  onChange={setFilter}
                  data={filterOptions}
                  disabled={!filterOptions.length}
                />
                <Select
                  aria-label="Sort profiles"
                  value={needle ? 'score' : sort}
                  onChange={setSort}
                  disabled={Boolean(needle)}
                  data={
                    needle
                      ? [{ value: 'score', label: 'Most relevant' }]
                      : [
                          { value: 'name', label: 'Name A–Z' },
                          { value: 'recent', label: 'Last interaction' },
                        ]
                  }
                />
              </div>
            )}
            {visible.length ? (
              <div className="sky-people-list">
                <div className="sky-people-list-label">
                  <span>
                    {visible.length}{' '}
                    {route.type === 'person'
                      ? visible.length === 1
                        ? 'person'
                        : 'people'
                      : visible.length === 1
                        ? 'organization'
                        : 'organizations'}
                  </span>
                  <span>Last interaction</span>
                </div>
                {visible.map((item) => (
                  <ProfileRow key={item.id} profile={item} navigate={navigate} />
                ))}
              </div>
            ) : (
              <div className="sky-people-empty">
                <Avatar profile={{ type: route.type, name: '＋' }} large />
                <h2>
                  {rows.length
                    ? 'No matches'
                    : route.type === 'person'
                      ? 'Start with someone you know'
                      : 'Give your organizations a home'}
                </h2>
                <p>
                  {rows.length
                    ? 'Try another name or clear the filters.'
                    : route.type === 'person'
                      ? 'Add someone from a social profile, business card, or by hand. Keep their context and your shared history together.'
                      : 'A name is enough to start. Add details and connect people as you go.'}
                </p>
                <Button
                  variant="primary"
                  onClick={() => {
                    if (rows.length) {
                      setQuery('')
                      setFilter(null)
                    } else setEditing(true)
                  }}
                >
                  {rows.length
                    ? 'Clear filters'
                    : route.type === 'person'
                      ? 'Add your first person'
                      : 'Add your first organization'}
                </Button>
              </div>
            )}
          </>
        ))}
      {editing && index && (
        <PeopleEditor
          type={resume ? 'person' : route.type}
          profile={resume ? undefined : (profile ?? undefined)}
          index={index}
          initialImport={resume}
          navigate={navigate}
          onClose={() => {
            setEditing(false)
            setResume(undefined)
            void load()
          }}
          onSaved={saved}
        />
      )}
      {profile && (
        <ReferencesDialog
          profile={profile}
          opened={referencesOpen}
          initial={replaced}
          onClose={() => {
            setReferencesOpen(false)
            setReplaced(undefined)
          }}
          onUpdated={() => {
            void load()
          }}
        />
      )}
      <Modal
        opened={noteOpen}
        onClose={() => {
          if (!savingNote) setNoteOpen(false)
        }}
        title={`Add a note${profile ? ` · ${profile.name}` : ''}`}
        size="lg"
        closeOnClickOutside={false}
      >
        <Textarea
          aria-label="Note"
          placeholder="What would you like to remember?"
          autosize
          minRows={5}
          value={note}
          onChange={(event) => setNote(event.currentTarget.value)}
        />
        {noteError && (
          <p role="alert" className="sky-people-error">
            {noteError}
          </p>
        )}
        <div className="sky-people-form-actions">
          <Button onClick={() => setNoteOpen(false)} disabled={savingNote}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void saveNote()
            }}
            loading={savingNote}
            disabled={!note.trim()}
          >
            Save note
          </Button>
        </div>
      </Modal>
      <CardLightbox image={cardLightbox} onClose={() => setCardLightbox(null)} />
    </main>
  )
}
