import { existsSync } from 'node:fs'
import { link, lstat, mkdir, readFile, rename, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { isMap, isScalar, parseDocument, type Document as YamlDocument } from 'yaml'
import {
  nameToFileStem,
  organizationDir,
  organizationDocument,
  pathHostileCategory,
  type OrganizationDraft,
  type OrganizationRequest,
} from '#commands/all/org/lib/document.ts'
import { orgNameKey } from '#commands/all/org/lib/name.ts'
import {
  generatePersonHierarchyPath,
  metValue,
  newPersonMarkdown,
  personFileStem,
} from '#commands/all/person/lib/create.ts'
import { withProcessLock } from '#lib/jobs/files.ts'
import { linkedInUrl } from '#lib/linkedin/types.ts'
import { createNumberedFile } from '#lib/nbfs/createNumberedFile.ts'
import { copyFileDedup, safeAttachmentName } from '#lib/notebook/attachments.ts'
import { atomicWrite, hash } from '#lib/outbox/files.ts'
import { createCardStaging } from '#lib/people/businessCard.ts'
import { describePlace } from '#lib/places/describe.ts'
import { countryPlace, ensurePlaceRef } from '#lib/places/geography.ts'
import { matchLocation } from '#lib/places/locations.ts'
import { detectSocialNetwork, SOCIAL_NETWORK_LABEL, socialProfileUrl, type SocialNetwork } from '#lib/social/types.ts'
import { parseAttachments, type Attachment } from '#shared/models/Markdown/Document/attachment.ts'
import type Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import addDatedNote from '#shared/models/Markdown/util/addDatedNote.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import OrganizationDocument from '#shared/models/Organization/mod.ts'
import PersonDocument from '#shared/models/Person/mod.ts'
import { normalizePlaceRef } from '#shared/models/Place/mod.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import { fetchNowSync } from '#shared/nbfs/mod.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { changeLinks } from '../links/content.ts'
import { MarkdownSaveConflictError, readMarkdownContent, saveMarkdownContent } from '../markdown-preview/content.ts'
import { isPathWithinRoot, isPathWithinRoots } from '../markdown-preview/request.ts'
import { backlinksOf } from '../vocabulary/mod.ts'
import { renderProfileNotes } from './notes.ts'
import { createOrganizationLookups } from './organizationLookups.ts'
import { applyRename, plannedFile, previewRename, spellingUses, type RenameProfile } from './references.ts'
import { moveProfileRoute, profileRoutes } from './routes.ts'
import {
  blankProfile,
  companyLink,
  organizationMatches,
  ProfileError,
  type OrganizationChoice,
  type PeopleIndex,
  type PeopleOptions,
  type ProfileCardAttachment,
  type ProfileDetail,
  type ProfileFields,
  type ProfileSummary,
  type ProfileType,
  type ReferencePreview,
  type ReferenceResult,
  type SaveProfile,
} from './types.ts'

const plain = (value: string) => value.trim().toLocaleLowerCase()
const string = (value: unknown): string => (typeof value === 'string' ? value : '')
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : typeof value === 'number' ? [String(value)] : string(value).split(';'))
    .map((item) => (typeof item === 'number' ? String(item) : typeof item === 'string' ? item : ''))
    .map((item) => item.trim())
    .filter(Boolean)
const unique = (values: string[]) => [...new Map(values.map((value) => [plain(value), value])).values()]
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const CARD_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

function safeAttachmentRelPath(value: string): string[] | null {
  const parts = value.replaceAll('\\', '/').split('/')
  if (
    !parts.length ||
    parts.some((part) => !part || part === '.' || part === '..' || safeAttachmentName(part) !== part)
  )
    return null
  return parts
}

function socialProfileKey(site: string, type: ProfileType): { network: SocialNetwork; key: string } | null {
  if (type === 'org') {
    try {
      return { network: 'linkedin', key: plain(linkedInUrl(site, 'org')) }
    } catch {
      return null
    }
  }
  const network = detectSocialNetwork(site)
  if (!network) return null
  try {
    return { network, key: plain(socialProfileUrl(network, site)) }
  } catch {
    return null
  }
}

function cardLabel(file: string): string {
  if (/-card-front\./i.test(file)) return 'Business card (front)'
  if (/-card-back\./i.test(file)) return 'Business card (back)'
  return 'Business card'
}

/** An organization's About text goes under the name heading; a person's notes are dated notes instead. */
const withNotes = (body: string, notes?: string) =>
  notes?.trim() ? body.replace(/^(# .*)$/m, `$1\n\n${notes.trim()}`) : body

/** A field emptied by an edit is left out; a map with nothing left in it goes too, never `{}`. */
function dropEmpty(yaml: YamlDocument, key: string): void {
  const node = yaml.get(key, true)
  if (isMap(node) && node.items.length === 0) yaml.delete(key)
}

function fields(type: ProfileType, doc: Document): ProfileFields {
  const yaml = doc.yaml
  const person = type === 'person' ? (doc as PersonDocument) : null
  const org = type === 'org' ? (doc as OrganizationDocument) : null
  const names = strings(yaml.name ?? yaml.who)
  const email =
    yaml.email && typeof yaml.email === 'object' && !Array.isArray(yaml.email)
      ? (yaml.email as Record<string, unknown>)
      : { personal: yaml.email }
  const phone =
    yaml.phone && typeof yaml.phone === 'object' && !Array.isArray(yaml.phone)
      ? (yaml.phone as Record<string, unknown>)
      : { personal: yaml.phone }
  const current = unique([...(person?.orgs.current ?? []), ...(person?.org ? [person.org] : [])])
  // Organizations are linked by name, as every notebook reference is
  const choices = (values: string[]) => values.map((name) => ({ name }))
  return {
    ...blankProfile(type),
    name: names[0] ?? '',
    aliases: unique([...names.slice(1), ...strings(yaml.alt), ...strings(yaml.names)]),
    title: string(yaml.title),
    location: string(yaml.location),
    emailPersonal: strings(email.personal),
    emailBusiness: strings(email.business),
    phonePersonal: strings(phone.personal),
    phoneBusiness: strings(phone.business),
    sites: unique([...strings(yaml.sites), ...strings(yaml.site), ...strings(yaml.linkedin)]),
    met: typeof yaml.met === 'number' ? String(yaml.met) : string(yaml.met),
    current: choices(current),
    past: choices(person?.orgs.past ?? []),
    kind: org?.kind ?? 'unknown',
    sector: string(yaml.sector),
  }
}

export function createPeopleStore(store: MarkdownStore, baseDir: string, dirs: string[], options: PeopleOptions) {
  const base = path.resolve(baseDir)
  const stateDir = path.join(options.stateDir, 'people', hash(base).slice(0, 16))
  const lock = path.join(stateDir, 'write.lock')
  const cardStaging = createCardStaging(options.stateDir)
  const relative = (file: string) => path.relative(base, file).split(path.sep).join('/')
  const entries = (type: ProfileType) =>
    type === 'person' ? store.people.getAll().toArray() : store.orgs.getAll().toArray()
  const allowed = (file: string) => isPathWithinRoot(file, base) && isPathWithinRoots(file, dirs)
  // org:new's lookup reads the website and Wikipedia and asks a model; load it only when used.
  const draftOrganization =
    options.draftOrganization ??
    (async (request: OrganizationRequest) =>
      (await import('#commands/all/org/lib/draft.ts')).draftOrganization(options.orgsDir, request))
  let cached: { version: number; value: Promise<PeopleIndex> } | undefined

  async function safeFile(file: string): Promise<void> {
    if (!allowed(file)) throw new ProfileError('This record is outside your notebook folders.', 403)
    let at = base
    for (const part of path.relative(base, file).split(path.sep)) {
      at = path.join(at, part)
      try {
        if ((await lstat(at)).isSymbolicLink()) throw new ProfileError('Profiles must be regular notebook files.', 403)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }

  const find = (type: ProfileType, id: string) => {
    const entry = entries(type).find((entry) => relative(entry.path) === id && allowed(entry.path))
    if (!entry) throw new ProfileError('This profile could not be found.', 404)
    return entry
  }

  function summaries(type: ProfileType): Omit<ProfileSummary, 'slug' | 'score'>[] {
    return entries(type)
      .filter((entry) => allowed(entry.path))
      .map(({ doc, path: file }) => {
        const id = relative(file)
        const activity = backlinksOf(store, base, id).filter((item) => item.type === 'day' || item.type === 'library')
        const lastInteraction = activity
          .map((item) => item.date)
          .filter((date): date is string => Boolean(date))
          .sort()
          .at(-1)
        const profile = fields(type, doc)
        return { ...profile, ...place(profile.location), id, ...(lastInteraction ? { lastInteraction } : {}) }
      })
  }

  /** How a location reads, `Burlington, VT, USA`, and the saved place it links to; text from before places reads as written. */
  function place(location: string): Pick<ProfileSummary, 'locationLabel' | 'locationRef'> {
    const saved = normalizePlaceRef(location) ? store.places.findByPlacePath(location) : undefined
    return { locationLabel: location ? describePlace(store.places, location) : '', locationRef: saved?.placePath ?? '' }
  }

  /**
   * A location as it is saved: a saved place's reference, a recognized country (created the first
   * time someone is located there), or nothing. Text becomes the one saved place it names; text
   * that names none is found on Google Maps and saved as a new place, as choosing it in the
   * Location list would. Without Google Maps that text is refused, so the person can choose or
   * add the place, and so is a link to a place with no record. A location the edit leaves
   * unchanged is kept as it is.
   */
  async function savedLocation(value: string, previous: string): Promise<string> {
    const text = value.trim()
    if (!text || text === previous.trim()) return text
    const link = normalizePlaceRef(text)
    const ref = link ?? matchLocation(store.places, text)?.ref
    const saved = ref ? store.places.findByPlacePath(ref) : undefined
    if (saved) return saved.placePath
    if (ref && countryPlace(ref)) {
      const country = await ensurePlaceRef(store.places, ref)
      store.set(country.filePath, await readFile(country.filePath, 'utf8'))
      return country.ref
    }
    if (!link && options.addPlace) {
      let added: string | null
      try {
        added = await options.addPlace(text)
      } catch (error) {
        throw new ProfileError(`“${text}” could not be added as a place. ${(error as Error).message}`, 409)
      }
      if (added) return added
    }
    throw new ProfileError(
      `“${text}” is not a saved place. Choose it from the Location list, or add it there as a new place.`,
    )
  }

  const resolveChoices = (choices: OrganizationChoice[], orgs: ProfileSummary[]) =>
    choices.map((choice) => {
      const matches = organizationMatches(choice, orgs)
      return matches.length === 1
        ? { name: matches[0].name, id: matches[0].id, slug: matches[0].slug, linkedin: choice.linkedin }
        : { ...choice }
    })

  async function buildIndex(): Promise<PeopleIndex> {
    const orgRecords = summaries('org')
    const personRecords = summaries('person')
    const identities = (['person', 'org'] as const).flatMap((type) =>
      entries(type)
        .filter((entry) => allowed(entry.path))
        .map(({ doc, path: file }) => ({
          type,
          id: relative(file),
          name: fields(type, doc).name,
          fingerprint: hash(doc.toMarkdown()),
        })),
    )
    const routes = await profileRoutes(stateDir, identities)
    const routed = (record: Omit<ProfileSummary, 'slug' | 'score'>): ProfileSummary => ({
      ...record,
      slug: routes.get(`${record.type}:${record.id}`)!,
      score: 0,
    })
    const orgs = orgRecords.map(routed)
    const people = personRecords.map((person) => ({
      ...routed(person),
      current: resolveChoices(person.current, orgs),
      past: resolveChoices(person.past, orgs),
    }))
    const linkedInAvailable = Boolean(options.linkedIn || options.social?.networks?.linkedin)
    const socialNetworks: Record<SocialNetwork, boolean> = {
      linkedin: linkedInAvailable,
      x: Boolean(options.social?.networks?.x),
      instagram: Boolean(options.social?.networks?.instagram),
    }
    return {
      people,
      orgs,
      linkedInAvailable,
      socialNetworks,
      cardScanAvailable: true,
    }
  }

  async function index(): Promise<PeopleIndex> {
    if (cached?.version !== store.version) {
      const value = buildIndex()
      cached = { version: store.version, value }
      void value.catch(() => {
        if (cached?.value === value) cached = undefined
      })
    }
    const value = await cached!.value
    // Scoring updates independently of MarkdownStore; never cache a score with profile metadata.
    const scores = options.scores?.()
    const scored = (profile: ProfileSummary): ProfileSummary => {
      const byName = profile.type === 'person' ? scores?.people : scores?.orgs
      const score = Math.max(
        0,
        ...[profile.name, ...profile.aliases].map((name) => byName?.get(plain(name))?.score ?? 0),
      )
      return { ...profile, score }
    }
    return { ...value, people: value.people.map(scored), orgs: value.orgs.map(scored) }
  }

  async function resolveRoute(type: ProfileType, route: string): Promise<ProfileSummary | undefined> {
    const all = await index()
    const rows = type === 'person' ? all.people : all.orgs
    return (
      rows.find((item) => item.slug === route) ?? rows.find((item) => item.id === route || item.id === `${route}.md`)
    )
  }

  async function snapshot(type: ProfileType, id: string) {
    const { path: file } = find(type, id)
    await safeFile(file)
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new ProfileError('This profile was moved or removed. Reload the list.', 404)
      throw error
    }
    const split = splitYamlMarkdown(raw)
    const yaml = parseDocument(split.yaml)
    if (yaml.errors.length || (yaml.contents && !isMap(yaml.contents)))
      throw new ProfileError('This file has invalid frontmatter. Fix it in the notebook before editing here.', 409)
    const doc = type === 'person' ? PersonDocument.fromMarkdown(raw) : OrganizationDocument.fromMarkdown(raw)
    if (doc.yamlError)
      throw new ProfileError('This file has invalid frontmatter. Fix it in the notebook before editing here.', 409)
    // A file watcher can lag a read; publish the exact version the editor is reviewing.
    if (find(type, id).doc.toMarkdown() !== doc.toMarkdown()) store.set(file, raw)
    // The line breaks between the closing `---` and the body, kept as the file has them
    const gap = raw.slice(0, raw.length - split.markdown.length).match(/\n*$/)?.[0] || '\n'
    return { file, raw, yaml, gap, body: split.markdown, doc, revision: hash(raw) }
  }

  function cardAttachments(doc: Document): ProfileCardAttachment[] {
    if (!options.filesRoot) return []
    const results: ProfileCardAttachment[] = []
    for (const attachment of parseAttachments(doc.yaml.attachments)) {
      const ext = path.extname(attachment.file).toLowerCase()
      if (!CARD_IMAGE_EXT.has(ext)) continue
      const parts = safeAttachmentRelPath(attachment.file)
      if (!parts) continue
      const candidate = path.join(options.filesRoot, ...parts)
      if (existsSync(candidate)) {
        results.push({
          file: attachment.file,
          label: cardLabel(parts.at(-1)!),
          url: `/people/_api/card-file/${parts.map(encodeURIComponent).join('/')}`,
        })
      }
    }
    return results
  }

  async function detail(type: ProfileType, id: string): Promise<ProfileDetail> {
    const current = await snapshot(type, id)
    const all = await index()
    const summary = (type === 'person' ? all.people : all.orgs).find((item) => item.id === id)!
    const activity = backlinksOf(store, base, id)
      .filter((item) => allowed(path.resolve(base, item.path)))
      .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
    const renameFile = await plannedFile(base, { type, id, name: summary.name })
    const organizationLookups = await lookups.status([...summary.current, ...summary.past])
    return {
      ...summary,
      ...(organizationLookups.length ? { organizationLookups } : {}),
      revision: current.revision,
      html: renderProfileNotes(current.body),
      tags: [...current.doc.tags],
      activity,
      people: type === 'org' ? all.people.filter((person) => person.current.some((org) => org.id === id)) : [],
      cards: type === 'person' ? cardAttachments(current.doc) : [],
      spellings: spellingUses(store, base, { type, id, name: summary.name, aliases: summary.aliases }),
      ...(renameFile ? { renameFile } : {}),
    }
  }

  async function unlinkActivity(type: ProfileType, id: string, activityPath: string): Promise<ProfileDetail> {
    return withProcessLock(lock, async () => {
      const target = find(type, id).path
      await safeFile(target)
      const file = path.resolve(base, activityPath)
      await safeFile(file)
      if (!backlinksOf(store, base, id).some((item) => item.path === activityPath && item.via === 'rel'))
        throw new ProfileError('This activity is no longer linked through rel. Reload the profile.', 409)
      const current = await readMarkdownContent(file)
      const identity = (value: string) => {
        const ref = store.resolve(value, { sourceFilePath: file })
        return 'path' in ref ? ref.path : value
      }
      const content = changeLinks(current.content, [], [target], identity)
      try {
        if (content !== current.content) await saveMarkdownContent(file, content, current.version)
      } catch (error) {
        if (error instanceof MarkdownSaveConflictError)
          throw new ProfileError('This activity file changed while saving. Try unlinking it again.', 409)
        throw error
      }
      store.set(file, content)
      return detail(type, id)
    })
  }

  /** A profile's current name and the other spellings it lists, for updating references. */
  function renameProfile(type: ProfileType, id: string, spellings: string[]): RenameProfile {
    const { name, aliases } = fields(type, find(type, id).doc)
    const listed = new Set(aliases.map(plain))
    if (spellings.some((spelling) => !listed.has(plain(spelling))))
      throw new ProfileError('Choose among the other spellings this profile lists.')
    return { type, id, name, aliases }
  }

  /** What updating references to `spellings` would change, file by file. */
  async function previewReferences(type: ProfileType, id: string, spellings: string[]): Promise<ReferencePreview> {
    return previewRename(store, base, renameProfile(type, id, spellings), spellings)
  }

  /** Write the previewed changes to the files still exactly as previewed, then rename the profile's file. */
  async function updateReferences(
    type: ProfileType,
    id: string,
    spellings: string[],
    files: Array<{ id: string; revision: string }>,
    file?: string,
  ): Promise<ReferenceResult> {
    return withProcessLock(lock, async () =>
      applyRename(
        store,
        base,
        renameProfile(type, id, spellings),
        spellings,
        { files, file },
        {
          write: async (target, contents) => {
            await safeFile(target)
            await atomicWrite(target, contents)
            store.set(target, contents)
          },
          move: async (from, to) => {
            const source = path.join(base, from)
            const target = path.join(base, to)
            await safeFile(source)
            await safeFile(target)
            const contents = await readFile(source, 'utf8')
            // A new name is linked first, so an existing file is never replaced; a change of case renames in place
            if (from.toLowerCase() === to.toLowerCase()) await rename(source, target)
            else {
              await mkdir(path.dirname(target), { recursive: true })
              await link(source, target)
              await unlink(source)
            }
            store.delete(source)
            store.set(target, contents)
            await moveProfileRoute(stateDir, type, from, to)
          },
        },
      ),
    )
  }

  /** Current moment in the notebook's timezone, or local time before any day is started. */
  const nowMoment = (): ZonedDateTime => {
    if (options.now) return options.now()
    try {
      return fetchNowSync({ timeDir: path.join(base, 'time') })
    } catch {
      return new ZonedDateTime()
    }
  }
  /** Today in the notebook's timezone, YYYY-MM-DD. */
  const today = () => nowMoment().plainDateTime.toString().slice(0, 10)

  /** Write a new profile as `<stem>.md` in `dir`, numbering namesakes; never overwrites. */
  async function createFile(dir: string, stem: string, contents: string): Promise<string> {
    await safeFile(dir)
    const file = await createNumberedFile(dir, stem, contents)
    store.set(file, contents)
    return relative(file)
  }

  /** A new person, made as person:new makes one, holding what the form holds. */
  async function createPerson(
    input: SaveProfile,
    orgs: { current: OrganizationChoice[]; past: OrganizationChoice[] },
    aliases: string[],
    date: string,
  ): Promise<string> {
    const names = (choices: OrganizationChoice[]) => choices.map((org) => org.name)
    const met = input.met || date
    const personRecord = {
      name: aliases.length ? [input.name, ...aliases] : input.name,
      met,
      created: date,
      location: input.location,
      title: input.title,
      orgs: { current: names(orgs.current), past: names(orgs.past) },
      email: { personal: input.emailPersonal, business: input.emailBusiness },
      phone: { personal: input.phonePersonal, business: input.phoneBusiness },
      sites: input.sites,
      tags: input.tags,
      notes: input.notes,
    }
    // Filed under the year they met; `Never` files under the year they were added
    const year = /^\d{4}/.test(met) ? met : date
    const dir = path.join(options.peopleDir, generatePersonHierarchyPath(input.name, Number(year.slice(0, 4))))
    const createdId = await createFile(dir, personFileStem(input.name), newPersonMarkdown(personRecord))

    if (input.cardPhotos?.length && options.filesRoot) {
      const moment = nowMoment().plainDateTime.toString()
      const stamp = `${moment.slice(0, 10)}_${moment.slice(11, 19).replaceAll(':', '').padEnd(6, '0')}`
      const stem = personFileStem(input.name) || 'Person'
      // Mirror the person's exact notebook path (`people/<year>/<xx>/<Person-Stem>`) under DIR_FILES
      const personFilesRel = createdId.replace(/\.md$/i, '')
      const cardDir = path.join(options.filesRoot, personFilesRel)
      await mkdir(cardDir, { recursive: true })
      const attachments: Attachment[] = []
      const stagedToDiscard: string[] = []
      for (const photo of input.cardPhotos) {
        const record = await cardStaging.read(photo.id)
        if (!record) continue
        const sideLabel = photo.side === 'front' ? 'Front' : 'Back'
        const savedName = await copyFileDedup(
          record.filePath,
          cardDir,
          `${stamp}_${stem}-Card-${sideLabel}${record.ext}`,
        )
        if (savedName) {
          attachments.push({ file: path.posix.join(personFilesRel, savedName) })
          stagedToDiscard.push(photo.id)
        }
      }
      if (attachments.length) {
        const updated = newPersonMarkdown({ ...personRecord, attachments })
        const fullPath = path.join(base, createdId)
        await atomicWrite(fullPath, updated)
        store.set(fullPath, updated)
        for (const id of stagedToDiscard) await cardStaging.discard(id).catch(() => {})
      }
    }
    return createdId
  }

  /** Adding an organization directly needs the research result to open its new profile. */
  async function createOrganization(org: SaveProfile, date: string): Promise<string> {
    const website = org.sites.find((site) => companyLink(site) === null)
    let draft: OrganizationDraft
    try {
      draft = await draftOrganization({ name: org.name, site: website, sector: org.sector || undefined })
    } catch (error) {
      throw new ProfileError(`${org.name} could not be looked up: ${(error as Error).message}`, 503)
    }
    return publishOrganization(draft, date, { ...org, sites: org.sites.filter((site) => site !== website) })
  }

  async function publishOrganization(
    draft: OrganizationDraft,
    date: string,
    org: Pick<SaveProfile, 'sites'> & Partial<Pick<SaveProfile, 'kind' | 'aliases' | 'location' | 'notes'>>,
  ): Promise<string> {
    const hostile = pathHostileCategory(draft)
    if (hostile) throw new ProfileError(`Use letters, digits, and hyphens for the ${hostile.label}: ${hostile.value}.`)
    let doc = organizationDocument(draft, { sites: org.sites, created: date })
    // A kind chosen in the form wins over the lookup's
    if (org.kind && org.kind !== 'unknown') doc = doc.setKind(org.kind)
    const split = splitYamlMarkdown(doc.toMarkdown())
    let frontmatter = `${split.yaml}\n`
    if (org.aliases?.length || org.location) {
      const yaml = parseDocument(split.yaml)
      if (org.aliases?.length) yaml.set('alt', org.aliases.join('; '))
      if (org.location) yaml.set('location', org.location)
      frontmatter = yaml.toString()
    }
    const contents = `---\n${frontmatter}---\n\n${withNotes(split.markdown, org.notes)}`
    return createFile(organizationDir(options.orgsDir, draft), nameToFileStem(draft.name), contents)
  }

  const lookups = createOrganizationLookups({
    stateDir,
    lock,
    draft: draftOrganization,
    needed(choice) {
      const orgs = entries('org')
        .filter((entry) => allowed(entry.path))
        .map(({ doc, path: file }) => ({ ...fields('org', doc), id: relative(file) }))
      if (organizationMatches(choice, orgs).length) return false
      const key = orgNameKey(choice.name)
      return store.people
        .getAll()
        .toArray()
        .some(
          ({ doc, path: file }) =>
            allowed(file) &&
            [doc.org, ...doc.orgs.current, ...doc.orgs.past].some((name) => name && orgNameKey(name) === key),
        )
    },
    async publish({ linkedin, created }, draft) {
      await publishOrganization(draft, created, { sites: linkedin ? [linkedin] : [] })
    },
  })
  lookups.start()

  async function save(input: SaveProfile): Promise<ProfileDetail> {
    const saved = await withProcessLock(lock, async () => {
      const current = input.id ? await snapshot(input.type, input.id) : null
      if (current && input.revision !== current.revision)
        throw new ProfileError(
          'This profile changed since you opened it. Your draft is still here; reload the profile before saving.',
          409,
        )
      const all = await index()
      const candidates = input.type === 'person' ? all.people : all.orgs
      const sameName = candidates.filter(
        (item) =>
          item.id !== input.id && [item.name, ...item.aliases].some((name) => plain(name) === plain(input.name)),
      )
      const incomingSocial = input.sites
        .map((site) => socialProfileKey(site, input.type))
        .filter((entry): entry is { network: SocialNetwork; key: string } => Boolean(entry))
      let matchedNetwork: SocialNetwork | undefined
      const sameSource = candidates.find(
        (item) =>
          item.id !== input.id &&
          item.sites.some((site) => {
            const existing = socialProfileKey(site, input.type)
            const hit = existing && incomingSocial.find((entry) => entry.key === existing.key)
            if (hit) matchedNetwork = hit.network
            return Boolean(hit)
          }),
      )
      if (sameSource && matchedNetwork)
        throw new ProfileError(
          `This ${SOCIAL_NETWORK_LABEL[matchedNetwork]} profile is already saved as ${sameSource.name}. Open that record to edit it.`,
          409,
        )
      // People may share a name. Two organizations never do: an organization is linked by its
      // name, so each of its names, alternate ones included, is its own.
      const orgNamed = (name: string) =>
        all.orgs.find(
          (org) =>
            org.id !== input.id && [org.name, ...org.aliases].some((other) => orgNameKey(other) === orgNameKey(name)),
        )
      if (input.type === 'org') {
        const clash = orgNamed(input.name)
        if (clash)
          throw new ProfileError(
            orgNameKey(clash.name) === orgNameKey(input.name)
              ? `An organization named ${input.name} already exists. Open it, or give this one a name of its own.`
              : `${input.name} is already a name of ${clash.name}. Open it, or give this one a name of its own.`,
            409,
          )
        for (const alias of input.aliases) {
          const other = orgNamed(alias)
          if (other)
            throw new ProfileError(`${alias} is already a name of ${other.name}. Choose another alternate name.`, 409)
        }
      } else if (sameName.length && !input.allowNamesake)
        throw new ProfileError(
          'A profile with this name already exists. Open it, or confirm this is a different person.',
          409,
        )

      // Validate every match before creating any files. An ambiguous organization never wins by index order.
      const resolve = (choice: OrganizationChoice): OrganizationChoice => {
        let linkedin: string | undefined
        if (choice.linkedin) {
          try {
            linkedin = linkedInUrl(choice.linkedin, 'org')
          } catch (error) {
            throw new ProfileError((error as Error).message)
          }
        }
        const matches = organizationMatches(choice, all.orgs)
        if (choice.id && !matches.length)
          throw new ProfileError(`The organization ${choice.name} no longer exists. Choose it again.`, 409)
        // A person's organizations are written by name, which must say which organization it is
        const name = orgNameKey(matches.length === 1 ? matches[0]!.name : choice.name)
        const named = all.orgs.filter((org) => [org.name, ...org.aliases].some((alias) => orgNameKey(alias) === name))
        if (named.length > 1)
          throw new ProfileError(
            `More than one organization is named ${choice.name}. Give one of them a name of its own first.`,
            409,
          )
        if (choice.create && named.length)
          throw new ProfileError(
            `An organization named ${choice.name} already exists. Choose it, or add the new one under a name of its own.`,
            409,
          )
        if (matches.length > 1)
          throw new ProfileError(
            `More than one organization matches ${choice.name}. Remove it to save, or add the intended organization by its unique name.`,
            409,
          )
        const [match] = matches
        return match ? { name: match.name, id: match.id } : { name: choice.name, linkedin }
      }
      const organizations = { current: input.current.map(resolve), past: input.past.map(resolve) }
      const previous = current ? fields(input.type, current.doc) : blankProfile(input.type)
      const location = await savedLocation(input.location, previous.location)
      const date = today()
      const plan = input.type === 'person' ? await lookups.plan(organizations, date) : undefined
      const next = { ...input, location, ...plan?.organizations }
      const finish = async (id: string) => {
        await plan?.commit?.()
        return detail(input.type, id)
      }
      const aliases = unique([
        ...input.aliases,
        ...(current && previous.name !== input.name ? [previous.name] : []),
      ]).filter((name) => plain(name) !== plain(input.name))

      if (!current) {
        const id =
          input.type === 'person'
            ? await createPerson(next, next, aliases, date)
            : await createOrganization({ ...next, aliases }, date)
        return finish(id)
      }

      const yaml = current.yaml
      const set = (key: string, value: unknown) =>
        value === '' || value === undefined ? yaml.delete(key) : yaml.set(key, value)
      // A blank or scalar field becomes a map before anything is set inside it.
      const mapAt = (key: string) => {
        if (yaml.has(key) && !isMap(yaml.get(key, true))) yaml.delete(key)
      }
      if (previous.name !== input.name || !same(previous.aliases, aliases)) {
        set('name', input.type === 'person' && aliases.length ? [input.name, ...aliases] : input.name)
        if (input.type === 'org') set('alt', aliases.join('; '))
        else {
          yaml.delete('alt')
          yaml.delete('names')
          yaml.delete('who')
        }
      }
      for (const key of ['title', 'location', 'sector'] as const) if (next[key] !== previous[key]) set(key, next[key])
      if (input.met !== previous.met) set('met', input.met ? metValue(input.met) : undefined)
      if (input.type === 'person' && input.tags !== undefined) {
        const tags = TagSet.fromArray(input.tags)
        if (!same([...tags], [...current.doc.tags])) set('tags', tags.toString())
      }
      for (const [field, personal, business, oldPersonal, oldBusiness] of [
        ['email', input.emailPersonal, input.emailBusiness, previous.emailPersonal, previous.emailBusiness],
        ['phone', input.phonePersonal, input.phoneBusiness, previous.phonePersonal, previous.phoneBusiness],
      ] as const) {
        if (same(personal, oldPersonal) && same(business, oldBusiness)) continue
        // A legacy scalar or list holds personal contacts. Carry them into the new map even
        // when only the business field changed. Existing maps keep comments and other keys.
        const mapped = isMap(yaml.get(field, true))
        if (!mapped) yaml.delete(field)
        for (const [key, values, old] of [
          ['personal', personal, oldPersonal],
          ['business', business, oldBusiness],
        ] as const) {
          if (mapped && same(values, old)) continue
          if (values.length) yaml.setIn([field, key], values)
          else if (yaml.hasIn([field, key])) yaml.deleteIn([field, key])
        }
        dropEmpty(yaml, field)
      }
      /** Set `key` where `other` stood when only that one exists; `other` goes either way. */
      const setInPlaceOf = (key: string, other: string, value: unknown) => {
        const map = yaml.contents
        const at =
          !yaml.has(key) && isMap(map)
            ? map.items.findIndex((item) => (isScalar(item.key) ? item.key.value : item.key) === other)
            : -1
        if (at >= 0 && isMap(map)) {
          // A parsed map types its pairs as parsed nodes; at run time it holds any pair.
          map.items.splice(at, 1, yaml.createPair(key, value) as (typeof map.items)[number])
        } else {
          yaml.set(key, value)
          yaml.delete(other)
        }
      }
      if (!same(input.sites, previous.sites)) {
        yaml.delete('linkedin')
        // An organization keeps one website in `site`, several in `sites`, never both.
        if (!input.sites.length) {
          yaml.delete('site')
          yaml.delete('sites')
        } else if (input.type === 'org' && input.sites.length === 1) setInPlaceOf('site', 'sites', input.sites[0])
        else setInPlaceOf('sites', 'site', input.sites)
      }
      const orgNames = (choices: OrganizationChoice[]) => choices.map((org) => org.name)
      if (
        input.type === 'person' &&
        (!same(orgNames(next.current), orgNames(previous.current)) ||
          !same(orgNames(next.past), orgNames(previous.past)))
      ) {
        yaml.delete('org')
        for (const status of ['current', 'past'] as const) {
          const names = orgNames(next[status])
          if (names.length) {
            mapAt('orgs')
            yaml.setIn(['orgs', status], names)
          } else if (yaml.hasIn(['orgs', status])) yaml.deleteIn(['orgs', status])
        }
        dropEmpty(yaml, 'orgs')
      }
      if (input.type === 'org' && input.kind !== previous.kind) {
        const org = new OrganizationDocument(current.doc.yaml).setKind(input.kind)
        set('tags', org.yaml.tags)
      }
      set('updated', date)
      const contents = `---\n${yaml.toString()}---${current.gap}${current.body}`
      // Recheck the file in case it changed during the save.
      if (hash(await readFile(current.file, 'utf8')) !== current.revision)
        throw new ProfileError('This profile changed while saving. Reload it before trying again.', 409)
      await atomicWrite(current.file, contents)
      store.set(current.file, contents)
      return finish(input.id!)
    })
    if (saved.organizationLookups?.some((job) => !job.error)) lookups.start()
    return saved
  }

  async function addNote(type: ProfileType, id: string, revision: string, text: string): Promise<ProfileDetail> {
    return withProcessLock(lock, async () => {
      const current = await snapshot(type, id)
      if (revision !== current.revision)
        throw new ProfileError('This profile changed. Reload it before adding your note.', 409)
      const date = today()
      current.yaml.set('updated', date)
      const contents = `---\n${current.yaml.toString()}---${current.gap}${addDatedNote(current.body, date, text)}`
      await atomicWrite(current.file, contents)
      store.set(current.file, contents)
      return detail(type, id)
    })
  }
  return {
    index,
    detail,
    resolveRoute,
    save,
    pendingOrganizations: lookups.pending,
    retryOrganization: lookups.retry,
    addNote,
    unlinkActivity,
    previewReferences,
    updateReferences,
  }
}
