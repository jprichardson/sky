import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { Page } from 'playwright'
import { TRANSCRIPTION_MODELS } from '#commands/all/audio/transcript/lib/models.ts'
import { readProfileEvidence } from '#lib/linkedin/extract.ts'
import type { LinkedInImport, LinkedInImportHost } from '#lib/linkedin/types.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { Store } from '../store.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot, waitForSettle } from './httpWysiwygE2eTestHelpers.ts'
import { blankPlace, type MapsConfig } from './places/types.ts'
import type { SettingsData } from './settings/mod.ts'

async function withPeopleServer(
  t: { skip: (message?: string) => void },
  app: { fetch: (request: Request) => Response | Promise<Response> },
  viewport: { width: number; height: number; deviceScaleFactor?: number },
  run: (fixture: {
    base: string
    browser: Awaited<ReturnType<typeof launchSharedBrowser>>
    page: Page
    errors: string[]
    capture: (name: string) => Promise<void>
  }) => Promise<void>,
) {
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address.')
  let browser: Awaited<ReturnType<typeof launchSharedBrowser>> | undefined
  try {
    browser = await launchSharedBrowser({ t })
    const { deviceScaleFactor, ...size } = viewport
    const page = await browser.newPage({
      viewport: size,
      ...(deviceScaleFactor !== undefined ? { deviceScaleFactor } : {}),
    })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const capture = (name: string) => maybeScreenshot(page, `${name}.png`, { envVar: 'SKY_PEOPLE_SCREENSHOTS' })
    await run({ base: `http://127.0.0.1:${address.port}`, browser, page, errors, capture })
  } finally {
    await browser?.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test(
  {
    name: 'People & Orgs: create, import review, edit, source notes, real routes, mobile and selection preservation',
    timeout: 90_000,
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-people-browser-'))
    try {
      const peopleDir = path.join(root, 'people'),
        orgsDir = path.join(root, 'orgs'),
        placesDir = path.join(root, 'places'),
        filesRoot = path.join(root, 'files')
      await Promise.all([
        mkdir(peopleDir),
        mkdir(orgsDir),
        mkdir(filesRoot),
        mkdir(path.join(placesDir, 'locations/US/OR'), { recursive: true }),
      ])
      // The imported draft's location names this saved city
      await writeFile(
        path.join(placesDir, 'locations/US/OR.md'),
        '---\nname: Oregon\nkind: region\nref: places/US/OR\nlocation:\n  country: US\n  region: OR\n---\n',
      )
      await writeFile(
        path.join(placesDir, 'locations/US/OR/Portland.md'),
        '---\nname: Portland\nkind: city\nref: places/US/OR/Portland\nparent: places/US/OR\n---\n',
      )
      const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir], placesDir })
      const scores = new Store()
      let job: LinkedInImport | null = null
      let allowComplete = false
      const linkedIn: LinkedInImportHost = {
        start: async (url) => {
          allowComplete = false
          return (job = {
            id: '11111111-1111-4111-8111-111111111111',
            url,
            status: 'running',
            phase: 'needs_user',
            elapsedSeconds: 65,
            stage: 'Sign in to LinkedIn in the browser window.',
          })
        },
        status: async () => {
          if (job?.status === 'running' && job.phase === 'preparing' && allowComplete)
            job = {
              ...job,
              status: 'complete',
              stage: 'Ready',
              draft: {
                url: job.url,
                name: 'Jane Doe',
                title: 'Design lead',
                location: 'Portland',
                about: 'A first paragraph.\n\nA second paragraph.',
                current: [{ name: 'Atlas', linkedin: 'https://www.linkedin.com/company/atlas-new-example/' }],
                // An older completed import can still include former employers.
                past: [{ name: 'Cedar Foundation' }],
              },
            }
          return job
        },
        cancel: async () => {
          if (job) job = { ...job, status: 'failed', error: 'Import cancelled.' }
        },
        dismiss: async (id) => {
          if (job?.id === id) job = { ...job, dismissed: true }
        },
      }
      const settings: SettingsData = {
        transcription: {
          value: 'openai/gpt-transcribe',
          choices: TRANSCRIPTION_MODELS.map((model) => ({ ...model, configured: model.provider === 'openai' })),
        },
        calendar: { classifyEvents: false },
        theme: 'light',
        experimental: { contextPreflight: false },
        textSize: 'default',
        voice: { current: 'marin', groups: { male: ['ash'], female: ['marin'] } },
        models: [],
        profiles: [],
        writingVoice: { profile: 'sample', choices: [] },
        providers: [],
        memoryNotes: 0,
        notebook: {
          dir: '/Notebook',
          userDataDir: '/Notebook-Data',
          inputDir: '/Input',
          outputDir: '/Output',
          editor: 'code',
          editors: ['code'],
        },
        about: { version: 'sample', date: '2026-02-12' },
        advanced: { path: '/Config/config.jsonc', exists: true, version: 1, sections: [] },
      }
      const app = new Hono()
      app.get('/settings/_api/settings', (c) => c.json(settings))
      app.route(
        '/',
        createTestHttpApp([peopleDir, orgsDir, placesDir], {
          store: scores,
          markdownStore: store,
          places: {
            placesDir,
            stateDir: path.join(root, '.state'),
            now: () => new ZonedDateTime('2026-02-12 09:34', 'America/Chicago'),
          },
          people: {
            peopleDir,
            orgsDir,
            stateDir: path.join(root, '.state'),
            filesRoot,
            now: () => new ZonedDateTime('2026-02-12 09:34', 'America/Chicago'),
            linkedIn,
            scanBusinessCard: async (images) => ({
              name: 'Marcus Vance',
              aliases: [],
              title: 'Managing Director',
              organizations: ['Atlas'],
              emailBusiness: ['marcus@atlas.example'],
              emailPersonal: [],
              phoneBusiness: images.length === 2 ? ['+1 (555) 234-5678', '+1 (555) 889-4102'] : ['+1 (555) 234-5678'],
              phonePersonal: [],
              sites: ['https://atlas.example/'],
              location: 'Portland',
              notes: 'Met at the founder roundtable.',
            }),
            // Stands in for org:new's website, Wikipedia and model lookup
            draftOrganization: async (request) => ({
              name: request.name,
              sector: 'research',
              subcategory: 'labs',
              kind: 'unknown',
              site: request.site,
            }),
          },
        }),
      )
      await withPeopleServer(
        t,
        app,
        { width: 1440, height: 1050, deviceScaleFactor: 1 },
        async ({ base, browser, page, errors, capture }) => {
          await page.goto(`${base}/settings/appearance`)
          const openPeopleFromMore = async () => {
            await page.locator('.sky-side').getByRole('button', { name: 'More', exact: true }).click()
            await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'People', exact: true }).click()
          }
          await openPeopleFromMore()
          await page.getByRole('heading', { name: 'Start with someone you know' }).waitFor()
          assert({
            given: 'the empty People screen',
            should: 'identify its context in the browser title',
            actual: await page.title(),
            expected: 'sky · People',
          })
          await capture('01-empty-people')
          await page.getByRole('link', { name: /Organizations 0/ }).click()
          await page.getByRole('button', { name: 'Add your first organization' }).click()
          await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Atlas')
          await page
            .getByRole('combobox', { name: 'Websites', exact: true })
            .fill('https://www.linkedin.com/company/atlas-old-example/')
          await page.getByRole('combobox', { name: 'Websites', exact: true }).press('Enter')
          await page
            .getByRole('textbox', { name: 'About', exact: true })
            .fill('## Overview\n\nOverview\n\nA small research studio.\n\n## Background\n\n## Info\n')
          await page.getByRole('dialog').getByRole('button', { name: 'Add org', exact: true }).click()
          await page.getByRole('heading', { name: 'Atlas', exact: true }).waitFor()
          const orgPath = new URL(page.url()).pathname
          const headings = await page.locator('.sky-people-profile-content h2').allTextContents()
          await openPeopleFromMore()
          await page.getByRole('button', { name: 'Add your first person' }).click()
          await page.getByRole('button', { name: 'LinkedIn', exact: true }).click()
          await page
            .getByRole('textbox', { name: 'LinkedIn profile URL' })
            .fill('https://www.linkedin.com/in/jane-doe-example/')
          await page.getByRole('button', { name: 'Import profile', exact: true }).click()
          const progress = page.getByRole('region', { name: 'LinkedIn import progress' })
          await progress.getByText('Needs your attention', { exact: true }).waitFor()
          await progress.getByLabel('65 seconds elapsed').waitFor()
          await page.getByRole('button', { name: 'Cancel import', exact: true }).waitFor()
          const activeStep = () => progress.locator('[aria-current="step"]').innerText()
          const signInStep = await activeStep()
          job = {
            ...job!,
            phase: 'loading_profile',
            stage: 'The requested profile is open. Waiting for its content to become readable…',
          }
          await progress.getByText('Loading profile…', { exact: true }).waitFor()
          const readingStep = await activeStep()
          job = { ...job!, phase: 'reading', stage: 'Reading the selected profile…' }
          await progress.getByText('Reading profile…', { exact: true }).waitFor()
          await page.setViewportSize({ width: 390, height: 844 })
          const progressOverflow = await progress.evaluate((element) => element.scrollWidth > element.clientWidth)
          await capture('02-import-progress')
          await page.setViewportSize({ width: 1440, height: 1050 })
          job = { ...job!, phase: 'preparing', stage: 'Preparing an editable draft…' }
          await progress.getByText('Preparing your draft…', { exact: true }).waitFor()
          const preparingStep = await activeStep()
          allowComplete = true
          await page.getByText('The profile is ready to review. Edit anything before saving.').waitFor()
          assert({
            given: 'an active LinkedIn import',
            should: 'show real stages, attention, elapsed time and responsive progress until the draft is ready',
            actual: [
              signInStep.includes('Open profile'),
              readingStep.includes('Read profile'),
              preparingStep.includes('Prepare draft'),
              progressOverflow,
              await progress.count(),
            ],
            expected: [true, true, true, false, 0],
          })
          const beforeSave = { people: store.people.size, orgs: store.orgs.size }
          const currentOrgs = page.getByRole('group', { name: 'Current organizations', exact: true })
          await currentOrgs.getByText('Links to an existing organization', { exact: true }).waitFor()
          const pastOrgsShown = await page.getByRole('group', { name: 'Past organizations', exact: true }).count()
          const savePerson = page.getByRole('dialog').getByRole('button', { name: 'Add person', exact: true })
          assert({
            given: 'a single organization by name with a different LinkedIn URL in the draft',
            should: 'allow saving the person immediately',
            actual: await savePerson.isEnabled(),
            expected: true,
          })
          await page.getByRole('textbox', { name: 'Role', exact: true }).fill('Head of design')
          // LinkedIn wrote the location as text; the draft holds the saved place it names
          const location = page.getByRole('dialog').getByLabel('Location', { exact: true })
          await page.waitForFunction(
            (input) => (input as HTMLInputElement).value === 'Portland, OR, USA',
            await location.elementHandle(),
          )
          await capture('02-import-review')
          await savePerson.click()
          await page.getByRole('heading', { name: 'Jane Doe', exact: true }).waitFor()
          const personPath = new URL(page.url()).pathname
          const savedLocation = [
            (await readFile(store.people.getAll().paths[0]!, 'utf8')).includes('\nlocation: places/US/OR/Portland\n'),
            await page.getByRole('link', { name: 'Portland, OR, USA', exact: true }).getAttribute('href'),
          ]
          await capture('03-person')
          await page.reload()
          await page.getByRole('heading', { name: 'Jane Doe', exact: true }).waitFor()
          assert({
            given: 'a direct profile page load after import review',
            should: 'use the person’s name in the browser title',
            actual: await page.title(),
            expected: 'sky · Jane Doe',
          })
          await page.getByRole('button', { name: 'Edit', exact: true }).click()
          await page.getByRole('textbox', { name: 'Role', exact: true }).fill('Design partner')
          await page.getByRole('button', { name: 'Save changes', exact: true }).click()
          await page.getByText('Design partner', { exact: true }).waitFor()
          await page.getByRole('button', { name: 'Add note', exact: true }).click()
          await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Follow up about the workshop.')
          await page.getByRole('button', { name: 'Save note', exact: true }).click()
          await page.getByText('Follow up about the workshop.', { exact: true }).waitFor()
          await page.getByRole('dialog').waitFor({ state: 'hidden' })
          await page.bringToFront()
          await waitForSettle(page)
          const personFile = store.people.getAll().paths[0]!
          const selection = await page.evaluate(() => {
            const paragraphs = document.querySelectorAll('.sky-people-prose p')
            const range = document.createRange()
            range.setStart(paragraphs[0]!.firstChild!, 2)
            range.setEnd(paragraphs[1]!.firstChild!, 8)
            const selection = window.getSelection()!
            selection.removeAllRanges()
            selection.addRange(range)
            return selection.toString()
          })
          const refreshed = page.waitForResponse((response) => response.url().includes('/people/_api/profile?'))
          await page.evaluate(() => window.dispatchEvent(new Event('focus')))
          await (await refreshed).finished()
          await waitForSettle(page)
          const afterRefresh = await page.evaluate(() => window.getSelection()?.toString())
          assert({
            given: 'a profile refresh in the background',
            should: 'preserve the current browser title',
            actual: await page.title(),
            expected: 'sky · Jane Doe',
          })
          await writeFile(personFile, (await readFile(personFile, 'utf8')) + '\nAn external notebook update.\n')
          store.set(personFile, await readFile(personFile, 'utf8'))
          await page.evaluate(() => window.dispatchEvent(new Event('focus')))
          await page.getByText('An external notebook update.', { exact: true }).waitFor()
          await page.locator('.sky-people-inline-orgs').getByRole('link', { name: 'Atlas', exact: true }).click()
          await page.getByRole('heading', { name: 'Atlas', exact: true }).waitFor()
          await page.goBack()
          await page.getByRole('heading', { name: 'Jane Doe', exact: true }).waitFor()
          const backTitle = await page.title()
          await page.goForward()
          await page.getByRole('heading', { name: 'Atlas', exact: true }).waitFor()
          assert({
            given: 'browser back and forward between a person and organization',
            should: 'keep the browser title in sync with the current profile',
            actual: [backTitle, await page.title()],
            expected: ['sky · Jane Doe', 'sky · Atlas'],
          })
          await page.getByRole('heading', { name: 'Atlas', exact: true }).waitFor()
          const members = await page.locator('.sky-people-row strong').allTextContents()
          await capture('04-organization')
          await openPeopleFromMore()
          await page.getByRole('textbox', { name: 'Search people', exact: true }).fill('nobody')
          await page.getByRole('heading', { name: 'No matches', exact: true }).waitFor()
          await page.getByRole('button', { name: 'Clear filters' }).click()
          await page.getByRole('link', { name: /Jane Doe/ }).waitFor()
          await capture('05-list')
          await page.setViewportSize({ width: 390, height: 844 })
          await capture('06-mobile-list')
          await page.getByRole('link', { name: /Jane Doe/ }).click()
          await page.getByRole('heading', { name: 'Jane Doe', exact: true }).waitFor()
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
          await capture('07-mobile-person')
          await page.getByRole('button', { name: 'Edit', exact: true }).click()
          await page.getByRole('textbox', { name: 'Name', exact: true }).waitFor()
          await capture('08-mobile-edit')
          await page.getByRole('button', { name: 'Cancel', exact: true }).click()
          settings.theme = 'dark'
          await page.reload()
          await page.getByRole('heading', { name: 'Jane Doe', exact: true }).waitFor()
          await capture('09-dark')
          const sourcePage = await browser.newPage()
          await sourcePage.route('https://www.linkedin.com/in/jane-doe-example/', (route) =>
            route.fulfill({
              contentType: 'text/html',
              body: '<main><h1>Jane Doe</h1><section><h2>Experience</h2><p>Atlas · Design lead · Present</p><a href="https://www.linkedin.com/company/atlas-example/">Atlas</a></section><aside>Unrelated person</aside><section><h2>People also viewed</h2>Another person</section></main>',
            }),
          )
          await sourcePage.goto('https://www.linkedin.com/in/jane-doe-example/')
          const evidence = await readProfileEvidence(sourcePage, 'https://www.linkedin.com/in/jane-doe-example/')
          assert({
            given: 'the real app with an isolated notebook and a scripted LinkedIn draft',
            should: 'keep import review separate from writes, support every profile flow and preserve selection',
            actual: {
              beforeSave,
              pastOrgsShown,
              people: store.people.size,
              orgs: store.orgs.size,
              path: personPath,
              orgPath,
              headings,
              hash: new URL(page.url()).hash,
              members,
              selection: afterRefresh === selection,
              overflow,
              evidence: evidence.text.includes('Unrelated person') || evidence.text.includes('Another person'),
              name: evidence.name,
              savedLocation,
              errors,
            },
            expected: {
              beforeSave: { people: 0, orgs: 1 },
              pastOrgsShown: 0,
              people: 1,
              orgs: 1,
              path: '/people/jane-doe',
              orgPath: '/orgs/atlas',
              headings: ['Overview'],
              hash: '',
              members: ['Jane Doe'],
              selection: true,
              overflow: false,
              evidence: false,
              name: 'Jane Doe',
              savedLocation: [true, '/places/US/OR/Portland'],
              errors: [],
            },
          })
          const seed = async (folder: string, name: string, yaml = '') => {
            const file = path.join(root, folder, `${name.replaceAll(' ', '-')}.md`)
            const raw = `---\nname: ${name}\n${yaml}---\n\n# ${name}\n\n## Overview\n\n## Background\n`
            await writeFile(file, raw)
            store.set(file, raw)
          }
          await seed('people', 'Jane Adams')
          await seed('people', 'Jane Zephyr')
          await seed('orgs', 'Atlas Alpha', 'tags: Organization/Company\n')
          await seed('orgs', 'Atlas Zephyr', 'tags: Organization/Company\n')
          scores.people.add('Jane Adams')
          scores.people.add('Jane Zephyr')
          scores.organizations.add('Atlas Alpha')
          scores.organizations.add('Atlas Zephyr')
          const today = new PlainDate('2026-02-12')
          scores.recordInteraction('Jane Adams', today.ymd, 2, today)
          scores.recordInteraction('Jane Zephyr', today.ymd, 50, today)
          scores.recordOrgInteraction('Atlas Alpha', today.ymd, 2, today)
          scores.recordOrgInteraction('Atlas Zephyr', today.ymd, 50, today)
          settings.theme = 'light'
          await page.setViewportSize({ width: 1440, height: 1050 })
          await page.goto(`${base}/people`)
          const search = page.getByRole('textbox', { name: 'Search people', exact: true })
          await search.fill('jane')
          const rankedPeople = await page.locator('.sky-people-row strong').allTextContents()
          const searchOrder = await page.getByRole('combobox', { name: 'Sort profiles' }).inputValue()
          await capture('10-people-search')
          await search.fill('')
          const alphabetical = await page.locator('.sky-people-row strong').allTextContents()
          await page.getByRole('combobox', { name: 'Filter by organization' }).click()
          const orgOptions = await page.getByRole('option').allTextContents()
          await page.keyboard.press('Escape')
          scores.recordInteraction('Jane Adams', today.ymd, 100, today)
          const rescored = page.waitForResponse((response) => response.url() === `${base}/people/_api`)
          await page.evaluate(() => window.dispatchEvent(new Event('focus')))
          await rescored
          await search.fill('jane')
          await page.waitForFunction(
            () => document.querySelector('.sky-people-row strong')?.textContent === 'Jane Adams',
          )
          const refreshedRank = await page.locator('.sky-people-row strong').allTextContents()
          await page.getByRole('link', { name: /Organizations 3/ }).click()
          await page.getByRole('textbox', { name: 'Search organizations', exact: true }).fill('atlas')
          const rankedOrgs = await page.locator('.sky-people-row strong').allTextContents()
          await capture('11-org-search')
          await page.getByRole('combobox', { name: 'Filter by type' }).click()
          const types = await page.getByRole('option').allTextContents()
          await page.keyboard.press('Escape')
          await page.getByRole('link', { name: /Atlas Zephyr/ }).click()
          await page.getByRole('heading', { name: 'Atlas Zephyr', exact: true }).waitFor()
          const emptySections = await page.locator('.sky-people-profile-content h2').allTextContents()
          const canAddNote = await page.getByRole('button', { name: 'Add note', exact: true }).isVisible()
          const sourceHref = await page.getByRole('link', { name: 'Open notebook file' }).getAttribute('href')
          await page.goto(`${base}/people/people/${path.relative(peopleDir, personFile)}`)
          await page.getByRole('heading', { name: 'Jane Doe', exact: true }).waitFor()
          assert({
            given: 'name searches, independently refreshed interaction scores and empty categories',
            should: 'rank both types by score, restore alphabetical browsing and omit empty categories',
            actual: {
              rankedPeople,
              searchOrder,
              alphabetical,
              orgOptions,
              refreshedRank,
              rankedOrgs,
              types,
              emptySections,
              canAddNote,
              sourceHref,
              redirected: new URL(page.url()).pathname,
              errors,
            },
            expected: {
              rankedPeople: ['Jane Zephyr', 'Jane Adams', 'Jane Doe'],
              searchOrder: 'Most relevant',
              alphabetical: ['Jane Adams', 'Jane Doe', 'Jane Zephyr'],
              orgOptions: ['Atlas'],
              refreshedRank: ['Jane Adams', 'Jane Zephyr', 'Jane Doe'],
              rankedOrgs: ['Atlas Zephyr', 'Atlas Alpha', 'Atlas'],
              types: ['Companies', 'Not specified'],
              emptySections: [],
              canAddNote: true,
              sourceHref: '/explorer/orgs/Atlas-Zephyr.md',
              redirected: '/people/jane-doe',
              errors: [],
            },
          })
          // Each new page is a new tab with its own browser storage, where a per-tab dismissal used to be forgotten.
          const openPeople = async (tab: Page) => {
            tab.on('pageerror', (error) => errors.push(error.message))
            const checked = tab.waitForResponse((response) => response.url() === `${base}/people/_api/social`)
            await tab.goto(`${base}/people`)
            await (await checked).finished()
            await waitForSettle(tab)
            return tab.locator('.sky-people-resume')
          }
          const savedImport = job?.dismissed
          const afterSave = await (await openPeople(await browser.newPage())).count()
          job = { ...job!, id: '22222222-2222-4222-8222-222222222222', dismissed: false }
          const notice = await openPeople(await browser.newPage())
          await notice.getByText('Your LinkedIn draft is ready.', { exact: true }).waitFor()
          await notice.getByRole('button', { name: 'Dismiss', exact: true }).click()
          await notice.waitFor({ state: 'hidden' })
          const afterDismiss = await (await openPeople(await browser.newPage())).count()

          // Business card capture + phone + attached card gallery + mobile wizard flow
          const tinyPng = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
            'base64',
          )
          await page.setViewportSize({ width: 390, height: 844 })
          await page.goto(`${base}/people`)
          await page.getByRole('button', { name: /Add person/ }).click()
          const mobileWizardTitle = await page.title()
          // Verify social auto-detection switches network tab from X to Instagram
          await page.getByRole('button', { name: 'X', exact: true }).click()
          await page.getByRole('textbox', { name: 'X handle or URL' }).fill('https://instagram.com/marcus.studio')
          await page.getByText('Detected Instagram', { exact: true }).waitFor()
          await page.getByRole('button', { name: '‹ Back', exact: true }).click()
          // Business card flow on mobile
          await page.getByRole('button', { name: /Scan a business card/ }).click()
          const fileInputs = page.locator('.sky-people-card-step input[type="file"]')
          await fileInputs.nth(1).setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: tinyPng })
          await fileInputs.nth(3).setInputFiles({ name: 'back.png', mimeType: 'image/png', buffer: tinyPng })
          await page.getByRole('button', { name: 'Read business card', exact: true }).click()
          await page.getByText('Business card attached (front & back)', { exact: true }).waitFor()
          const mobileCardOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
          await page.getByRole('dialog').getByRole('button', { name: 'Add person', exact: true }).click()
          await page.getByRole('heading', { name: 'Marcus Vance', exact: true }).waitFor()
          const phoneHref = await page
            .getByRole('link', { name: '+1 (555) 234-5678', exact: true })
            .getAttribute('href')
          const cardGalleryCount = await page.locator('.sky-people-card-item').count()
          await page.locator('.sky-people-card-item').first().click()
          await page.getByRole('dialog', { name: 'Business card (front)' }).waitFor()
          await page.getByRole('button', { name: 'Close', exact: true }).click()

          assert({
            given: 'an imported draft saved/dismissed, social auto-detect, and mobile business card capture',
            should:
              'keep import notices dismissed, detect social networks, save phone and attached card photos without overflow',
            actual: {
              savedImport,
              afterSave,
              dismissed: job?.dismissed,
              afterDismiss,
              mobileWizardTitle,
              mobileCardOverflow,
              phoneHref,
              cardGalleryCount,
              errors,
            },
            expected: {
              savedImport: true,
              afterSave: 0,
              dismissed: true,
              afterDismiss: 0,
              mobileWizardTitle: 'sky · Add person',
              mobileCardOverflow: false,
              phoneHref: 'tel:+15552345678',
              cardGalleryCount: 2,
              errors: [],
            },
          })
        },
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'People locations: find a city on Google Maps, replace old text, add a city by hand, and link to the place',
    timeout: 60_000,
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-people-location-'))
    try {
      const peopleDir = path.join(root, 'people'),
        orgsDir = path.join(root, 'orgs'),
        placesDir = path.join(root, 'places')
      const write = async (file: string, raw: string) => {
        await mkdir(path.dirname(path.join(root, file)), { recursive: true })
        await writeFile(path.join(root, file), raw)
      }
      await mkdir(orgsDir, { recursive: true })
      await write(
        'places/locations/US/VT.md',
        '---\nname: Vermont\nkind: region\nref: places/US/VT\nlocation:\n  country: US\n  region: VT\n---\n',
      )
      await write(
        'places/locations/US/VT/Burlington.md',
        '---\nname: Burlington\nkind: city\nref: places/US/VT/Burlington\nparent: places/US/VT\n---\n',
      )
      // A profile from before places, its location written as text
      await write(
        'people/2020/sa/Sam-Rivera.md',
        '---\nname: Sam Rivera\nlocation: Burlington, VT, USA\n---\n\n# Sam Rivera\n\n## Background\n',
      )
      const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir], placesDir })
      const now = () => new ZonedDateTime('2026-02-12 09:34', 'America/Chicago')
      let config: MapsConfig = { browserKey: '', mapId: '', searchAvailable: true, configurable: true }
      const app = createTestHttpApp([peopleDir, orgsDir, placesDir], {
        markdownStore: store,
        people: { peopleDir, orgsDir, stateDir: path.join(root, '.state'), now },
        places: {
          placesDir,
          stateDir: path.join(root, '.state'),
          now,
          maps: {
            config: async () => config,
            configure: async () => config,
            search: async () => [
              {
                id: 'sample_city',
                name: 'Winooski',
                address: 'Winooski, VT, USA',
                kind: 'city',
                category: 'visit',
                coordinates: { latitude: 44.49, longitude: -73.19 },
                attributions: [],
              },
              {
                id: 'sample_shop',
                name: 'Winooski Books',
                address: '1 Main Street, Winooski, VT, USA',
                kind: 'venue',
                category: 'shop',
                coordinates: null,
                attributions: [],
              },
            ],
            detail: async () => blankPlace(),
            locate: async (id) => ({
              kind: 'city',
              name: 'Winooski',
              country: 'US',
              region: { code: 'VT', name: 'Vermont' },
              coordinates: { latitude: 44.49, longitude: -73.19 },
              googlePlaceId: id,
              googleMapsUrl: '',
            }),
          },
        },
      })
      await withPeopleServer(t, app, { width: 1280, height: 960 }, async ({ base, page, errors, capture }) => {
        const dialog = page.getByRole('dialog')
        const location = dialog.getByLabel('Location', { exact: true })
        const valueOf = (input = location) => input.inputValue()
        const fileOf = async (name: string) => {
          const entry = store.people
            .getAll()
            .toArray()
            .find(({ doc }) => doc.yaml.name === name)
          return entry ? readFile(entry.path, 'utf8') : ''
        }
        const addPerson = async (tab: Page, name: string) => {
          await tab.goto(`${base}/people`)
          await tab
            .getByRole('button', { name: /Add (your first )?person/ })
            .first()
            .click()
          await tab.getByRole('button', { name: /Enter details manually/ }).click()
          await tab.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
          await tab.getByRole('button', { name: 'More details', exact: true }).click()
        }

        // A city with no record yet, found on Google Maps and saved inside its saved state
        await addPerson(page, 'Riley Voss')
        await location.fill('Winoo')
        await page.getByRole('option', { name: 'Find “Winoo” on Google Maps' }).click()
        const offered = page.getByRole('option', { name: /Winooski/ })
        await offered.first().waitFor()
        const offeredNames = await offered.allTextContents()
        await capture('location-01-google')
        await offered.first().click()
        await page.waitForFunction(
          (input) => (input as HTMLInputElement).value === 'Winooski, VT, USA',
          await location.elementHandle(),
        )
        await dialog.getByRole('button', { name: 'Add person', exact: true }).click()
        await page.getByRole('heading', { name: 'Riley Voss', exact: true }).waitFor()
        const placeLink = page.getByRole('link', { name: 'Winooski, VT, USA', exact: true })
        const riley = {
          href: await placeLink.getAttribute('href'),
          file: (await fileOf('Riley Voss')).includes('\nlocation: places/US/VT/Winooski\n'),
          city: (await readFile(path.join(placesDir, 'locations/US/VT/Winooski.md'), 'utf8')).includes(
            'parent: places/US/VT',
          ),
        }
        await capture('location-02-profile')
        await placeLink.click()
        await page.getByRole('heading', { name: 'Winooski', exact: true }).waitFor()
        const placeUrl = new URL(page.url()).pathname

        // Text from before places: the saved place it names is one click away; typed text is never kept
        await page.goto(`${base}/people/people/2020/sa/Sam-Rivera.md`)
        await page.getByRole('heading', { name: 'Sam Rivera', exact: true }).waitFor()
        const oldText = await page.locator('.sky-people-details').getByText('Burlington, VT, USA').count()
        await page.getByRole('button', { name: 'Edit', exact: true }).click()
        await dialog.getByRole('button', { name: 'More details', exact: true }).click()
        await dialog.getByText('Not linked to a saved place yet.', { exact: true }).waitFor()
        await capture('location-03-old-text')
        await location.fill('Nowhere at all')
        await dialog.getByRole('textbox', { name: 'Name', exact: true }).click()
        const afterTyping = await valueOf()
        await dialog.getByRole('button', { name: 'Use Burlington, VT, USA', exact: true }).click()
        const chosen = await valueOf()
        await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()
        await page.getByRole('link', { name: 'Burlington, VT, USA', exact: true }).waitFor()
        const sam = (await fileOf('Sam Rivera')).includes('\nlocation: places/US/VT/Burlington\n')

        // Without Google Maps, a city is added by hand inside a country that has no record yet
        config = { ...config, searchAvailable: false }
        await addPerson(page, 'Alex Kim')
        await location.fill('Harbor City')
        await page.getByRole('option', { name: 'Add “Harbor City” as a new city…' }).click()
        const where = dialog.getByRole('combobox', { name: 'Where is Harbor City?' })
        await where.fill('Fran')
        await page.getByRole('option', { name: 'France', exact: true }).click()
        await capture('location-04-by-hand')
        await dialog.getByRole('button', { name: 'Add Harbor City', exact: true }).click()
        await page.waitForFunction(
          (input) => (input as HTMLInputElement).value === 'Harbor City, France',
          await location.elementHandle(),
        )
        await page.setViewportSize({ width: 390, height: 844 })
        await location.fill('Burl')
        await page.getByRole('option', { name: /Burlington, VT, USA/ }).waitFor()
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
        await capture('location-05-mobile')
        await page.keyboard.press('Escape')
        await page.setViewportSize({ width: 1280, height: 960 })
        await dialog.getByRole('button', { name: 'Add person', exact: true }).click()
        await page.getByRole('heading', { name: 'Alex Kim', exact: true }).waitFor()
        const alex = (await fileOf('Alex Kim')).includes('\nlocation: places/FR/Harbor-City\n')

        assert({
          given: 'people located through the picker: a city found on Google Maps, old text, and a city added by hand',
          should: 'save each as a place that reads like an address and links to its place page, never as typed text',
          actual: {
            offeredNames,
            riley,
            placeUrl,
            oldText,
            afterTyping,
            chosen,
            sam,
            alex,
            france: (await readFile(path.join(placesDir, 'locations/FR.md'), 'utf8')).includes('name: France'),
            overflow,
            errors,
          },
          expected: {
            offeredNames: ['Winooski, VT, USAAdd city'],
            riley: { href: '/places/US/VT/Winooski', file: true, city: true },
            placeUrl: '/places/US/VT/Winooski',
            oldText: 1,
            afterTyping: 'Burlington, VT, USA',
            chosen: 'Burlington, VT, USA',
            sam: true,
            alex: true,
            france: true,
            overflow: false,
            errors: [],
          },
        })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'People activity unlinks source rel on desktop and phone, retains other fields, and allows retry',
    timeout: 60_000,
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-people-activity-'))
    try {
      const peopleDir = path.join(root, 'people')
      const orgsDir = path.join(root, 'orgs')
      const timeDir = path.join(root, 'time')
      const desktop = 'time/2026/W07/02-12/actions/notes/Atlas.md'
      const phone = 'time/2026/W07/02-11/actions/notes/Widget.md'
      const meeting = 'time/2026/W07/02-10/actions/meetings/Planning.md'
      const message = 'time/2026/W07/02-09/actions/messages/Hello.md'
      const note = (summary: string) =>
        `---\nsummary: ${summary}\nrel: [Jay, projects/Atlas]\ncustom: keep\n---\n\n# Notes\n\nOriginal notes.\n`
      await Promise.all([peopleDir, orgsDir, timeDir].map((dir) => mkdir(dir)))
      for (const [file, raw] of Object.entries({
        'people/Jane-Doe.md': '---\nname: [Jane Doe, Jay]\n---\n',
        [desktop]: note('Atlas planning'),
        [phone]: note('Widget planning'),
        [meeting]: '---\nsummary: Planning meeting\nwho: Jane Doe\n---\n',
        [message]: '---\nsummary: Hello\nrel: [Jane Doe]\nfrom: Jane Doe\n---\n\n# Message\n',
      })) {
        await mkdir(path.dirname(path.join(root, file)), { recursive: true })
        await writeFile(path.join(root, file), raw)
      }
      const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir], timeDirs: [timeDir] })
      const app = createTestHttpApp([peopleDir, orgsDir, timeDir], {
        markdownStore: store,
        people: { peopleDir, orgsDir, stateDir: path.join(root, '.state') },
      })
      await withPeopleServer(t, app, { width: 1280, height: 900 }, async ({ base, page, errors, capture }) => {
        const read = (file: string) => readFile(path.join(root, file), 'utf8')
        await page.goto(`${base}/people/jane-doe`)
        const activity = page.locator('.sky-people-activity')
        const desktopButton = page.getByRole('button', { name: 'Unlink Atlas planning from Jane Doe', exact: true })
        await desktopButton.waitFor()
        assert({
          given: 'activity from rel and who',
          should: 'offer unlink only for the three rel connections',
          actual: [await activity.locator('li').count(), await activity.getByRole('button').count()],
          expected: [4, 3],
        })
        await capture('activity-desktop')
        let release!: () => void
        const pending = new Promise<void>((resolve) => {
          release = resolve
        })
        let started!: () => void
        const saving = new Promise<void>((resolve) => {
          started = resolve
        })
        await page.route('**/people/_api/activity/unlink', async (route) => {
          started()
          await pending
          await route.continue()
        })
        await desktopButton.click()
        await saving
        const disabled = await activity
          .getByRole('button')
          .evaluateAll((buttons) => buttons.every((button) => (button as HTMLButtonElement).disabled))
        release()
        await desktopButton.waitFor({ state: 'detached' })
        await page.unroute('**/people/_api/activity/unlink')
        assert({
          given: 'the desktop unlink button clicked while the save is pending',
          should: 'prevent duplicate writes, remove the row, and update only rel in the source file',
          actual: [disabled, await read(desktop)],
          expected: [
            true,
            '---\nsummary: Atlas planning\nrel:\n  - projects/Atlas\ncustom: keep\n---\n\n# Notes\n\nOriginal notes.\n',
          ],
        })

        await page.setViewportSize({ width: 430, height: 900 })
        const phoneButton = page.getByRole('button', { name: 'Unlink Widget planning from Jane Doe', exact: true })
        await page.route('**/people/_api/activity/unlink', (route) =>
          route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: '{"message":"Please retry unlinking."}',
          }),
        )
        await phoneButton.click()
        await page.getByRole('alert').filter({ hasText: 'Please retry unlinking.' }).waitFor()
        assert({
          given: 'a failed save on the phone',
          should: 'keep the activity and original file available for retry',
          actual: [await phoneButton.isEnabled(), await read(phone)],
          expected: [true, note('Widget planning')],
        })
        await page.unroute('**/people/_api/activity/unlink')
        await capture('activity-phone')
        const bounds = await phoneButton.boundingBox()
        await phoneButton.focus()
        await phoneButton.press('Enter')
        await phoneButton.waitFor({ state: 'detached' })
        const messageButton = page.getByRole('button', { name: 'Unlink Hello from Jane Doe', exact: true })
        await messageButton.click()
        await messageButton.waitFor({ state: 'detached' })
        await page.reload()
        await activity.getByRole('link', { name: 'Hello', exact: true }).waitFor()
        assert({
          given: 'a keyboard retry on the phone and a message linked through both rel and from',
          should: 'fit the action onscreen, persist unlink after reload, and retain the from and who activity',
          actual: [
            Boolean(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 430),
            await activity.getByRole('link').allTextContents(),
            await activity.getByRole('button').count(),
            await read(phone),
            await read(message),
            errors,
          ],
          expected: [
            true,
            ['Planning meeting', 'Hello'],
            0,
            '---\nsummary: Widget planning\nrel:\n  - projects/Atlas\ncustom: keep\n---\n\n# Notes\n\nOriginal notes.\n',
            '---\nsummary: Hello\nrel: []\nfrom: Jane Doe\n---\n\n# Message\n',
            [],
          ],
        })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'People organizations: change jobs, review contacts, undo and save current and past affiliations',
    timeout: 60000,
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-job-change-'))
    try {
      const peopleDir = path.join(root, 'people')
      const orgsDir = path.join(root, 'orgs')
      await Promise.all([mkdir(peopleDir), mkdir(orgsDir)])
      const file = path.join(peopleDir, 'Jane-Doe.md')
      const original =
        '---\nname: Jane Doe\ntitle: Partner\norg: Atlas Law\nemail: [jane@atlaslaw.example, jane@example.com]\nsite: https://www.atlaslaw.example/jane\n---\n\n# Jane Doe\n\nKeep these notes.\n'
      await writeFile(file, original)
      await writeFile(
        path.join(orgsDir, 'Cedar-Legal.md'),
        '---\nname: Cedar Legal\nalt: Cedar Counsel\nsite: https://www.cedar.example\n---\n',
      )
      await writeFile(
        path.join(orgsDir, 'Cedar-Foundation.md'),
        '---\nname: Cedar Foundation\nsite: https://cedarfoundation.example\n---\n',
      )
      const research = Promise.withResolvers<void>()
      let failFirstLookup = true
      const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir] })
      const app = createTestHttpApp([peopleDir, orgsDir], {
        markdownStore: store,
        people: {
          peopleDir,
          orgsDir,
          stateDir: path.join(root, '.state'),
          draftOrganization: async ({ name }) => {
            await research.promise
            if (name === 'Example Council' && failFirstLookup) {
              failFirstLookup = false
              throw new Error('Lookup unavailable')
            }
            return { name, sector: 'research', subcategory: 'labs', kind: 'company' }
          },
        },
      })
      await withPeopleServer(t, app, { width: 1280, height: 960 }, async ({ base, page, errors, capture }) => {
        const dialog = page.getByRole('dialog')
        const button = (name: string) => dialog.getByRole('button', { name, exact: true })
        const edit = page.getByRole('button', { name: 'Edit', exact: true })
        const input = dialog.getByRole('combobox', { name: 'Search organizations' })
        const names = (status: string) =>
          dialog
            .getByRole('group', { name: status + ' organizations', exact: true })
            .locator('strong')
            .allTextContents()
        const save = button('Save changes')
        await page.goto(base + '/people/jane-doe')
        await edit.click()
        await button('Change job').waitFor()
        await dialog.getByText('Creates an organization when you save').waitFor()
        await capture('job-01-edit')
        await button('Change job').click()
        await input.waitFor()
        assert({
          given: 'a new search on an existing person',
          should: 'show no suggestions until typing, block saving midway and name the task in the title',
          actual: [
            await page.getByRole('option').count(),
            await input.getAttribute('list'),
            await save.isDisabled(),
            await page.title(),
          ],
          expected: [0, null, true, 'sky · Change job for Jane Doe'],
        })
        await input.fill('Not selected')
        await input.press('Tab')
        await button('Cancel search').click()
        await button('Change job').click()
        await input.fill('Ced')
        await page.getByRole('option', { name: /Cedar Legal/ }).waitFor()
        await capture('job-02-search')
        await input.press('Escape')
        await button('Change job').click()
        await input.fill('Cedar Counsel')
        await page.getByRole('option', { name: /Cedar Legal/ }).waitFor()
        await input.press('Enter')
        await button('Review').waitFor()
        await capture('job-03-review')
        assert({
          given: 'a keyboard choice by alias after cancelling two searches',
          should: 'move the old organization in the draft with no changes to the notebook yet',
          actual: [
            await names('Current'),
            await names('Past'),
            await page.title(),
            await readFile(file, 'utf8'),
            store.orgs.size,
          ],
          expected: [['Cedar Legal'], ['Atlas Law'], 'sky · Edit Jane Doe', original, 2],
        })
        await button('Review').click()
        const personal = dialog.getByRole('textbox', { name: 'Personal email', exact: true })
        const email = dialog.getByRole('textbox', { name: 'Work email', exact: true })
        await dialog.getByText('https://www.atlaslaw.example/jane', { exact: true }).waitFor()
        await capture('job-03b-contact-fields')
        await email.fill('jane@cedar.example')
        await email.press('Enter')
        await button('Undo').click()
        assert({
          given: 'an undo during contact review',
          should: 'close the review and leave the new email in the draft',
          actual: [
            await dialog.getByText('https://www.atlaslaw.example/jane', { exact: true }).count(),
            await personal.inputValue(),
            await email.inputValue(),
          ],
          expected: [0, 'jane@atlaslaw.example', 'jane@cedar.example'],
        })
        await button('Move to past').click()
        await button('Review').click()
        await button('Keep details').click()
        await button('Make current').click()
        assert({
          given: 'undo and the two one-way moves',
          should: 'keep contact edits and return to a single current organization',
          actual: [await names('Current'), await names('Past'), await email.inputValue()],
          expected: [['Atlas Law'], [], 'jane@cedar.example'],
        })
        await page.setViewportSize({ width: 390, height: 844 })
        await button('Change job').click()
        await input.fill('ced')
        await page.getByRole('option', { name: /Cedar Legal/ }).waitFor()
        await capture('job-04-phone-search')
        await page.getByRole('option', { name: /Cedar Legal/ }).click()
        await button('Add current organization').click()
        await input.fill('Example Council')
        await page.getByRole('option', { name: 'Create “Example Council”' }).click()
        await capture('job-05-phone')
        const overflow = await dialog
          .locator('.sky-people-dialog-body')
          .evaluate((el) => el.scrollWidth > el.clientWidth)
        const countBeforeSave = store.orgs.size
        await save.click()
        await dialog.waitFor({ state: 'hidden' })
        await page.getByText('Looking up Example Council and Atlas Law…').waitFor()
        const savedBeforeResearch = await readFile(file, 'utf8')
        assert({
          given: 'the organization lookups are still waiting',
          should: 'close the editor with both affiliations saved and the person visible',
          actual: [
            await page.title(),
            store.orgs.size,
            savedBeforeResearch.includes('Example Council'),
            savedBeforeResearch.includes('Atlas Law'),
          ],
          expected: ['sky · Jane Doe', 2, true, true],
        })
        await capture('job-07-looking-up')
        await page.reload()
        await page.getByText('Looking up Example Council and Atlas Law…').waitFor()
        research.resolve()
        const retry = page.getByRole('button', { name: 'Retry lookup for Example Council' })
        await retry.waitFor()
        await page.getByRole('link', { name: 'Atlas Law', exact: true }).waitFor()
        await capture('job-08-retry')
        await retry.click()
        const details = page.getByRole('complementary', { name: 'Profile details' })
        await details.getByRole('link', { name: 'Example Council', exact: true }).waitFor()
        assert({
          given: 'one failed organization lookup retried from the profile',
          should: 'update the links in place without changing the person file',
          actual: [await retry.count(), (await readFile(file, 'utf8')) === savedBeforeResearch],
          expected: [0, true],
        })
        await edit.click()
        await button('Add past organization').waitFor()
        const body = await readFile(file, 'utf8')
        assert({
          given: 'a phone save with a second affiliation and new work email followed by reload',
          should:
            'file the two unlinked organizations, migrate the legacy employer and keep previous email addresses and notes',
          actual: [
            overflow,
            countBeforeSave,
            store.orgs.size,
            await names('Current'),
            await names('Past'),
            body.includes('\norg: '),
            body.includes('jane@atlaslaw.example'),
            body.includes('jane@example.com'),
            body.includes('jane@cedar.example'),
            body.endsWith('Keep these notes.\n'),
            errors,
          ],
          expected: [false, 2, 4, ['Cedar Legal', 'Example Council'], ['Atlas Law'], false, true, true, true, true, []],
        })

        await button('Cancel').click()
        await page.goto(base + '/people')
        await page.getByRole('button', { name: /Add person/ }).click()
        await dialog.getByRole('button', { name: /Enter details manually/ }).click()
        await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Sam Rivera')
        await capture('job-06-empty')
        const tags = dialog.getByRole('combobox', { name: 'Tags', exact: true })
        await tags.fill('Advisors')
        await tags.press('Enter')
        await button('Add past organization').click()
        await input.fill('Atlas')
        await page.getByRole('option', { name: /Atlas Law/ }).click()
        await button('Add current organization').click()
        await input.fill('Atlas')
        await page.getByRole('option', { name: /Move to current/ }).click()
        const moved = [await names('Current'), await names('Past')]
        await button('More actions for Atlas Law').click()
        await page.getByRole('menuitem', { name: 'Remove from profile' }).click()
        const removed = [await names('Current'), await names('Past')]
        await button('Undo').click()
        await button('Undo').click()
        await button('Add person').click()
        await page.getByRole('heading', { name: 'Sam Rivera', exact: true }).waitFor()
        assert({
          given: 'a new person with only a past employer, promoted and removed before both actions were undone',
          should: 'save the past affiliation and leave its organization record intact',
          actual: [
            moved,
            removed,
            await page.locator('.sky-people-details section li').allTextContents(),
            await page.locator('.sky-people-inline-orgs').count(),
            await page.locator('.sky-people-tags span').allTextContents(),
            store.orgs.size,
            errors,
          ],
          expected: [[['Atlas Law'], []], [[], []], ['Atlas Law'], 0, ['Advisors'], 4, []],
        })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'People contacts: edit addresses and profile tags in place, cancel or save, and reload',
    timeout: 60_000,
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-people-contacts-'))
    try {
      const peopleDir = path.join(root, 'people')
      const orgsDir = path.join(root, 'orgs')
      await Promise.all([mkdir(peopleDir), mkdir(orgsDir)])
      const file = path.join(peopleDir, 'Jane-Doe.md')
      const original =
        '---\nname: Jane Doe\ntitle: Researcher\nemail:\n  business: [work@atlas.example, team@atlas.example]\n  personal: home@example.com\n  assistant: office@example.com\ntags: Circle/Research; Book club; Music\n---\n\n# Jane Doe\n\nKeep this note.\n'
      await writeFile(file, original)
      const other = path.join(peopleDir, 'Sam-Rivera.md')
      const otherText = '---\nname: Sam Rivera\ntags: Circle/Research; Outdoors/Hiking\n---\n'
      await writeFile(other, otherText)
      const store = await MarkdownStore.build({ peopleDirs: [peopleDir], orgDirs: [orgsDir] })
      const app = createTestHttpApp([peopleDir, orgsDir], {
        markdownStore: store,
        people: { peopleDir, orgsDir, stateDir: path.join(root, '.state') },
      })
      await withPeopleServer(t, app, { width: 1280, height: 960 }, async ({ base, page, errors, capture }) => {
        const dialog = page.getByRole('dialog')
        const button = (name: string) => dialog.getByRole('button', { name, exact: true })
        const field = (name: string) => dialog.getByRole('textbox', { name, exact: true })
        const edit = page.getByRole('button', { name: 'Edit', exact: true })
        const save = button('Save changes')
        const work = field('Work email')
        const personal = field('Personal email')
        const tags = dialog.getByRole('combobox', { name: 'Tags', exact: true })
        await page.goto(base + '/people/jane-doe')
        await edit.click()
        await personal.waitFor()
        await capture('contacts-01-existing')
        await work.fill('draft@example.com')
        await button('Remove tag Music').click()
        await button('Cancel').click()
        await button('Discard').click()
        await dialog.waitFor({ state: 'hidden' })
        await edit.click()
        assert({
          given: 'a discarded edit',
          should: 'show the original addresses and tags without opening more details',
          actual: [
            await work.inputValue(),
            await personal.inputValue(),
            await button('Edit tag Music').count(),
            await readFile(file, 'utf8'),
          ],
          expected: ['work@atlas.example', 'home@example.com', 1, original],
        })
        await work.fill('jane@cedar.example')
        await personal.fill('jane@incomplete')
        await save.click()
        assert({
          given: 'a personal email with an incomplete domain',
          should: 'focus the address that needs fixing and leave the draft and file intact',
          actual: [
            await personal.evaluate((input) => input.matches(':focus:invalid')),
            await work.inputValue(),
            await readFile(file, 'utf8'),
          ],
          expected: [true, 'jane@cedar.example', original],
        })
        await personal.fill('jane@example.com')
        await button('Remove team@atlas.example').click()
        await button('Add another work email').click()
        await field('Work email 2').fill('office@cedar.example')
        await button('Edit tag Book club').click()
        await field('Edit tag Book club').fill('Do not keep')
        await field('Edit tag Book club').press('Escape')
        await button('Edit tag Circle/Research').click()
        await field('Edit tag Circle/Research').fill('Circle/Advisors')
        await field('Edit tag Circle/Research').press('Enter')
        await button('Remove tag Music').click()
        await tags.fill('Outdoors')
        const option = page.getByRole('option', { name: 'Outdoors/Hiking' })
        await option.waitFor({ timeout: 5000 })
        await capture('contacts-02-tags')
        await option.click()
        await tags.fill('Mentors')
        await save.click()
        await dialog.waitFor({ state: 'hidden', timeout: 5000 })
        await page.reload()
        await edit.click()
        const body = await readFile(file, 'utf8')
        assert({
          given:
            'replacement emails, a removed and added address, edited and suggested tags, and a final tag typed before Save',
          should: 'keep the new values in order and leave unrelated metadata, notes and other profiles alone',
          actual: [
            await work.inputValue(),
            await field('Work email 2').inputValue(),
            await personal.inputValue(),
            await dialog.getByRole('button', { name: /^Edit tag / }).allTextContents(),
            body.includes('assistant: office@example.com'),
            body.endsWith('Keep this note.\n'),
            await readFile(other, 'utf8'),
          ],
          expected: [
            'jane@cedar.example',
            'office@cedar.example',
            'jane@example.com',
            ['Circle/Advisors', 'Book club', 'Outdoors/Hiking', 'Mentors'],
            true,
            true,
            otherText,
          ],
        })
        await page.setViewportSize({ width: 390, height: 844 })
        await button('Edit tag Mentors').click()
        await field('Edit tag Mentors').fill('Mentors/Local')
        await capture('contacts-03-phone')
        const overflow = await dialog
          .locator('.sky-people-dialog-body')
          .evaluate((el) => el.scrollWidth > el.clientWidth)
        await save.click()
        await dialog.waitFor({ state: 'hidden', timeout: 5000 })
        assert({
          given: 'an inline tag edit on a phone',
          should: 'save on the first click without horizontal overflow or browser errors',
          actual: [await page.locator('.sky-people-tags span').allTextContents(), overflow, errors],
          expected: [['Circle/Advisors', 'Book club', 'Outdoors/Hiking', 'Mentors/Local'], false, []],
        })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
