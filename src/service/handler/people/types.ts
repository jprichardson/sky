import type { OrganizationDraft, OrganizationRequest } from '#commands/all/org/lib/document.ts'
import { orgNameKey } from '#commands/all/org/lib/name.ts'
import type { LinkedInImportHost } from '#lib/linkedin/types.ts'
import { linkedInUrl } from '#lib/linkedin/types.ts'
import type { BusinessCardScanner, CardPhotoSide } from '#lib/people/businessCard.ts'
import type { SocialImportHost, SocialNetwork } from '#lib/social/types.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { Scores } from '../vocabulary/mod.ts'

export type ProfileType = 'person' | 'org'
export type OrgKind = 'company' | 'nonprofit' | 'government' | 'unknown'

/** An unfiled organization stays editable until the person is saved. */
export interface OrganizationChoice {
  name: string
  id?: string
  slug?: string
  linkedin?: string
  create?: boolean
}

export interface ProfileFields {
  type: ProfileType
  name: string
  aliases: string[]
  title: string
  location: string
  emailPersonal: string[]
  emailBusiness: string[]
  /** Only loaded with the full profile. Omit on save to leave existing tags untouched. */
  tags?: string[]
  phonePersonal: string[]
  phoneBusiness: string[]
  sites: string[]
  met: string
  current: OrganizationChoice[]
  past: OrganizationChoice[]
  kind: OrgKind
  sector: string
}

export interface ProfileSummary extends ProfileFields {
  /** Notebook-relative filename, including its extension; used by the editor. */
  id: string
  /** How the location reads: Burlington, VT, USA. Text from before places reads as written. */
  locationLabel: string
  /** The saved place the location links to; empty when it names none. */
  locationRef: string
  /** Public route, independent of the notebook folder hierarchy. */
  slug: string
  score: number
  lastInteraction?: string
}

export interface ProfileActivity {
  path: string
  label: string
  date?: string
  via: string
}

export interface ProfileCardAttachment {
  file: string
  label: string
  url: string
}

export interface ProfileDetail extends ProfileSummary {
  revision: string
  /** Unlinked affiliations whose organization files are being prepared or need a retry. */
  organizationLookups?: { name: string; error?: string }[]
  html: string
  tags: string[]
  activity: ProfileActivity[]
  people: ProfileSummary[]
  cards: ProfileCardAttachment[]
  /** Other spellings of the name that other files still use */
  spellings: SpellingUse[]
  /** Where the profile's file would go to carry its current name, when it does not yet */
  renameFile?: string
}

/** Another spelling of a profile's name, and how many other files still use it. */
export interface SpellingUse {
  name: string
  files: number
}

export interface ReferenceFile {
  /** Notebook-relative file */
  id: string
  label: string
  /** Where it lives: meetings, messages, ai-chats, people… */
  kind: string
  date?: string
  /** Its content hash when previewed; the update writes only an unchanged file */
  revision: string
  /** `path` changes count how many times the file writes out the old path */
  changes: Array<{ field: string; before: string; after: string; count?: number }>
}

export interface ReferencePreview {
  /** The name the files will use */
  name: string
  /** The profile's file, renamed to carry that name */
  file?: { from: string; to: string }
  files: ReferenceFile[]
  skipped: Array<{ id: string; label: string; reason: string }>
}

export interface ReferenceResult {
  updated: number
  /** The profile's file after the rename */
  file?: string
  skipped: Array<{ id: string; label: string; reason: string }>
}

export interface PeopleIndex {
  people: ProfileSummary[]
  orgs: ProfileSummary[]
  linkedInAvailable: boolean
  socialNetworks: Record<SocialNetwork, boolean>
  cardScanAvailable: boolean
}

export function companyLink(value: string): string | null {
  try {
    return linkedInUrl(value, 'org').toLowerCase()
  } catch {
    return null
  }
}

type OrganizationIdentity = Pick<ProfileSummary, 'id' | 'name' | 'aliases' | 'sites'>

export function organizationMatches<T extends OrganizationIdentity>(choice: OrganizationChoice, orgs: T[]): T[] {
  if (choice.id) return orgs.filter((org) => org.id === choice.id)
  const url = choice.linkedin ? companyLink(choice.linkedin) : null
  if (url) {
    const matches = orgs.filter((org) => org.sites.some((site) => companyLink(site) === url))
    if (matches.length) return matches
  }
  if (choice.create) return []
  const name = orgNameKey(choice.name)
  return orgs.filter((org) => [org.name, ...org.aliases].some((alias) => orgNameKey(alias) === name))
}

export interface SaveProfile extends ProfileFields {
  id?: string
  revision?: string
  /** Initial notes; existing prose is edited separately or appended with a revision. */
  notes?: string
  allowNamesake?: boolean
  /** Staged business card photos to attach when creating this person. */
  cardPhotos?: Array<{ id: string; side: CardPhotoSide }>
}

export interface PeopleOptions {
  peopleDir: string
  orgsDir: string
  stateDir: string
  /** Entity files root (`DIR_FILES`, `<userDataDir>/files`) for saving and serving person attachments such as business cards. */
  filesRoot?: string
  now?: () => ZonedDateTime
  linkedIn?: LinkedInImportHost
  social?: SocialImportHost
  /** Override vision extraction for business cards in tests. */
  scanBusinessCard?: BusinessCardScanner
  scores?: () => Pick<Scores, 'people' | 'orgs'>
  /** Looks a new organization up as org:new does; org:new's own lookup when absent */
  draftOrganization?: (request: OrganizationRequest) => Promise<OrganizationDraft>
  /**
   * Saves the place a location's text names, found on Google Maps, and gives its reference; null
   * when Google Maps is not set up. Absent, text that names no saved place is refused.
   */
  addPlace?: (text: string) => Promise<string | null>
}

export class ProfileError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 503 = 400,
  ) {
    super(message)
  }
}

export const blankProfile = (type: ProfileType): ProfileFields => ({
  type,
  name: '',
  aliases: [],
  title: '',
  location: '',
  emailPersonal: [],
  emailBusiness: [],
  phonePersonal: [],
  phoneBusiness: [],
  sites: [],
  met: '',
  current: [],
  past: [],
  kind: 'unknown',
  sector: '',
})

export function profileHref(profile: { type: ProfileType; slug: string }): string {
  return `/${profile.type === 'person' ? 'people' : 'orgs'}/${encodeURIComponent(profile.slug)}`
}
