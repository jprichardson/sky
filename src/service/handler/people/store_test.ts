import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { OrganizationRequest } from '#commands/all/org/lib/document.ts'
import { writeJson } from '#lib/jobs/files.ts'
import { hash } from '#lib/outbox/files.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import { createPeopleStore } from './store.ts'
import { blankProfile, profileHref, type PeopleOptions, type ProfileDetail } from './types.ts'

async function waitForLookups(profiles: ReturnType<typeof createPeopleStore>) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (!(await profiles.pendingOrganizations()).length) return
    await delay(10)
  }
  throw new Error('Organization lookups did not settle.')
}

async function fixture(beforeDraft?: (request: OrganizationRequest) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-people-test-'))
  const peopleDir = path.join(root, 'people')
  const orgsDir = path.join(root, 'orgs')
  const timeDir = path.join(root, 'time')
  const dirs = [peopleDir, orgsDir, timeDir]
  await Promise.all(dirs.map((dir) => mkdir(dir)))
  const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir], timeDirs: [timeDir] })
  const drafted: OrganizationRequest[] = []
  const options: PeopleOptions = {
    peopleDir,
    orgsDir,
    stateDir: path.join(root, '.state'),
    now: () => new ZonedDateTime('2026-02-12 09:34', 'America/Chicago'),
    // Stands in for org:new's website, Wikipedia and model lookup
    draftOrganization: async (request) => {
      drafted.push(request)
      await beforeDraft?.(request)
      return {
        name: request.name,
        sector: request.sector ?? 'research',
        subcategory: 'labs',
        kind: 'company',
        site: request.site,
        description: `${request.name} is an example organization.`,
      }
    },
  }
  const profiles = createPeopleStore(store, root, dirs, options)
  const seed = async (file: string, raw: string) => {
    const target = path.join(root, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, raw)
    store.set(target, raw)
  }
  return {
    root,
    store,
    options,
    profiles,
    seed,
    drafted,
    app: createTestHttpApp(dirs, { markdownStore: store, people: options }),
    close: () => rm(root, { recursive: true, force: true }),
  }
}

test('People save into notebook stores, link current and past organizations, and retain comments and unknown metadata', async () => {
  const f = await fixture()
  try {
    await f.seed(
      'orgs/Atlas.md',
      '---\nname: Atlas\nsites: [https://www.linkedin.com/company/atlas-example/]\ntags: Organization/Company/Research\n---\n# Atlas\n',
    )
    const saved = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      title: 'Designer',
      current: [{ name: 'Atlas Studio', linkedin: 'https://www.linkedin.com/company/atlas-example/' }],
      past: [{ name: 'Cedar Foundation' }],
      notes: 'Met at the design workshop.',
    })
    await waitForLookups(f.profiles)
    const raw = await readFile(path.join(f.root, saved.id), 'utf8')
    const org = await f.profiles.detail('org', 'orgs/Atlas.md')
    assert({
      given: 'a reviewed draft with one known and one new organization',
      should: 'publish readable files and relationships that both pages resolve',
      actual: {
        id: saved.id,
        orgs: (await f.profiles.index()).orgs.length,
        current: saved.current,
        past: saved.past.map((item) => item.name),
        people: org.people.map((item) => item.name),
        indexed: f.store.people.size,
        notes: raw.includes('Met at the design workshop.'),
      },
      expected: {
        id: 'people/2026/ja/Jane-Doe.md',
        orgs: 2,
        current: [{ name: 'Atlas', id: 'orgs/Atlas.md', slug: 'atlas', linkedin: undefined }],
        past: ['Cedar Foundation'],
        people: ['Jane Doe'],
        indexed: 1,
        notes: true,
      },
    })

    const original =
      '---\n# Keep this comment\nname: [Sam Rivera, Sam]\nemail:\n  business: [sam@example.com, rivera@example.com]\n  assistant: assistant@example.com\norg: Atlas\ncustom:\n  nested: preserve this\ncreated: 2024-01-01\n---\n\n# Sam Rivera\n\nA hand-written paragraph.\n\n## History\n\nKeep every line.\n'
    await f.seed('people/Sam.md', original)
    const before = await f.profiles.detail('person', 'people/Sam.md')
    const after = await f.profiles.save({ ...before, title: 'Research lead' })
    const edited = await readFile(path.join(f.root, after.id), 'utf8')
    assert({
      given: 'a metadata edit to an established profile',
      should: 'preserve comments, extra fields, creation date, multiple emails, and the exact body',
      actual: [
        edited.includes('# Keep this comment'),
        edited.includes('assistant: assistant@example.com'),
        edited.includes('nested: preserve this'),
        edited.includes('created: 2024-01-01'),
        edited.endsWith(original.split('---\n').at(-1)!),
        after.emailBusiness,
        after.current[0].name,
      ],
      expected: [true, true, true, true, true, ['sam@example.com', 'rivera@example.com'], 'Atlas'],
    })
    const changed = await f.profiles.save({ ...after, name: 'Samuel Rivera' })
    assert({
      given: 'a renamed person',
      should: 'keep the stable path and former name',
      actual: [changed.id, changed.aliases.includes('Sam Rivera'), profileHref(changed)],
      expected: ['people/Sam.md', true, '/people/sam-rivera'],
    })
  } finally {
    await f.close()
  }
})

test('Saving people and moving an affiliation never wait for organization research or repeat the same lookup', async () => {
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const f = await fixture(async () => {
    started.resolve()
    await finish.promise
  })
  try {
    await f.seed('orgs/Atlas.md', '---\nname: Atlas\nalt: Atlas Labs\n---\n')
    const saved = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      current: [{ name: 'Cedar', linkedin: 'https://www.linkedin.com/company/cedar-example/' }],
    })
    await started.promise
    const edited = await f.profiles.save({
      ...saved,
      current: [{ name: 'Atlas Labs' }],
      past: saved.current,
      emailBusiness: ['jane@atlas.example'],
    })
    const second = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Sam Rivera',
      current: [{ name: 'CEDAR' }],
    })
    const raw = await readFile(path.join(f.root, edited.id), 'utf8')
    assert({
      given: 'a lookup held open while two people save the same organization',
      should: 'immediately write the names, link the existing alias, and share the pending lookup',
      actual: [
        saved.organizationLookups?.map((item) => item.name),
        edited.current[0].id,
        edited.past[0].name,
        second.current[0].name,
        raw.includes('jane@atlas.example'),
        f.store.orgs.size,
      ],
      expected: [['Cedar'], 'orgs/Atlas.md', 'Cedar', 'Cedar', true, 1],
    })
    finish.resolve()
    await waitForLookups(f.profiles)
    const refreshed = await f.profiles.detail('person', edited.id)
    const org = await f.profiles.detail('org', refreshed.past[0].id!)
    assert({
      given: 'the finished lookup',
      should: 'publish one categorized organization with its source, leaving the edited person untouched',
      actual: [
        f.drafted.map((request) => request.name),
        refreshed.organizationLookups,
        refreshed.revision,
        await readFile(path.join(f.root, saved.id), 'utf8'),
        org.id,
        org.sites,
        org.people.map((person) => person.id),
      ],
      expected: [
        ['Cedar'],
        undefined,
        edited.revision,
        raw,
        'orgs/research/labs/Cedar.md',
        ['https://www.linkedin.com/company/cedar-example/'],
        [second.id],
      ],
    })
  } finally {
    finish.resolve()
    await f.close()
  }
})

test('An organization lookup failure leaves the affiliation intact and can be retried independently', async () => {
  let fail = true
  const f = await fixture(async ({ name }) => {
    if (name === 'Cedar' && fail) throw new Error('Lookup unavailable')
  })
  try {
    const saved = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      current: [{ name: 'Cedar' }],
      past: [{ name: 'Atlas' }],
    })
    await waitForLookups(f.profiles)
    const after = await f.profiles.detail('person', saved.id)
    assert({
      given: 'only the current organization lookup failed',
      should: 'keep both affiliations and finish the other organization',
      actual: [
        after.current[0].name,
        after.past[0].slug,
        after.organizationLookups?.map((job) => [job.name, Boolean(job.error)]),
      ],
      expected: ['Cedar', 'atlas', [['Cedar', true]]],
    })
    fail = false
    await f.profiles.retryOrganization('Cedar')
    await waitForLookups(f.profiles)
    const retried = await f.profiles.detail('person', saved.id)
    assert({
      given: 'a retry',
      should: 'link the new organization without resaving the person or repeating successful research',
      actual: [
        retried.current[0].slug,
        retried.revision,
        retried.organizationLookups,
        f.drafted.map((job) => job.name).sort(),
      ],
      expected: ['cedar', saved.revision, undefined, ['Atlas', 'Cedar', 'Cedar']],
    })
  } finally {
    await f.close()
  }
})

test('People resumes only unfinished organization requests after a restart', async () => {
  const f = await fixture()
  try {
    await f.seed(
      'people/Jane.md',
      '---\nname: Jane Doe\norgs:\n  current: [Cedar, Atlas]\n  past: [Example Foundation]\n---\n',
    )
    const stateDir = path.join(f.options.stateDir, 'people', hash(f.root).slice(0, 16))
    await writeJson(path.join(stateDir, 'organization-lookups.json'), [
      { name: 'Cedar', created: '2026-02-11', linkedin: 'https://www.linkedin.com/company/cedar-example/' },
      { name: 'Atlas', created: '2026-02-11', error: 'Lookup unavailable' },
      { name: 'Removed Studio', created: '2026-02-11' },
    ])
    const resumed = createPeopleStore(f.store, f.root, [f.options.peopleDir, f.options.orgsDir], f.options)
    await waitForLookups(resumed)
    const person = await resumed.detail('person', 'people/Jane.md')
    const org = await resumed.detail('org', person.current[0].id!)
    const raw = await readFile(path.join(f.root, org.id), 'utf8')
    assert({
      given: 'one interrupted lookup, a failure, a removed affiliation and a name that was never queued',
      should: 'resume only the interrupted lookup with its original date and source',
      actual: [
        f.drafted.map((request) => request.name),
        org.sites,
        raw.includes('created: 2026-02-11'),
        person.organizationLookups?.map((item) => item.name),
      ],
      expected: [['Cedar'], ['https://www.linkedin.com/company/cedar-example/'], true, ['Atlas']],
    })
  } finally {
    await f.close()
  }
})

test('Organization research rechecks current files before publishing a result', async () => {
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let count = 0
  const f = await fixture(async () => {
    if (++count === 2) started.resolve()
    await finish.promise
  })
  try {
    const saved = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      current: [{ name: 'Cedar' }],
      past: [{ name: 'Atlas Labs' }],
    })
    await started.promise
    await f.profiles.save({ ...saved, current: [] })
    await f.seed('orgs/Atlas.md', '---\nname: Atlas\nalt: Atlas Labs\n---\nKeep this description.\n')
    finish.resolve()
    await waitForLookups(f.profiles)
    const person = await f.profiles.detail('person', saved.id)
    assert({
      given: 'a removed employer and a matching organization created while research was running',
      should: 'discard both drafts and use the existing file',
      actual: [person.current, person.past[0].id, f.store.orgs.size, person.organizationLookups],
      expected: [[], 'orgs/Atlas.md', 1, undefined],
    })
  } finally {
    finish.resolve()
    await f.close()
  }
})

test('New profiles are written as person:new and org:new write them, and edits never leave empty lists', async () => {
  const f = await fixture()
  try {
    const read = async (id: string) => readFile(path.join(f.root, id), 'utf8')
    const person = await f.profiles.save({ ...blankProfile('person'), name: 'Jane Doe' })
    const org = await f.profiles.save({
      ...blankProfile('org'),
      name: 'Cedar Foundation',
      sites: ['https://cedar.example/'],
      notes: 'Funds research.',
    })
    assert({
      given: 'a new person with only a name, and a new organization with a website and a note',
      should:
        "file the person by year and first letters with person:new's fields, and the organization by its looked-up category with one site and an overview",
      actual: [person.id, await read(person.id), org.id, await read(org.id), f.drafted],
      expected: [
        'people/2026/ja/Jane-Doe.md',
        '---\nname: Jane Doe\nlocation:\nemail:\n  personal:\n  business:\nsites:\ncreated: 2026-02-12\nupdated: 2026-02-12\nmet: 2026-02-12\ntags:\n---\n\n# Jane Doe\n\n## Background\n\n## What This Person Cares About',
        'orgs/research/labs/Cedar-Foundation.md',
        '---\nname: Cedar Foundation\nslug: cedar-foundation\nsite: https://cedar.example/\nsector: research\nsubcategory: labs\nupdated: 2026-02-12\ncreated: 2026-02-12\ntags: Organization/Company\n---\n\n# Cedar Foundation\n\nFunds research.\n\n## Overview\n\nCedar Foundation is an example organization.\n\n\n## Misc',
        [{ name: 'Cedar Foundation', site: 'https://cedar.example/', sector: undefined }],
      ],
    })

    const sam = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Sam Rivera',
      met: '2021',
      emailBusiness: ['sam@example.com'],
      current: [{ name: 'Cedar Foundation' }],
    })
    const withOrg = await read(sam.id)
    const cleared = await f.profiles.save({
      ...(await f.profiles.detail('person', sam.id)),
      emailBusiness: [],
      current: [],
    })
    const twoSites = await f.profiles.save({
      ...(await f.profiles.detail('org', org.id)),
      sites: ['https://cedar.example/', 'https://www.linkedin.com/company/cedar-example/'],
    })
    assert({
      given: 'a person whose organization and only email are later removed, and an organization given a second site',
      should:
        'drop the emptied fields instead of writing [], keep the blank line after the frontmatter, and list the sites where the site was',
      actual: [
        withOrg.includes('orgs:\n  current:\n    - Cedar Foundation\n') && !withOrg.includes('org_refs'),
        withOrg.includes('met: 2021\n'),
        await read(cleared.id),
        (await read(twoSites.id)).split('\n').slice(0, 7).join('\n'),
      ],
      expected: [
        true,
        true,
        '---\nname: Sam Rivera\nlocation:\nemail:\n  personal:\nsites:\ncreated: 2026-02-12\nupdated: 2026-02-12\nmet: 2021\ntags:\n---\n\n# Sam Rivera\n\n## Background\n\n## What This Person Cares About',
        '---\nname: Cedar Foundation\nslug: cedar-foundation\nsites:\n  - https://cedar.example/\n  - https://www.linkedin.com/company/cedar-example/\nsector: research',
      ],
    })
  } finally {
    await f.close()
  }
})

test('A new person is filed under the year they met', async () => {
  const f = await fixture()
  try {
    const save = (name: string, met: string) => f.profiles.save({ ...blankProfile('person'), name, met })
    assert({
      given: 'new people met on a day, in a year alone, never, or with no met date, added in 2026',
      should: 'file each under the year they met, and the rest under the year they were added',
      actual: [
        (await save('Sam Rivera', '2017-04-12')).id,
        (await save('Alex Reed', '2011')).id,
        (await save('Jane Doe', 'Never')).id,
        (await save('Priya Nair', '')).id,
      ],
      expected: [
        'people/2017/sa/Sam-Rivera.md',
        'people/2011/al/Alex-Reed.md',
        'people/2026/ja/Jane-Doe.md',
        'people/2026/pr/Priya-Nair.md',
      ],
    })
  } finally {
    await f.close()
  }
})

test('Duplicate imports, ambiguous organizations, concurrent namesakes, and stale edits cannot silently overwrite records', async () => {
  const f = await fixture()
  try {
    const input = {
      ...blankProfile('person'),
      name: 'Jane Doe',
      sites: ['https://www.linkedin.com/in/jane-doe-example/'],
    }
    const concurrent = await Promise.allSettled([f.profiles.save(input), f.profiles.save(input)])
    assert({
      given: 'two simultaneous saves of the same imported profile',
      should: 'create one person and reject the duplicate',
      actual: concurrent.map((result) => result.status).sort(),
      expected: ['fulfilled', 'rejected'],
    })
    const first = (await f.profiles.index()).people[0]
    const second = await f.profiles.save({ ...blankProfile('person'), name: 'Jane Doe', allowNamesake: true })
    assert({
      given: 'two distinct people with the same name',
      should: 'retain both and atomically suffix the second filename',
      actual: [(await f.profiles.index()).people.length, second.id, profileHref(first), profileHref(second)],
      expected: [2, 'people/2026/ja/Jane-Doe-2.md', '/people/jane-doe', '/people/jane-doe-2'],
    })
    const before = await f.profiles.detail('person', first.id)
    await f.seed(first.id, (await readFile(path.join(f.root, first.id), 'utf8')) + '\nAn external edit.\n')
    let stale = ''
    try {
      await f.profiles.save({ ...before, title: 'New title' })
    } catch (error) {
      stale = (error as Error).message
    }
    assert({
      given: 'an external edit after opening the form',
      should: 'refuse the stale save and retain the external text',
      actual: [
        stale.includes('changed'),
        (await readFile(path.join(f.root, first.id), 'utf8')).includes('An external edit.'),
      ],
      expected: [true, true],
    })
    await f.seed('orgs/first.md', '---\nname: Atlas\n---\nFirst organization.\n')
    await f.seed('orgs/second.md', '---\nname: Atlas\n---\nSecond organization.\n')
    let ambiguous = ''
    try {
      await f.profiles.save({ ...blankProfile('person'), name: 'Alex Reed', current: [{ name: 'Atlas' }] })
    } catch (error) {
      ambiguous = (error as Error).message
    }
    let picked = ''
    try {
      await f.profiles.save({
        ...blankProfile('person'),
        name: 'Alex Reed',
        current: [{ name: 'Atlas', id: 'orgs/second.md' }],
      })
    } catch (error) {
      picked = (error as Error).message
    }
    assert({
      given: 'organizations sharing a name',
      should: 'refuse to link either, even when one is chosen, since a name cannot say which',
      actual: [ambiguous, picked, f.store.people.getAll().toArray().length],
      expected: [
        'More than one organization is named Atlas. Give one of them a name of its own first.',
        'More than one organization is named Atlas. Give one of them a name of its own first.',
        2,
      ],
    })
  } finally {
    await f.close()
  }
})

test('A unique organization name resolves despite a different LinkedIn URL', async () => {
  const f = await fixture()
  try {
    await f.seed(
      'orgs/Atlas.md',
      '---\nname: Atlas\nsites: [https://www.linkedin.com/company/atlas-old-example/]\n---\n',
    )
    const input = {
      ...blankProfile('person'),
      name: 'Taylor Reed',
      current: [{ name: 'Atlas', linkedin: 'https://www.linkedin.com/company/atlas-new-example/' }],
    }
    const saved = await f.profiles.save(input)
    const atlas = await f.profiles.detail('org', 'orgs/Atlas.md')
    assert({
      given: 'a unique company name and an imported LinkedIn URL that has no match',
      should: 'link the existing organization and preserve its saved website',
      actual: [saved.current[0].id, f.store.orgs.size, atlas.people.map((person) => person.id), atlas.sites],
      expected: ['orgs/Atlas.md', 1, [saved.id], ['https://www.linkedin.com/company/atlas-old-example/']],
    })
    const separateInput = { ...input, name: 'Alex Reed' }
    let separate = ''
    try {
      await f.profiles.save({
        ...separateInput,
        current: separateInput.current.map((org) => ({ ...org, create: true })),
      })
    } catch (error) {
      separate = (error as Error).message
    }
    const other = await f.profiles.save({
      ...separateInput,
      current: separateInput.current.map((org) => ({ ...org, name: 'Atlas Labs', create: true })),
    })
    await waitForLookups(f.profiles)
    const person = await f.profiles.detail('person', other.id)
    const linked = await f.profiles.detail('org', person.current[0].id!)
    assert({
      given: 'a choice to create the separate organization, first under the same name, then under its own',
      should: 'refuse the same name, then create it and link the intended company',
      actual: [
        separate,
        f.store.orgs.size,
        linked.name,
        linked.sites,
        (await f.profiles.detail('org', 'orgs/Atlas.md')).people.map((person) => person.id),
      ],
      expected: [
        'An organization named Atlas already exists. Choose it, or add the new one under a name of its own.',
        2,
        'Atlas Labs',
        ['https://www.linkedin.com/company/atlas-new-example/'],
        [saved.id],
      ],
    })
  } finally {
    await f.close()
  }
})

test('Profile HTTP routes serve real URLs, validate writes, append notes, and keep file access inside regular notebook files', async () => {
  const f = await fixture()
  try {
    const post = (route: string, body: unknown, origin?: string) =>
      f.app.request(`/people/_api${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
        body: JSON.stringify(body),
      })
    const forbidden = await post('/profile', { ...blankProfile('person'), name: 'Jane Doe' }, 'https://example.com')
    const invalid = await post('/profile', {
      ...blankProfile('person'),
      name: 'Jane Doe',
      sites: ['javascript:alert(1)'],
    })
    const response = await post('/profile', {
      ...blankProfile('person'),
      name: 'Jane Doe',
      notes: 'A first paragraph.\n\nA second paragraph.\n\n<script>alert(1)</script>\n\n[Bad](javascript:alert(1))',
    })
    const saved = (await response.json()) as ProfileDetail
    const note = await post('/note', { type: 'person', id: saved.id, revision: saved.revision, text: 'A later note.' })
    const annotated = (await note.json()) as ProfileDetail
    const old = await post('/note', { type: 'person', id: saved.id, revision: saved.revision, text: 'Stale note.' })
    const traversal = await f.app.request('/people/_api/profile?type=person&id=../../outside.md')
    const shell = await f.app.request(profileHref(saved))
    const legacy = await f.app.request(`/people/${saved.id}?from=bookmark`)
    const extensionless = await f.app.request(`/people/${saved.id.slice(0, -3)}`)
    const bySlug = await f.app.request(`/people/_api/profile?type=person&slug=${saved.slug}`)
    assert({
      given: 'clean routes and bookmarks using the previous file paths',
      should: 'resolve the same profile and redirect old links without exposing notebook folders',
      actual: [
        shell.status,
        legacy.status,
        legacy.headers.get('location'),
        extensionless.headers.get('location'),
        ((await bySlug.json()) as ProfileDetail).id,
      ],
      expected: [200, 308, '/people/jane-doe?from=bookmark', '/people/jane-doe', saved.id],
    })
    const unknown = await f.app.request('/people/_api/missing')
    await f.seed('people/link.md', '---\nname: Alias\n---\n')
    await rm(path.join(f.root, 'people/link.md'))
    await symlink(path.join(f.root, saved.id), path.join(f.root, 'people/link.md'))
    const symlinked = await f.app.request('/people/_api/profile?type=person&id=people/link.md')
    assert({
      given: 'real HTTP saves, stale notes, unknown API paths, cross-site requests and symlinks',
      should: 'serve the page, save safely, and reject invalid access',
      actual: [
        forbidden.status,
        invalid.status,
        response.status,
        note.status,
        old.status,
        traversal.status,
        shell.headers.get('content-type')?.includes('text/html'),
        unknown.status,
        symlinked.status,
        annotated.html.includes('A later note.'),
        saved.html.includes('<script'),
        saved.html.includes('javascript:'),
      ],
      expected: [403, 400, 200, 200, 409, 404, true, 404, 403, true, false, false],
    })
  } finally {
    await f.close()
  }
})

test('Notes are filed under one Notes section, a heading per day, newest day first', async () => {
  const f = await fixture()
  try {
    const body = async (id: string) => (await readFile(path.join(f.root, id), 'utf8')).split('---\n').at(-1)
    const jane = await f.profiles.save({ ...blankProfile('person'), name: 'Jane Doe', notes: 'Met at the workshop.' })
    await f.seed(
      'people/Sam-Rivera.md',
      '---\nname: Sam Rivera\n---\n\n# Sam Rivera\n\n## Notes\n\n### 2026-01-05\n\nIntroduced by Jane.\n\n## Info\n\n- sam@example.com\n',
    )
    const sam = await f.profiles.detail('person', 'people/Sam-Rivera.md')
    const noted = await f.profiles.addNote('person', sam.id, sam.revision, 'Joined Atlas.')
    await f.profiles.addNote('person', sam.id, noted.revision, 'Sent the deck.')
    const atlas = await f.profiles.save({ ...blankProfile('org'), name: 'Atlas', notes: 'A small research studio.' })
    await f.profiles.addNote('org', atlas.id, atlas.revision, 'Renewed the contract.')
    assert({
      given: 'a note from the create form, two notes in one day on a profile with an older day, and an organization',
      should:
        "date each note under ## Notes with the newest day first, keep a day's notes in order, and leave the About text and other sections where they were",
      actual: [await body(jane.id), await body(sam.id), await body(atlas.id)],
      expected: [
        '\n# Jane Doe\n\n## Background\n\n## What This Person Cares About\n\n## Notes\n\n### 2026-02-12\n\nMet at the workshop.\n',
        '\n# Sam Rivera\n\n## Notes\n\n### 2026-02-12\n\nJoined Atlas.\n\nSent the deck.\n\n### 2026-01-05\n\nIntroduced by Jane.\n\n## Info\n\n- sam@example.com\n',
        '\n# Atlas\n\nA small research studio.\n\n## Overview\n\nAtlas is an example organization.\n\n\n## Misc\n\n## Notes\n\n### 2026-02-12\n\nRenewed the contract.\n',
      ],
    })
  } finally {
    await f.close()
  }
})

test('Unlinking activity removes every resolved alias for only the selected profile', async () => {
  const f = await fixture()
  try {
    const person = 'people/Jane-Doe.md'
    const namesake = 'people/Jane-Doe-2.md'
    const note = 'time/2026/W07/02-12/actions/notes/Atlas.md'
    const body = '\n# Atlas planning\n\nJane Doe led the discussion.\n\nKeep **every** line.\n'
    await f.seed(person, '---\nname: [Jane Doe, Jay, Janie]\n---\n')
    await f.seed(namesake, '---\nname: [Jane Doe, Jenny]\n---\n')
    await f.seed('people/Alex-Kim.md', '---\nname: Alex Kim\n---\n')
    await f.seed('orgs/Atlas.md', '---\nname: Atlas\n---\n')
    await f.seed(
      note,
      `---\n# Keep this comment\nsummary: Atlas planning\nrel:\n  - Jay\n  - jAnIe\n  - Jenny\n  - ${namesake}\n  - Alex Kim\n  - Atlas\ncustom: keep\n---\n${body}`,
    )
    const before = await f.profiles.detail('person', person)
    const after = await f.profiles.unlinkActivity('person', person, note)
    const remaining = await f.profiles.detail('person', namesake)
    assert({
      given: 'activity linked by two aliases, alongside a namesake and other links',
      should: 'remove only this profile from rel, preserve metadata and prose, and refresh activity immediately',
      actual: [
        before.activity.map((item) => [item.path, item.via]),
        after.activity,
        remaining.activity.map((item) => item.path),
        await readFile(path.join(f.root, note), 'utf8'),
        await readFile(path.join(f.root, person), 'utf8'),
      ],
      expected: [
        [[note, 'rel']],
        [],
        [note],
        `---\n# Keep this comment\nsummary: Atlas planning\nrel:\n  - Jenny\n  - ${namesake}\n  - Alex Kim\n  - Atlas\ncustom: keep\n---\n${body}`,
        '---\nname: [Jane Doe, Jay, Janie]\n---\n',
      ],
    })
  } finally {
    await f.close()
  }
})

test('Activity unlink HTTP writes handle scalar and last links and preserve other relationship fields', async () => {
  const f = await fixture()
  try {
    const person = 'people/Jane-Doe.md'
    const scalar = 'time/2026/W07/02-12/actions/notes/Atlas.md'
    const last = 'time/2026/W07/02-11/actions/messages/Hello.md'
    await f.seed(person, '---\nname: Jane Doe\n---\n')
    await f.seed(scalar, '---\nsummary: Atlas planning\nrel: Jane Doe, projects/Atlas\n---\n\n# Notes\n')
    await f.seed(last, '---\nsummary: Hello\nrel: [Jane Doe]\nfrom: Jane Doe\n---\n\n# Message\n')
    const unlink = (file: string) =>
      f.app.request('/people/_api/activity/unlink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'person', id: person, path: file }),
      })
    const scalarResponse = await unlink(scalar)
    const lastResponse = await unlink(last)
    const detail = (await lastResponse.json()) as ProfileDetail
    const repeated = await unlink(last)
    assert({
      given: 'a scalar rel and a final rel link also present in from',
      should: 'save both files, keep from and its activity, and refuse to remove the remaining non-rel connection',
      actual: [
        scalarResponse.status,
        lastResponse.status,
        repeated.status,
        detail.activity.map((item) => [item.path, item.via]),
        await readFile(path.join(f.root, scalar), 'utf8'),
        await readFile(path.join(f.root, last), 'utf8'),
      ],
      expected: [
        200,
        200,
        409,
        [[last, 'from']],
        '---\nsummary: Atlas planning\nrel:\n  - projects/Atlas\n---\n\n# Notes\n',
        '---\nsummary: Hello\nrel: []\nfrom: Jane Doe\n---\n\n# Message\n',
      ],
    })
  } finally {
    await f.close()
  }
})

test('Activity unlink rejects non-rel links, unlinked files, traversal and symlinks', async () => {
  const f = await fixture()
  try {
    const person = 'people/Jane-Doe.md'
    const meeting = 'time/2026/W07/02-12/actions/meetings/Atlas.md'
    const unlinked = 'time/2026/W07/02-12/actions/notes/Unlinked.md'
    const linked = 'time/2026/W07/02-12/actions/notes/Linked.md'
    const raw = '---\nrel: [Jane Doe]\n---\n\n# Notes\n'
    await f.seed(person, '---\nname: Jane Doe\n---\n')
    await f.seed(meeting, '---\nwho: Jane Doe\n---\n')
    await f.seed(unlinked, '---\nrel: [projects/Atlas]\n---\n')
    await f.seed(linked, raw)
    const outside = path.join(f.root, 'outside.md')
    await writeFile(outside, raw)
    await rm(path.join(f.root, linked))
    await symlink(outside, path.join(f.root, linked))
    const statuses: number[] = []
    for (const file of [meeting, unlinked, '../outside.md', linked]) {
      const response = await f.app.request('/people/_api/activity/unlink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'person', id: person, path: file }),
      })
      statuses.push(response.status)
    }
    assert({
      given: 'files that are not removable rel activity or regular files in the notebook roots',
      should: 'reject every request and leave every file untouched',
      actual: [
        statuses,
        await readFile(outside, 'utf8'),
        await readFile(path.join(f.root, meeting), 'utf8'),
        await readFile(path.join(f.root, unlinked), 'utf8'),
      ],
      expected: [[409, 409, 403, 403], raw, '---\nwho: Jane Doe\n---\n', '---\nrel: [projects/Atlas]\n---\n'],
    })
  } finally {
    await f.close()
  }
})

test('Profile URLs survive name edits, file moves and a new store, without reusing removed namesakes', async () => {
  const f = await fixture()
  try {
    const first = await f.profiles.save({ ...blankProfile('person'), name: 'Jane Doe', notes: 'First person.' })
    const second = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      notes: 'Second person.',
      allowNamesake: true,
    })
    const org = await f.profiles.save({ ...blankProfile('org'), name: 'Atlas' })
    let otherOrg = ''
    try {
      await f.profiles.save({ ...blankProfile('org'), name: 'Atlas', allowNamesake: true })
    } catch (error) {
      otherOrg = (error as Error).message
    }
    const changed = await f.profiles.save({ ...second, name: 'Jane Rivera' })
    const destination = path.join(f.options.peopleDir, 'Moved.md')
    await rename(path.join(f.root, changed.id), destination)
    f.store.delete(path.join(f.root, changed.id))
    f.store.set(destination, await readFile(destination, 'utf8'))
    const restarted = createPeopleStore(f.store, f.root, [f.options.peopleDir, f.options.orgsDir], f.options)
    const moved = await restarted.resolveRoute('person', second.slug)
    await rm(path.join(f.root, first.id))
    f.store.delete(path.join(f.root, first.id))
    const third = await restarted.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      notes: 'Third person.',
      allowNamesake: true,
    })
    assert({
      given: 'namesakes, a renamed and moved profile, a service restart, a deleted name, and a second Atlas',
      should:
        'keep existing public URLs, reserve the removed URL instead of linking it to someone else, and refuse a second organization of the same name',
      actual: [
        profileHref(changed),
        moved?.id,
        moved?.name,
        profileHref(third),
        await restarted.resolveRoute('person', first.slug),
        profileHref(org),
        otherOrg,
      ],
      expected: [
        '/people/jane-doe-2',
        'people/Moved.md',
        'Jane Rivera',
        '/people/jane-doe-3',
        undefined,
        '/orgs/atlas',
        'An organization named Atlas already exists. Open it, or give this one a name of its own.',
      ],
    })
    const oldOrg = await f.app.request(`/orgs/${org.id}`)
    assert({
      given: 'an organization bookmark containing a file path and extension',
      should: 'redirect to the clean organization route',
      actual: [oldOrg.status, oldOrg.headers.get('location')],
      expected: [308, '/orgs/atlas'],
    })
  } finally {
    await f.close()
  }
})

test('Updating references renames a former spelling in other files, and leaves a file changed since the preview', async () => {
  const f = await fixture()
  try {
    const read = async (id: string) => readFile(path.join(f.root, id), 'utf8')
    await f.seed('people/2026/ja/Jane-Doe.md', '---\nname: [Jane Doe, Jane Doh]\n---\n\n# Jane Doe\n')
    const meeting = 'time/2026/W07/02-10/actions/meetings/09-00_Zoom_Planning.md'
    const message = 'time/2026/W07/02-11/actions/messages/10-00_Email_Hello.md'
    const note = 'time/2026/W07/02-12/actions/notes/11-00_Atlas.md'
    await f.seed(meeting, '---\nwho: Alex Kim, Jane Doh\nsummary: Planning\n---\n\nJane Doh led it.\n')
    await f.seed(message, '---\nfrom: Jane Doh\nto: Alex Kim\nsummary: Hello\n---\n')
    await f.seed(note, '---\nrel:\n  - Jane Doh\n  - projects/Atlas\n---\n')
    const before = await f.profiles.detail('person', 'people/2026/ja/Jane-Doe.md')
    const preview = await f.profiles.previewReferences('person', before.id, ['Jane Doh'])
    await f.seed(note, '---\nrel:\n  - Jane Doh\n  - projects/Atlas\n---\nAn edit after the preview.\n')
    const result = await f.profiles.updateReferences(
      'person',
      before.id,
      ['Jane Doh'],
      preview.files.map(({ id, revision }) => ({ id, revision })),
    )
    const after = await f.profiles.detail('person', before.id)
    assert({
      given: 'a profile whose old spelling three files still use, one of which changes after the preview',
      should: 'preview all three, rename two in place, and list the changed one as left alone',
      actual: [
        before.spellings,
        preview.files.map((file) => [file.kind, file.changes]),
        result,
        await read(meeting),
        await read(message),
        after.spellings,
      ],
      expected: [
        [{ name: 'Jane Doh', files: 3 }],
        [
          ['meetings', [{ field: 'who', before: 'Jane Doh', after: 'Jane Doe' }]],
          ['messages', [{ field: 'from', before: 'Jane Doh', after: 'Jane Doe' }]],
          ['notes', [{ field: 'rel', before: 'Jane Doh', after: 'Jane Doe' }]],
        ],
        { updated: 2, skipped: [{ id: note, label: '11-00_Atlas', reason: 'It changed after the preview.' }] },
        '---\nwho: Alex Kim, Jane Doe\nsummary: Planning\n---\n\nJane Doh led it.\n',
        '---\nfrom: Jane Doe\nto: Alex Kim\nsummary: Hello\n---\n',
        [{ name: 'Jane Doh', files: 1 }],
      ],
    })
    let refused = ''
    try {
      await f.profiles.previewReferences('person', before.id, ['Alex Kim'])
    } catch (error) {
      refused = (error as Error).message
    }
    assert({
      given: 'a request to rename a name this profile does not list',
      should: 'refuse it',
      actual: refused,
      expected: 'Choose among the other spellings this profile lists.',
    })
  } finally {
    await f.close()
  }
})

test('A rename moves the profile file to its new name and updates every path to it, keeping its URL', async () => {
  const f = await fixture()
  try {
    const read = async (id: string) => readFile(path.join(f.root, id), 'utf8')
    await f.seed('people/2026/ja/Jane-Doh.md', '---\nname: [Jane Doe, Jane Doh]\n---\n\n# Jane Doe\n')
    await f.seed('people/2026/ja/Jane-Doh-2.md', '---\nname: Jane Doh\n---\n\n# Another Jane Doh\n')
    const chat = 'time/2026/W07/02-12/actions/ai-chats/12-00_Planning.md'
    const log =
      '<!-- CONTEXT-LOG\n{\n  "turns": [\n    {\n      "universe": [\n        {"path":"people/2026/ja/Jane-Doh.md","tokens":85},\n        {"path":"people/2026/ja/Jane-Doh-2.md","tokens":12}\n      ]\n    }\n  ]\n}\n-->\n'
    await f.seed(chat, `---\nrel: [Jane Doh]\n---\n\nWe talked about people/2026/ja/Jane-Doh.md.\n\n${log}`)
    const before = await f.profiles.detail('person', 'people/2026/ja/Jane-Doh.md')
    const preview = await f.profiles.previewReferences('person', before.id, [])
    const result = await f.profiles.updateReferences(
      'person',
      before.id,
      [],
      preview.files.map(({ id, revision }) => ({ id, revision })),
      preview.file?.to,
    )
    const after = await f.profiles.resolveRoute('person', before.slug)
    assert({
      given:
        'a profile whose file still carries a misspelling that a chat writes out, and a namesake with a numbered file',
      should: "rename the file, change every whole path to it in the chat and nothing else, and keep the profile's URL",
      actual: [
        before.renameFile,
        preview.file,
        preview.files.map((file) => file.changes),
        result.file,
        await read(chat),
        await read('people/2026/ja/Jane-Doe.md'),
        after?.id,
      ],
      expected: [
        'people/2026/ja/Jane-Doe.md',
        { from: 'people/2026/ja/Jane-Doh.md', to: 'people/2026/ja/Jane-Doe.md' },
        [[{ field: 'path', before: 'people/2026/ja/Jane-Doh.md', after: 'people/2026/ja/Jane-Doe.md', count: 2 }]],
        'people/2026/ja/Jane-Doe.md',
        `---\nrel: [Jane Doh]\n---\n\nWe talked about people/2026/ja/Jane-Doe.md.\n\n${log.replace('people/2026/ja/Jane-Doh.md"', 'people/2026/ja/Jane-Doe.md"')}`,
        '---\nname: [Jane Doe, Jane Doh]\n---\n\n# Jane Doe\n',
        'people/2026/ja/Jane-Doe.md',
      ],
    })
  } finally {
    await f.close()
  }
})

test('Two organizations never share a name, alternate names and punctuation included', async () => {
  const f = await fixture()
  try {
    await f.seed('orgs/tech/software/Atlas-Inc.md', '---\nname: Atlas Inc\nalt: Atlas Labs\n---\n\n# Atlas Inc\n')
    const refused = async (save: () => Promise<unknown>) => {
      try {
        await save()
        return ''
      } catch (error) {
        return (error as Error).message
      }
    }
    const person = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      current: [{ name: 'Atlas, Inc.' }],
    })
    assert({
      given: 'an organization named Atlas Inc, also known as Atlas Labs',
      should:
        'refuse another under its name, its alternate name, or either as an alternate name, and link a person who writes it with punctuation',
      actual: [
        await refused(() => f.profiles.save({ ...blankProfile('org'), name: 'Atlas, Inc.' })),
        await refused(() => f.profiles.save({ ...blankProfile('org'), name: 'Atlas Labs' })),
        await refused(() => f.profiles.save({ ...blankProfile('org'), name: 'Cedar', aliases: ['atlas labs'] })),
        person.current.map((org) => [org.name, org.id]),
        f.store.orgs.getAll().toArray().length,
      ],
      expected: [
        'An organization named Atlas, Inc. already exists. Open it, or give this one a name of its own.',
        'Atlas Labs is already a name of Atlas Inc. Open it, or give this one a name of its own.',
        'atlas labs is already a name of Atlas Inc. Choose another alternate name.',
        [['Atlas Inc', 'orgs/tech/software/Atlas-Inc.md']],
        1,
      ],
    })
  } finally {
    await f.close()
  }
})

test('A location is saved as a place and reads as one; without Google Maps, text that names no saved place is refused', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-people-places-'))
  try {
    const peopleDir = path.join(root, 'people')
    const orgsDir = path.join(root, 'orgs')
    const placesDir = path.join(root, 'places')
    await Promise.all([peopleDir, orgsDir, placesDir].map((dir) => mkdir(dir)))
    const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir], placesDir, timeDirs: [] })
    const seed = async (file: string, raw: string) => {
      const target = path.join(root, file)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, raw)
      store.set(target, raw)
    }
    await seed('places/locations/US.md', '---\nname: United States\nkind: country\nref: places/US\n---\n')
    await seed(
      'places/locations/US/VT.md',
      '---\nname: Vermont\nkind: region\nref: places/US/VT\nparent: places/US\nlocation:\n  country: US\n  region: VT\n---\n',
    )
    await seed(
      'places/locations/US/VT/Burlington.md',
      '---\nname: Burlington\nkind: city\nref: places/US/VT/Burlington\nparent: places/US/VT\n---\n',
    )
    await seed('people/2020/sa/Sam-Rivera.md', '---\nname: Sam Rivera\nlocation: Burlington VT\n---\n\n# Sam Rivera\n')
    const profiles = createPeopleStore(store, root, [peopleDir, orgsDir, placesDir], {
      peopleDir,
      orgsDir,
      stateDir: path.join(root, '.state'),
      now: () => new ZonedDateTime('2026-02-12 09:34', 'America/Chicago'),
    })
    const read = (id: string) => readFile(path.join(root, id), 'utf8')
    const refused = async (location: string, profile = blankProfile('person')) => {
      try {
        await profiles.save({ ...profile, name: profile.name || 'Riley Voss', location })
        return 'saved'
      } catch (error) {
        return (error as Error).message
      }
    }

    const jane = await profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      location: 'places/us/vt/burlington',
    })
    const alex = await profiles.save({ ...blankProfile('person'), name: 'Alex Kim', location: 'places/SE' })
    assert({
      given: 'a new person in a saved city, and one in a country with no record yet',
      should: 'save each place, creating the country once, and read them as places that link to their pages',
      actual: [
        (await read(jane.id)).includes('\nlocation: places/US/VT/Burlington\n'),
        [jane.locationLabel, jane.locationRef],
        (await read(alex.id)).includes('\nlocation: places/SE\n'),
        [alex.locationLabel, alex.locationRef],
        (await read('places/locations/SE.md')).includes('name: Sweden'),
      ],
      expected: [true, ['Burlington, VT, USA', 'places/US/VT/Burlington'], true, ['Sweden', 'places/SE'], true],
    })

    const sam = await profiles.detail('person', 'people/2020/sa/Sam-Rivera.md')
    const edited = await profiles.save({ ...sam, title: 'Engineer' })
    assert({
      given: 'a profile whose location is text from before places, edited elsewhere',
      should: 'keep that text as written and read it unlinked',
      actual: [
        (await read(edited.id)).includes('\nlocation: Burlington VT\n'),
        [edited.locationLabel, edited.locationRef],
      ],
      expected: [true, ['Burlington VT', '']],
    })

    assert({
      given: 'without Google Maps, text that names no saved place, and a link to a place with no record',
      should: 'refuse each, saying what to do, and write no new person',
      actual: [
        await refused('Winooski, VT'),
        await refused('places/US/VT/Winooski'),
        store.people
          .getAll()
          .toArray()
          .some(({ path: file }) => file.includes('Riley')),
      ],
      expected: [
        '“Winooski, VT” is not a saved place. Choose it from the Location list, or add it there as a new place.',
        '“places/US/VT/Winooski” is not a saved place. Choose it from the Location list, or add it there as a new place.',
        false,
      ],
    })

    const linked = await profiles.save({ ...edited, location: 'Burlington, Vermont' })
    assert({
      given: 'new text that names one saved place, replacing old text',
      should: 'save that place',
      actual: [
        (await read(linked.id)).includes('\nlocation: places/US/VT/Burlington\n'),
        [linked.locationLabel, linked.locationRef],
      ],
      expected: [true, ['Burlington, VT, USA', 'places/US/VT/Burlington']],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('A person saved with a location that is not a saved place gets the place saved from Google Maps', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-people-new-place-'))
  try {
    const peopleDir = path.join(root, 'people')
    const orgsDir = path.join(root, 'orgs')
    const placesDir = path.join(root, 'places')
    await Promise.all([peopleDir, orgsDir, placesDir].map((dir) => mkdir(dir)))
    const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir], placesDir, timeDirs: [] })
    const now = () => new ZonedDateTime('2026-02-12 09:34', 'America/Chicago')
    const stateDir = path.join(root, '.state')
    const searches: string[] = []
    let searchAvailable = true
    const app = createTestHttpApp([peopleDir, orgsDir, placesDir], {
      markdownStore: store,
      people: { peopleDir, orgsDir, stateDir, now },
      places: {
        placesDir,
        stateDir,
        now,
        // Stands in for Google Maps: a shop and a city for Winooski, nothing for anything else
        maps: {
          config: async () => ({ browserKey: '', mapId: '', searchAvailable, configurable: true }),
          configure: async () => {
            throw new Error('Unused in this test.')
          },
          search: async (query) => {
            searches.push(query)
            if (!query.startsWith('Winooski')) return []
            return [
              {
                id: 'sample_shop',
                name: 'Winooski Books',
                address: '1 Main Street, Winooski, VT, USA',
                kind: 'venue',
                category: 'shop',
                coordinates: null,
                attributions: [],
              },
              {
                id: 'sample_city',
                name: 'Winooski',
                address: 'Winooski, VT, USA',
                kind: 'city',
                category: 'visit',
                coordinates: null,
                attributions: [],
              },
            ]
          },
          detail: async () => {
            throw new Error('Unused in this test.')
          },
          locate: async (id) => ({
            kind: 'city',
            name: 'Winooski',
            country: 'US',
            region: { code: 'VT', name: 'Vermont' },
            coordinates: null,
            googlePlaceId: id,
            googleMapsUrl: '',
          }),
        },
      },
    })
    const add = async (name: string, location: string) => {
      const response = await app.request('/people/_api/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...blankProfile('person'), name, location }),
      })
      const body = (await response.json()) as ProfileDetail & { message?: string }
      return { status: response.status, body }
    }
    const read = (file: string) => readFile(path.join(root, file), 'utf8')
    const people = () =>
      store.people
        .getAll()
        .toArray()
        .map(({ doc }) => String(doc.yaml.name))
        .toSorted()

    const riley = await add('Riley Voss', 'Winooski, VT')
    assert({
      given: 'a new person whose location is text that names no saved place',
      should: 'save the first city Google Maps finds, with its state and country, and locate the person there',
      actual: [
        riley.status,
        [riley.body.locationLabel, riley.body.locationRef],
        (await read(riley.body.id)).includes('\nlocation: places/US/VT/Winooski\n'),
        (await read('places/locations/US/VT/Winooski.md')).includes('googlePlaceId: sample_city'),
        (await read('places/locations/US/VT.md')).includes('name: Vermont'),
        (await read('places/locations/US.md')).includes('kind: country'),
      ],
      expected: [200, ['Winooski, VT, USA', 'places/US/VT/Winooski'], true, true, true, true],
    })

    const jane = await add('Jane Doe', 'Winooski, Vermont')
    assert({
      given: 'another new person whose location text names that place, now saved',
      should: 'locate the person there without asking Google Maps again',
      actual: [jane.body.locationRef, searches],
      expected: ['places/US/VT/Winooski', ['Winooski, VT']],
    })

    const unknown = await add('Alex Kim', 'Harbor City')
    searchAvailable = false
    const unconnected = await add('Alex Kim', 'Harbor City')
    assert({
      given: 'text Google Maps finds no place for, then the same text without Google Maps',
      should: 'refuse each, naming the text, why, and what to do, and save no person',
      actual: [[unknown.status, unknown.body.message], [unconnected.status, unconnected.body.message], people()],
      expected: [
        [
          409,
          '“Harbor City” could not be added as a place. Google Maps found no city, state, or country by that name. Choose the place from the Location list, or clear the location.',
        ],
        [400, '“Harbor City” is not a saved place. Choose it from the Location list, or add it there as a new place.'],
        ['Jane Doe', 'Riley Voss'],
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

test('People save and edit phone numbers, attach business card photos, and guard duplicate social links', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-people-card-test-'))
  try {
    const peopleDir = path.join(root, 'people')
    const orgsDir = path.join(root, 'orgs')
    const filesRoot = path.join(root, 'files')
    await Promise.all([mkdir(peopleDir), mkdir(orgsDir), mkdir(filesRoot)])
    const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir] })
    let failScan = false
    const options: PeopleOptions = {
      peopleDir,
      orgsDir,
      stateDir: path.join(root, '.state'),
      filesRoot,
      now: () => new ZonedDateTime('2026-02-12 09:34', 'America/Chicago'),
      draftOrganization: async (request) => ({
        name: request.name,
        sector: 'finance',
        subcategory: 'advisory',
        kind: 'company',
        site: request.site,
      }),
      scanBusinessCard: async (images) => {
        if (failScan) throw new Error('Vision model unavailable')
        return {
          name: 'Marcus Vance',
          aliases: ['Marc'],
          title: 'Managing Director',
          organizations: ['Harbor Advisory'],
          emailBusiness: ['marcus@harbor.example'],
          emailPersonal: [],
          phoneBusiness: images.length === 2 ? ['+1 (555) 234-5678', '+1 (555) 889-4102'] : ['+1 (555) 234-5678'],
          phonePersonal: [],
          sites: ['https://harbor.example/', 'https://x.com/marcusvance'],
          location: '',
          notes: 'Met at Founders Summit.',
        }
      },
    }
    const app = createTestHttpApp([peopleDir, orgsDir], { markdownStore: store, people: options })

    const form = new FormData()
    form.append('front', new File([TINY_PNG], 'front.png', { type: 'image/png' }))
    form.append('back', new File([TINY_PNG], 'back.png', { type: 'image/png' }))
    const scanRes = await app.request('http://localhost/people/_api/card/scan', { method: 'POST', body: form })
    const scan = (await scanRes.json()) as {
      draft: { name: string; phoneBusiness: string[] }
      photos: Array<{ id: string; side: 'front' | 'back'; url: string }>
    }

    const stagedRes = await app.request(`http://localhost${scan.photos[0]!.url}`)
    const saveRes = await app.request('http://localhost/people/_api/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...blankProfile('person'),
        name: scan.draft.name,
        title: 'Managing Director',
        emailBusiness: ['marcus@harbor.example'],
        phoneBusiness: scan.draft.phoneBusiness,
        sites: ['https://x.com/marcusvance'],
        notes: 'Met at Founders Summit.',
        cardPhotos: scan.photos.map(({ id, side }) => ({ id, side })),
      }),
    })
    const saved = (await saveRes.json()) as ProfileDetail
    const raw = await readFile(path.join(root, saved.id), 'utf8')
    const savedOnDisk = await readFile(
      path.join(filesRoot, 'people/2026/ma/Marcus-Vance/2026-02-12_093400_Marcus-Vance-Card-Front.png'),
    )
    const servedCard = await app.request(`http://localhost${saved.cards[0]!.url}`)
    const stagedAfterSave = await app.request(`http://localhost${scan.photos[0]!.url}`)
    const badPath = await app.request('http://localhost/people/_api/card-file/people/2026/..%2Fsecret.png')

    // Editing phone updates YAML cleanly and preserves business card attachments
    const editRes = await app.request('http://localhost/people/_api/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...saved,
        phonePersonal: ['+1 (555) 901-2233'],
      }),
    })
    const edited = (await editRes.json()) as ProfileDetail

    // Duplicate X profile URL is rejected on a second person
    const dupRes = await app.request('http://localhost/people/_api/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...blankProfile('person'),
        name: 'Different Name',
        sites: ['https://twitter.com/marcusvance'],
      }),
    })

    // Scanner error still returns staged photo + warning so manual entry works
    failScan = true
    const fallbackForm = new FormData()
    fallbackForm.append('front', new File([TINY_PNG], 'card.png', { type: 'image/png' }))
    const fallbackRes = await app.request('http://localhost/people/_api/card/scan', {
      method: 'POST',
      body: fallbackForm,
    })
    const fallback = (await fallbackRes.json()) as {
      draft: { name: string; warning?: string }
      photos: Array<{ id: string }>
    }

    assert({
      given: 'a scanned two-sided business card saved with phone numbers and social link',
      should:
        'persist phone and card attachments under DIR_FILES/people/<year>/<xx>/<Name>/, serve card images safely, clean staging, and block duplicate social URLs',
      actual: {
        scanStatus: scanRes.status,
        stagedStatus: stagedRes.status,
        saveStatus: saveRes.status,
        phoneSaved: saved.phoneBusiness,
        handleResolved: store.people.findByHandle('555-234-5678')?.value.name,
        cards: saved.cards.map((card) => [card.label, card.file]),
        savedOnDiskMatches: savedOnDisk.equals(TINY_PNG),
        servedCard: [
          servedCard.status,
          servedCard.headers.get('content-type'),
          servedCard.headers.get('x-content-type-options'),
        ],
        stagedRemoved: stagedAfterSave.status,
        badPathStatus: badPath.status,
        hasRelativePathYaml: raw.includes('people/2026/ma/Marcus-Vance/2026-02-12_093400_Marcus-Vance-Card-Front.png'),
        editedPhones: [edited.phoneBusiness, edited.phonePersonal, edited.cards.length],
        dupStatus: dupRes.status,
        fallbackOk: [fallbackRes.status, fallback.photos.length, Boolean(fallback.draft.warning)],
      },
      expected: {
        scanStatus: 200,
        stagedStatus: 200,
        saveStatus: 200,
        phoneSaved: ['+1 (555) 234-5678', '+1 (555) 889-4102'],
        handleResolved: 'Marcus Vance',
        cards: [
          ['Business card (front)', 'people/2026/ma/Marcus-Vance/2026-02-12_093400_Marcus-Vance-Card-Front.png'],
          ['Business card (back)', 'people/2026/ma/Marcus-Vance/2026-02-12_093400_Marcus-Vance-Card-Back.png'],
        ],
        savedOnDiskMatches: true,
        servedCard: [200, 'image/png', 'nosniff'],
        stagedRemoved: 404,
        badPathStatus: 400,
        hasRelativePathYaml: true,
        editedPhones: [['+1 (555) 234-5678', '+1 (555) 889-4102'], ['+1 (555) 901-2233'], 2],
        dupStatus: 409,
        fallbackOk: [200, 1, true],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('References HTTP routes update old spellings, rename files after a name change, and handle standalone file renames', async () => {
  const f = await fixture()
  try {
    const read = (file: string) => readFile(path.join(f.root, file), 'utf8')
    const post = (route: string, body: unknown) =>
      f.app.request(`/people/_api${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    const meeting = 'time/2026/W07/02-10/actions/meetings/09-00_Zoom_Planning.md'
    const message = 'time/2026/W07/02-11/actions/messages/10-00_Email_Hello.md'
    const note = 'time/2026/W07/02-12/actions/notes/11-00_Atlas.md'
    const chat = 'time/2026/W07/02-12/actions/ai-chats/12-00_Planning.md'
    await f.seed('people/2026/ja/Jane-Doe.md', '---\nname: [Jane Doe, Jane Doh]\ntitle: Designer\n---\n\n# Jane Doe\n')
    await f.seed(meeting, '---\nwho: Alex Kim, Jane Doh\nsummary: Planning\n---\n\nJane Doh led it.\n')
    await f.seed(message, '---\nfrom: Jane Doh\nto: Alex Kim\nsummary: Hello\n---\n')
    await f.seed(note, '---\nsummary: Atlas notes\nrel:\n  - Jane Doh\n  - projects/Atlas\n---\n')
    await f.seed(
      chat,
      '---\ntitle: Planning chat\n---\n\nA question.\n\n<!-- CONTEXT-LOG\n{"turns":[{"universe":[{"path":"people/2026/ja/Jane-Doe.md"}]}]}\n-->\n',
    )
    await f.seed('people/2026/sa/Sam-Rivers.md', '---\nname: Sam Rivera\n---\n\n# Sam Rivera\n')

    const jane = (await (await f.app.request('/people/_api/profile?type=person&slug=jane-doe')).json()) as ProfileDetail
    const previewRes = await post('/references/preview', { type: 'person', id: jane.id, spellings: ['Jane Doh'] })
    const preview = (await previewRes.json()) as {
      files: Array<{ id: string; revision: string; kind: string }>
    }
    const updateRes = await post('/references', {
      type: 'person',
      id: jane.id,
      spellings: ['Jane Doh'],
      files: preview.files.map(({ id, revision }) => ({ id, revision })),
    })
    const updated = (await updateRes.json()) as { updated: number; skipped: unknown[] }

    const renamedProfile = (await (await post('/profile', { ...jane, name: 'Jane Q. Doe' })).json()) as ProfileDetail
    const renamePreview = (await (
      await post('/references/preview', { type: 'person', id: renamedProfile.id, spellings: ['Jane Doe'] })
    ).json()) as {
      file?: { from: string; to: string }
      files: Array<{ id: string; revision: string }>
    }
    const renameResult = (await (
      await post('/references', {
        type: 'person',
        id: renamedProfile.id,
        spellings: ['Jane Doe'],
        files: renamePreview.files.map(({ id, revision }) => ({ id, revision })),
        file: renamePreview.file?.to,
      })
    ).json()) as { updated: number; file?: string }
    const stillAtSlug = (await (
      await f.app.request('/people/_api/profile?type=person&slug=jane-doe')
    ).json()) as ProfileDetail

    const sam = (await (
      await f.app.request('/people/_api/profile?type=person&slug=sam-rivera')
    ).json()) as ProfileDetail
    const samPreview = (await (
      await post('/references/preview', { type: 'person', id: sam.id, spellings: [] })
    ).json()) as { file?: { from: string; to: string }; files: Array<{ id: string; revision: string }> }
    await post('/references', {
      type: 'person',
      id: sam.id,
      spellings: [],
      files: samPreview.files.map(({ id, revision }) => ({ id, revision })),
      file: samPreview.file?.to,
    })

    const moved = await read('people/2026/ja/Jane-Q-Doe.md').then(
      () => true,
      () => false,
    )
    const oldLeft = await read('people/2026/ja/Jane-Doe.md').then(
      () => true,
      () => false,
    )

    assert({
      given: 'HTTP preview and apply requests for old spellings, a profile rename, and a mismatched filename',
      should: 'update meeting/message/note in place, move files and chat context-log paths, and keep the profile slug',
      actual: {
        previewKinds: [previewRes.status, preview.files.map((item) => item.kind).toSorted()],
        updated: [updateRes.status, updated.updated, updated.skipped.length],
        renamed: [
          renamePreview.file,
          renameResult.updated,
          renameResult.file,
          stillAtSlug.name,
          stillAtSlug.id,
          (await read(meeting)).split('\n')[1],
          (await read(message)).split('\n')[1],
          (await read(chat)).includes('"path":"people/2026/ja/Jane-Q-Doe.md"'),
          [moved, oldLeft],
        ],
        samRenamed: await read('people/2026/sa/Sam-Rivera.md'),
      },
      expected: {
        previewKinds: [200, ['meetings', 'messages', 'notes']],
        updated: [200, 3, 0],
        renamed: [
          { from: 'people/2026/ja/Jane-Doe.md', to: 'people/2026/ja/Jane-Q-Doe.md' },
          4,
          'people/2026/ja/Jane-Q-Doe.md',
          'Jane Q. Doe',
          'people/2026/ja/Jane-Q-Doe.md',
          'who: Alex Kim, Jane Q. Doe',
          'from: Jane Q. Doe',
          true,
          [true, false],
        ],
        samRenamed: '---\nname: Sam Rivera\n---\n\n# Sam Rivera\n',
      },
    })
  } finally {
    await f.close()
  }
})

test('Adding work contacts keeps legacy personal emails and phone numbers', async () => {
  const f = await fixture()
  try {
    await f.seed(
      'people/Jane.md',
      '---\nname: Jane Doe\nemail: [jane@example.com, jane@atlas.example]\nphone: "212-555-0100"\n---\n',
    )
    const before = await f.profiles.detail('person', 'people/Jane.md')
    const saved = await f.profiles.save({
      ...before,
      emailBusiness: ['jane@cedar.example'],
      phoneBusiness: ['212-555-0101'],
    })
    assert({
      given: 'a list of email addresses and a single phone number on an older profile',
      should: 'add the new business contacts without dropping any previous contacts',
      actual: [saved.emailPersonal, saved.emailBusiness, saved.phonePersonal, saved.phoneBusiness],
      expected: [
        ['jane@example.com', 'jane@atlas.example'],
        ['jane@cedar.example'],
        ['212-555-0100'],
        ['212-555-0101'],
      ],
    })
  } finally {
    await f.close()
  }
})

test('People can add, edit and clear tags while omitted or unchanged tags retain their original YAML', async () => {
  const f = await fixture()
  try {
    const person = await f.profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      tags: ['Circle/Research', 'Book club', 'Circle/Research'],
    })
    const id = 'people/Sam-Rivera.md'
    const tags = 'tags: [ Book club, Circle/Research ] # Keep this format'
    await f.seed(id, `---\nname: Sam Rivera\n${tags}\ncustom: kept\n---\n\n# Notes\n`)
    const original = await f.profiles.detail('person', id)
    const read = () => readFile(path.join(f.root, id), 'utf8')
    const oldClient = await f.profiles.save({ ...original, title: 'Researcher', tags: undefined })
    const unchanged = await f.profiles.save({ ...oldClient, emailPersonal: ['sam@example.com'] })
    assert({
      given: 'new tags, an older save request without tags and an unrelated email change',
      should: 'preserve tag order and leave untouched tag lists and comments alone',
      actual: [person.tags, oldClient.tags, unchanged.tags, (await read()).includes(tags)],
      expected: [
        ['Circle/Research', 'Book club'],
        ['Book club', 'Circle/Research'],
        ['Book club', 'Circle/Research'],
        true,
      ],
    })
    const edited = await f.profiles.save({ ...unchanged, tags: ['Circle/Events', 'C++'] })
    const cleared = await f.profiles.save({ ...edited, tags: [] })
    const text = await read()
    assert({
      given: 'changed tags followed by removal of the last tag',
      should: 'edit only the selected person and omit the cleared field without touching other metadata or notes',
      actual: [
        edited.tags,
        cleared.tags,
        text.includes('tags:'),
        text.includes('custom: kept'),
        text.endsWith('# Notes\n'),
      ],
      expected: [['Circle/Events', 'C++'], [], false, true, true],
    })
  } finally {
    await f.close()
  }
})

test('People save and add notes before any notebook day has been started', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-people-no-day-'))
  try {
    const peopleDir = path.join(root, 'people')
    const orgsDir = path.join(root, 'orgs')
    const dirs = [peopleDir, orgsDir]
    await Promise.all(dirs.map((dir) => mkdir(dir)))
    const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir] })
    const profiles = createPeopleStore(store, root, dirs, {
      peopleDir,
      orgsDir,
      stateDir: path.join(root, '.state'),
      draftOrganization: async (request) => ({
        name: request.name,
        sector: 'research',
        subcategory: 'labs',
        kind: 'company',
      }),
    })
    const before = new ZonedDateTime().plainDateTime.toString().slice(0, 10)
    const created = await profiles.save({
      ...blankProfile('person'),
      name: 'Jane Doe',
      title: 'Researcher',
      current: [{ name: 'Atlas Labs' }],
    })
    const edited = await profiles.save({ ...created, title: 'Principal Researcher' })
    const noted = await profiles.addNote('person', edited.id, edited.revision, 'Met at the design review.')
    const after = new ZonedDateTime().plainDateTime.toString().slice(0, 10)
    const allowedDates = new Set([before, after])
    const raw = await readFile(path.join(root, noted.id), 'utf8')
    await waitForLookups(profiles)
    const person = await profiles.detail('person', edited.id)
    const orgRaw = await readFile(path.join(root, person.current[0]!.id!), 'utf8')
    const createdMatch = raw.match(/^created: (\d{4}-\d{2}-\d{2})$/m)?.[1]
    const updatedMatch = raw.match(/^updated: (\d{4}-\d{2}-\d{2})$/m)?.[1]
    const noteMatch = raw.match(/^### (\d{4}-\d{2}-\d{2})$/m)?.[1]
    const orgCreatedMatch = orgRaw.match(/^created: (\d{4}-\d{2}-\d{2})$/m)?.[1]
    assert({
      given: 'a fresh notebook with no started day files and no injected clock',
      should: 'fall back to local time so creating, editing, and adding notes all succeed with YYYY-MM-DD dates',
      actual: [
        edited.title,
        Boolean(createdMatch && allowedDates.has(createdMatch)),
        Boolean(updatedMatch && allowedDates.has(updatedMatch)),
        Boolean(noteMatch && allowedDates.has(noteMatch)),
        Boolean(orgCreatedMatch && allowedDates.has(orgCreatedMatch)),
        raw.includes('Met at the design review.'),
      ],
      expected: ['Principal Researcher', true, true, true, true, true],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
