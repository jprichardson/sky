import { orgNameKey } from '#commands/all/org/lib/name.ts'
import {
  organizationMatches,
  type OrganizationChoice,
  type ProfileFields,
  type ProfileSummary,
} from '../../../service/handler/people/types.ts'

export type Organizations = Pick<ProfileFields, 'current' | 'past'>
export type Destination = { status: keyof Organizations; replacing?: OrganizationChoice }

const sameOrganization = (a: OrganizationChoice, b: OrganizationChoice) =>
  a.id && b.id ? a.id === b.id : orgNameKey(a.name) === orgNameKey(b.name)

/** Replace only the selected affiliation. Returning to a former employer also removes its old entry. */
export function assignOrganization(
  lists: Organizations,
  { status, replacing }: Destination,
  choice: OrganizationChoice,
): Organizations {
  const other = status === 'current' ? 'past' : 'current'
  if (lists[status].some((item) => sameOrganization(item, choice))) {
    return {
      current: lists.current,
      past: lists.past,
      [other]: lists[other].filter((item) => !sameOrganization(item, choice)),
    }
  }
  const existing = lists[other].find((item) => sameOrganization(item, choice))
  const selected = existing ?? choice
  const past = lists.past.filter((item) => !sameOrganization(item, selected))
  if (status === 'past') {
    return { current: lists.current.filter((item) => !sameOrganization(item, selected)), past: [selected, ...past] }
  }
  if (!replacing) return { current: [...lists.current, selected], past }
  return {
    current: lists.current.map((item) => (sameOrganization(item, replacing) ? selected : item)),
    past: [replacing, ...past.filter((item) => !sameOrganization(item, replacing))],
  }
}

function hostname(value: string): string {
  try {
    return new URL(value.includes('://') ? value : 'https://' + value).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const sharedHost = /(^|\.)(linkedin\.com|instagram\.com|x\.com|twitter\.com|facebook\.com|github\.com|wikipedia\.org)$/
const domains = (org: ProfileSummary) => org.sites.map(hostname).filter((domain) => domain && !sharedHost.test(domain))
export const organizationSite = (org: ProfileSummary) => domains(org)[0]

function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

interface Suggestion {
  choice: OrganizationChoice
  site?: string
  status?: keyof Organizations
}

/** Search includes unsaved choices so a move never creates a second copy of a new organization. */
export function organizationSuggestions(query: string, orgs: ProfileSummary[], lists: Organizations) {
  const typed = query.trim()
  const key = orgNameKey(typed)
  const search = fold(typed)
  const matches: Array<Suggestion & { rank: number; score: number }> = []
  let exact = false
  const consider = (choice: OrganizationChoice, org?: ProfileSummary) => {
    const names = [choice.name, ...(org?.aliases ?? [])]
    const site = org && organizationSite(org)
    const named = names.some((name) => orgNameKey(name) === key)
    if (named) exact = true
    const rank = named
      ? 0
      : names.some((name) => fold(name).startsWith(search))
        ? 1
        : names.some((name) => name.split(/\s+/).some((word) => fold(word).startsWith(search)))
          ? 2
          : names.some((name) => fold(name).includes(search)) || (site && fold(site).includes(search))
            ? 3
            : -1
    if (rank < 0) return
    const status = (['current', 'past'] as const).find((group) =>
      lists[group].some((item) => sameOrganization(item, choice)),
    )
    matches.push({ choice, site, status, rank, score: org?.score ?? 0 })
  }
  if (search) {
    for (const org of orgs) consider({ id: org.id, name: org.name }, org)
    for (const choice of [...lists.current, ...lists.past]) {
      if (!choice.id && !organizationMatches(choice, orgs).length) consider(choice)
    }
  }
  matches.sort((a, b) => a.rank - b.rank || b.score - a.score || a.choice.name.localeCompare(b.choice.name))
  return { results: matches.slice(0, 5), create: search && !exact ? typed : '' }
}

/** Only flag contact details for affiliations moved out of Current during this edit. */
export function contactReview(original: OrganizationChoice[], draft: ProfileFields, orgs: ProfileSummary[]) {
  const emailHosts = (values: string[]) =>
    values.map((address) => address.slice(address.lastIndexOf('@') + 1).toLowerCase())
  const work = emailHosts(draft.emailBusiness)
  const personal = emailHosts(draft.emailPersonal)
  const sites = draft.sites.map(hostname)
  const names: string[] = []
  let business = false
  let personalEmail = false
  let website = false
  for (const previous of original) {
    if (
      !draft.past.some((org) => sameOrganization(org, previous)) ||
      draft.current.some((org) => sameOrganization(org, previous))
    )
      continue
    const known = organizationMatches(previous, orgs).flatMap(domains)
    const name = fold(previous.name)
    const matches = (host: string) => {
      if (known.length) return known.some((domain) => host === domain || host.endsWith('.' + domain))
      // A name-only affiliation has no verified domain. Look for a matching name on a shared contact domain.
      return (
        name.length >= 4 &&
        !sharedHost.test(host) &&
        fold(host.split('.')[0]).startsWith(name) &&
        sites.includes(host) &&
        (work.includes(host) || personal.includes(host))
      )
    }
    const workMatch = work.some(matches)
    const personalMatch = personal.some(matches)
    const siteMatch = sites.some(matches)
    if (workMatch || personalMatch || siteMatch) names.push(previous.name)
    business ||= workMatch
    personalEmail ||= personalMatch
    website ||= siteMatch
  }
  if (!names.length) return null
  const email = business ? 'email' : personalEmail ? 'personal email' : ''
  const subject =
    email && website ? `The ${email} and website still reference` : `The ${email || 'website'} still references`
  return { message: subject + ' ' + names.join(', ') + '.', business, personalEmail, website }
}
