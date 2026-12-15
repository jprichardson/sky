// The front matter as an identity line under the title and a rail beside the document: typed
// rows in both views, chips with completion from the notebook, what links here, the outline, the
// raw YAML behind a switch, people & link actions, responsive phone layout, and the attachments dialog.

import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { newPersonMarkdown } from '#commands/all/person/lib/create.ts'
import { exists } from '#shared/fs/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  maybeScreenshot,
  modShortcut,
  openEditor,
  placeCaret,
  readMarkdownFromDisk,
  ROOT,
  runWysiwygE2e,
  waitForAutosave,
  waitForSaveResponse,
  waitForSettle,
} from './httpWysiwygE2eTestHelpers.ts'

const FRONT = `---
when: 2026-08-05 10:15 - 11:25
who: Jane Doe
medium: meeting
tags: atlas; planning
rel:
  - Jane Doe
attachments:
  - { file: "report.pdf" }
---
`
const DOC = `${FRONT}\n# Atlas sync\n\nHello\n\n## Decisions\n\nLaunch in September.\n`
const DAY = new PlainDate('2026-08-05')
const DAY_DOC = path.posix.join('time', dayDir(DAY), 'meeting_atlas-sync.md')
const DAY2 = new PlainDate('2026-08-07')
const DAY2_DOC = path.posix.join('time', dayDir(DAY2), 'meeting_atlas-sync.md')
const PEOPLE = {
  'people/Jane-Doe.md': '---\nname: Jane Doe\norg: Acme\ntitle: Head of Ops\n---\n\nRuns operations.\n',
  'people/Jamal-Reyes.md':
    '---\nname: Jamal Reyes\norg: Atlas\ntitle: Head of Product Partnerships and Customer Strategy\n---\n',
}

test(
  {
    name: 'rail — read/edit layout, outline, chip completion, editor↔identity sync, properties/YAML editing, and shared undo',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DOC,
        tempPrefix: 'wysiwyg-rail-core-',
        files: PEOPLE,
        store: true,
      },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.waitForSelector('.sky-identity[data-readonly]')
        await page.waitForSelector('.sky-identity .sky-prop[data-key="who"] a.sky-prop-chip.link')
        await page.waitForSelector('.sky-rail .sky-rail-sec[data-section="outline"] li')

        const readIdentity = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-identity .sky-prop')].map((row) => row.getAttribute('data-key')),
        )
        const readSections = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-rail .sky-rail-sec')].map((section) =>
            section.getAttribute('data-section'),
          ),
        )
        const readRailRows = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-rail .sky-prop')].map((row) => row.getAttribute('data-key')),
        )
        const whoHref = await page.getAttribute('.sky-identity .sky-prop[data-key="who"] a.sky-prop-chip.link', 'href')
        const fileHref = await page.getAttribute(
          '.sky-rail .sky-prop[data-key="attachments"] a.sky-prop-chip.file',
          'href',
        )
        const whenHint = await page.textContent('.sky-identity .sky-prop[data-key="when"] .sky-prop-hint')
        const outline = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-rail .sky-outline li')].map((li) => [
            li.className,
            li.textContent?.trim(),
          ]),
        )
        const inlinePanel = await page.evaluate(
          () => document.querySelector('.sky-props, details.sky-doc-meta') !== null,
        )
        await page.click('.sky-rail .sky-props-faces button[data-face="yaml"]')
        const readYaml = await page.textContent('.sky-rail pre.sky-props-yaml')
        await page.click('.sky-rail .sky-props-faces button[data-face="properties"]')

        // Enter Edit mode: chip completion, ArrowUp into identity line, and single-step shared undo.
        await page.getByRole('button', { name: 'Edit', exact: true }).click()
        await page.waitForSelector(ROOT)
        await page.waitForSelector('.sky-identity:not([data-readonly])')
        const hiddenFrontmatter = await page.evaluate(
          () => document.querySelector('.sky-wysiwyg pre.frontmatter') === null,
        )
        await page.click('.sky-identity .sky-prop[data-key="who"] input')
        await page.keyboard.type('jam')
        await page.getByRole('option', { name: /Jamal Reyes/ }).waitFor()
        const optionHeight = await page.evaluate(
          () => document.querySelector('[role="option"]')?.getBoundingClientRect().height ?? 0,
        )
        await page.keyboard.press('Enter')
        await waitForAutosave(page)
        const withPerson = await readMarkdownFromDisk(file)

        await page.click('.sky-rail .sky-prop[data-key="tags"] input')
        await page.keyboard.type('q3')
        await page.keyboard.press('Enter')
        await waitForAutosave(page)
        const withTag = await readMarkdownFromDisk(file)

        await placeCaret(page, '.sky-wysiwyg h1', 0)
        await page.keyboard.press('ArrowUp')
        const upIntoIdentity = await page.evaluate(() => document.activeElement?.closest('.sky-identity') !== null)
        await placeCaret(page, '.sky-wysiwyg h1', 0)
        await page.keyboard.press('Backspace')
        await page.keyboard.press(modShortcut('z'))
        await waitForSettle(page)
        await waitForAutosave(page)
        const afterUndo = await readMarkdownFromDisk(file)

        // Add property from rail -> fill on identity line, remove key, edit YAML face.
        await page.click('.sky-rail .sky-props-add input')
        await page.keyboard.type('where')
        await page.keyboard.press('Enter')
        await page.waitForSelector('.sky-identity .sky-prop[data-key="where"] input')
        await page.keyboard.type('Lisbon')
        await page.keyboard.press('Enter')
        await waitForAutosave(page)
        const afterAddKey = await readMarkdownFromDisk(file)

        await page.click('.sky-identity button[aria-label="Remove medium"]')
        await waitForAutosave(page)
        const afterRemoveKey = await readMarkdownFromDisk(file)

        await page.click('.sky-rail .sky-props-faces button[data-face="yaml"]')
        const yamlArea = page.locator('.sky-rail .sky-props-yaml-input textarea')
        await yamlArea.fill(`${await yamlArea.inputValue()}\nsummary: Quick sync`)
        await page.click('.sky-rail .sky-props-faces button[data-face="properties"]')
        await waitForAutosave(page)
        const afterYamlEdit = await readMarkdownFromDisk(file)
        const summaryHome = await page.evaluate(
          () => document.querySelector('.sky-identity-below .sky-prop[data-key="summary"]') !== null,
        )

        const withJamal = DOC.replace('who: Jane Doe', 'who: Jane Doe, Jamal Reyes')
        const withWhere = withJamal.replace(
          '  - { file: "report.pdf" }\n',
          '  - { file: "report.pdf" }\nwhere: Lisbon\n',
        )
        assert({
          given: 'a capture opened to read and edited across identity, rail, YAML face, and the shared undo stack',
          should:
            'render identity/rail/outline/YAML, complete chips, sync Up into identity, undo the tag, and add/remove/edit YAML properties',
          actual: {
            read: [
              readIdentity,
              readSections,
              readRailRows,
              whoHref,
              fileHref,
              whenHint,
              outline,
              inlinePanel,
              readYaml?.includes('who: Jane Doe'),
            ],
            sync: [hiddenFrontmatter, optionHeight <= 64, upIntoIdentity, withPerson, withTag, afterUndo],
            properties: [afterAddKey, afterRemoveKey, afterYamlEdit, summaryHome],
            errors,
          },
          expected: {
            read: [
              ['when', 'who', 'medium'],
              ['tags', 'links', 'files', 'outline', 'document'],
              ['tags', 'rel', 'attachments', 'path'],
              '/explorer/people/Jane-Doe.md',
              '/docs/_api/file/notes/report.pdf',
              'Wed · 1 h 10 min',
              [
                ['l1 on', 'Atlas sync'],
                ['l2', 'Decisions'],
              ],
              false,
              true,
            ],
            sync: [
              true,
              true,
              true,
              withJamal,
              withJamal.replace('tags: atlas; planning', 'tags: atlas; planning; q3'),
              withJamal,
            ],
            properties: [
              withWhere,
              withWhere.replace('medium: meeting\n', ''),
              withWhere
                .replace('medium: meeting\n', '')
                .replace('where: Lisbon\n', 'where: Lisbon\nsummary: Quick sync\n'),
              true,
            ],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'rail — first tag on a plain day file, browser back/forward tab titles, and narrow/phone responsive rail overlay',
    timeout: 45000,
  },
  async (t) => {
    const plainMarkdown = '# Sample day\n\nReview the Atlas plan.\n'
    const dayPath = path.posix.join('time', dayDir(DAY), 'day.md')
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: plainMarkdown,
        tempPrefix: 'wysiwyg-rail-nav-phone-',
        file: dayPath,
        files: { ...PEOPLE, 'notes/preview.md': DOC },
        store: true,
      },
      async ({ page, origin, file, relativePath, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })
        await openEditor(page, origin, relativePath)
        const tags = page.locator('.sky-rail [data-section="tags"]')
        const input = tags.getByLabel('Tags', { exact: true })
        await input.fill('Planning', { timeout: 5000 })
        let keptFocus = false
        await waitForSaveResponse(page, `/docs/_api/content/${relativePath}`, async () => {
          await input.press('Enter')
          keptFocus = await input.evaluate((field) => document.activeElement === field)
        })
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        const tag = tags.getByText('Planning', { exact: true })
        await tag.waitFor()
        const savedPlain = await readMarkdownFromDisk(file)
        const initialTitle = await page.title()

        const directory = path.posix.dirname(relativePath)
        const folderTitle = `sky · ${path.posix.basename(directory).replaceAll('-', ' ')}`
        const listing = page.locator('.sky-dir').getByRole('link', { name: 'day', exact: true })
        await page.locator(`.sky-crumb[href="/explorer/${directory}"]`).click()
        await listing.waitFor()
        const directoryTitle = await page.title()
        await page.goBack()
        await tag.waitFor()
        const backTitle = await page.title()
        await page.goForward()
        await listing.waitFor()
        const forwardTitle = await page.title()

        // Responsive narrow (1000px) and phone (390px) overlay & stacked identity fields.
        await page.setViewportSize({ width: 1000, height: 800 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.waitForSelector('.sky-identity[data-readonly]')
        const hiddenAtFirst = await page.evaluate(() => document.querySelector('.sky-rail') === null)
        await page.getByRole('button', { name: 'Show details', exact: true }).click()
        await page.waitForSelector('.sky-rail')
        const overlay = await page.evaluate(() => {
          const rail = document.querySelector('.sky-rail')!
          const box = rail.getBoundingClientRect()
          return getComputedStyle(rail).position === 'absolute' && box.right <= document.documentElement.clientWidth
        })
        await page.keyboard.press('Escape')
        await page.waitForSelector('.sky-rail', { state: 'detached' })

        await page.setViewportSize({ width: 390, height: 844 })
        await page.getByRole('button', { name: 'Show details', exact: true }).click()
        await page.waitForSelector('.sky-rail')
        const phoneRead = await page.evaluate(() => {
          const root = document.documentElement
          const rail = document.querySelector('.sky-rail')!.getBoundingClientRect()
          return {
            overflow: root.scrollWidth > root.clientWidth,
            railFits: rail.left >= 0 && rail.right <= root.clientWidth,
          }
        })
        await page.getByRole('button', { name: 'Hide details', exact: true }).click()
        await page.waitForSelector('.sky-rail', { state: 'detached' })
        await openEditor(page, origin, 'notes/preview.md')
        const phoneEdit = await page.evaluate(() => {
          const root = document.documentElement
          const key = document
            .querySelector('.sky-identity .sky-prop[data-key="who"] .sky-prop-key')
            ?.getBoundingClientRect()
          const value = document
            .querySelector('.sky-identity .sky-prop[data-key="who"] .sky-prop-value')
            ?.getBoundingClientRect()
          return {
            overflow: root.scrollWidth > root.clientWidth,
            stacked: key !== undefined && value !== undefined && value.top >= key.top + key.height - 1,
          }
        })

        assert({
          given: 'a plain day file tagged and navigated with back/forward, plus narrow and phone viewports',
          should:
            'create frontmatter keeping focus, keep tab titles synced across history, overlay the rail on narrow screens, and stack phone identity rows without horizontal overflow',
          actual: {
            firstTag: [savedPlain, keptFocus, initialTitle],
            history: [directoryTitle, backTitle, forwardTitle],
            responsive: [hiddenAtFirst, overlay, phoneRead, phoneEdit],
            errors,
          },
          expected: {
            firstTag: [`---\ntags: Planning\n---\n\n${plainMarkdown}`, true, 'sky · day'],
            history: [folderTitle, 'sky · day', folderTitle],
            responsive: [true, true, { overflow: false, railFits: true }, { overflow: false, stacked: true }],
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'rail — Slack channel links, did-you-mean suggestions, and one-press Add to People (reading, editing, and 503 retry)',
    timeout: 45000,
  },
  async (t) => {
    const channelHref = 'https://atlas.enterprise.slack.com/archives/C12345678'
    const messageHref = `${channelHref}/p1739447467000000?thread_ts=1739447400.000000&cid=C12345678`
    const slackDoc = `---\nfrom: Jane Doe\nto: ["#atlas-planning", Sam Rivera]\nmedium: Slack\nlink: ${messageHref}\nsummary: Atlas planning\n---\n\n# Atlas planning\n`
    const meantDoc = DOC.replace('who: Jane Doe', 'who: Jamal, Priya Nair\nfrom: Jnae Doe')
    const addPersonDoc = DOC.replace('who: Jane Doe', 'who: Jane Doe, Priya Nair, Sam Rivera, sam@example.com')

    await runWysiwygE2e(
      t,
      {
        initialMarkdown: slackDoc,
        tempPrefix: 'wysiwyg-rail-people-',
        files: {
          ...PEOPLE,
          'notes/meant.md': meantDoc,
          'notes/add-person.md': addPersonDoc,
        },
        store: true,
        people: true,
        now: new ZonedDateTime('2026-08-05 12:00', 'America/Chicago'),
      },
      async ({ page, origin, file, errors }) => {
        const notebook = path.dirname(path.dirname(file))
        const notesDir = path.dirname(file)
        const shot = (name: string) =>
          maybeScreenshot(page, `${name}.png`, { envVar: 'SKY_EXPLORER_SCREENSHOTS', animations: 'disabled' })
        await page.setViewportSize({ width: 1400, height: 900 })

        // 1. Slack recipients open channel in new tab (click reading, Enter editing) and only names resolve/offer Add.
        const resolvedNames: string[] = []
        await page.route('**/docs/_api/resolve', (route) => {
          resolvedNames.push(...(route.request().postDataJSON() as { names: string[] }).names)
          return route.continue()
        })
        await page.context().route(channelHref, (route) => route.fulfill({ body: 'Atlas channel' }))
        await page.goto(`${origin}/explorer/notes/preview.md`)
        const to = page.locator('.sky-identity [data-key="to"]')
        const channel = to.getByRole('link', { name: '#atlas-planning', exact: true })
        const recipientAdd = to.getByRole('button', { name: 'Add Sam Rivera to People', exact: true })
        await recipientAdd.waitFor()
        const slackTitle = await page.title()
        const slackOfferedRead = await to.locator('.sky-prop-chip-add').count()
        const slackFrom = await page.locator('.sky-identity [data-key="from"]').getByRole('link').getAttribute('href')
        const slackMessageLink = await page.locator('.sky-identity [data-key="link"] a').getAttribute('href')
        const openChannel = async (activate: () => Promise<void>) => {
          const popup = page.waitForEvent('popup')
          await activate()
          const opened = await popup
          await opened.waitForURL(channelHref)
          await opened.close()
        }
        await openChannel(() => channel.click())
        await page.getByRole('button', { name: 'Edit', exact: true }).click()
        await page.locator('.sky-identity:not([data-readonly])').waitFor()
        await recipientAdd.waitFor()
        await openChannel(() => channel.press('Enter'))
        const slackOfferedEdit = await to.locator('.sky-prop-chip-add').count()
        const slackSaved = await readMarkdownFromDisk(file)
        await page.unroute('**/docs/_api/resolve')

        // 2. Did-you-mean suggestions accept picks while reading and editing.
        const who = '.sky-identity .sky-prop[data-key="who"]'
        const from = '.sky-identity .sky-prop[data-key="from"]'
        const meantLines = () =>
          page.locator('.sky-identity .sky-prop-meant').evaluateAll((ps) => ps.map((p) => p.textContent))
        await page.goto(`${origin}/explorer/notes/meant.md`)
        await page.locator(`${from} .sky-prop-meant`).waitFor()
        await page.locator(`${who} .sky-prop-meant`).waitFor()
        const meantReading = {
          lines: await meantLines(),
          added: await page
            .locator(`${who} .sky-prop-chip-add`)
            .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label'))),
        }
        await shot('did-you-mean-reading')
        await waitForSaveResponse(page, '/docs/_api/content/', () =>
          page.getByRole('button', { name: 'Change Jamal to Jamal Reyes', exact: true }).click(),
        )
        await page.locator(`${who} a.sky-prop-chip.link`, { hasText: 'Jamal Reyes' }).waitFor()
        const meantTaken = {
          href: await page.locator(`${who} a.sky-prop-chip.link`, { hasText: 'Jamal Reyes' }).getAttribute('href'),
          lines: await meantLines(),
          doc: await readMarkdownFromDisk(path.join(notesDir, 'meant.md')),
        }
        await openEditor(page, origin, 'notes/meant.md')
        await page.waitForSelector('.sky-identity:not([data-readonly])')
        await page.locator(`${from} .sky-prop-meant`).waitFor()
        await page.getByRole('button', { name: 'Change Jnae Doe to Jane Doe', exact: true }).click()
        await page.locator(`${from} .mantine-Pill-root`, { hasText: 'Jane Doe' }).waitFor()
        await waitForAutosave(page)
        const meantEditingLines = await meantLines()
        const meantFinalDoc = await readMarkdownFromDisk(path.join(notesDir, 'meant.md'))
        const errorsBefore503 = [...errors]

        // 3. Add to People while reading and while editing (with 503 error recovery).
        await page.goto(`${origin}/explorer/notes/add-person.md`)
        await page.waitForSelector(`${who} .sky-prop-chip.new`)
        const offeredAdds = await page
          .locator(`${who} .sky-prop-chip-add`)
          .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
        await shot('add-person-reading')
        await waitForSaveResponse(
          page,
          (url) => url.endsWith('/people/_api/profile'),
          () => page.getByRole('button', { name: 'Add Priya Nair to People', exact: true }).click(),
          { method: 'POST' },
        )
        await page.locator(`${who} a.sky-prop-chip.link`, { hasText: 'Priya Nair' }).waitFor()
        const addedReading = {
          href: await page.locator(`${who} a.sky-prop-chip.link`, { hasText: 'Priya Nair' }).getAttribute('href'),
          stillOffered: await page.locator(`${who} .sky-prop-chip-add`).count(),
          file: await readMarkdownFromDisk(path.join(notebook, 'people/2026/pr/Priya-Nair.md')),
        }

        await openEditor(page, origin, 'notes/add-person.md')
        await page.waitForSelector('.sky-identity:not([data-readonly])')
        const pill = page.locator(`${who} .mantine-Pill-root`, { hasText: 'Sam Rivera' })
        await pill.locator('.sky-prop-chip-add').waitFor()
        const pillMarks = () =>
          page
            .locator(`${who} .mantine-Pill-root`)
            .evaluateAll((pills) => pills.map((p) => p.textContent?.replace('Add', '').trim()))
        const marksBefore = await pillMarks()
        await page.route('**/people/_api/profile', (route) =>
          route.fulfill({ status: 503, json: { message: 'Your notebook is still loading. Try again in a moment.' } }),
        )
        await page.getByRole('button', { name: 'Add Sam Rivera to People', exact: true }).click()
        const refusedMessage = await page.locator(`${who} .sky-prop-problem`).textContent()
        await shot('add-person-editing-refused')
        await page.unroute('**/people/_api/profile')
        await waitForSaveResponse(
          page,
          (url) => url.endsWith('/people/_api/profile'),
          () => page.getByRole('button', { name: 'Add Sam Rivera to People', exact: true }).click(),
          { method: 'POST' },
        )
        await pill.locator('.sky-prop-chip-add').waitFor({ state: 'detached' })
        await waitForAutosave(page)

        assert({
          given:
            'Slack channel chips, misspelled/partial names with suggestions, and unknown people added reading and editing',
          should:
            'open Slack channels in a tab, accept did-you-mean suggestions, create person profiles with 503 retry recovery, and leave the add-person document unchanged',
          actual: {
            slack: {
              title: slackTitle,
              from: slackFrom,
              messageLink: slackMessageLink,
              addActions: [slackOfferedRead, slackOfferedEdit],
              resolvedNames: [...new Set(resolvedNames)].toSorted(),
              markdown: slackSaved,
            },
            meant: {
              reading: meantReading,
              taken: meantTaken,
              editing: meantEditingLines,
              doc: meantFinalDoc,
            },
            addPerson: {
              offered: offeredAdds,
              reading: addedReading,
              before: marksBefore,
              refused: refusedMessage,
              problems: await page.locator(`${who} .sky-prop-problem`).count(),
              after: await pillMarks(),
              sam: await readMarkdownFromDisk(path.join(notebook, 'people/2026/sa/Sam-Rivera.md')),
              doc: await readMarkdownFromDisk(path.join(notesDir, 'add-person.md')),
            },
            errorsBefore503,
            errors,
          },
          expected: {
            slack: {
              title: 'sky · Atlas planning',
              from: '/explorer/people/Jane-Doe.md',
              messageLink: messageHref,
              addActions: [1, 1],
              resolvedNames: ['Jane Doe', 'Sam Rivera'],
              markdown: slackDoc,
            },
            meant: {
              reading: {
                lines: ['Jamal: did you mean Jamal Reyes (Atlas)?', 'Did you mean Jane Doe (Acme)?'],
                added: ['Add Jamal to People', 'Add Priya Nair to People'],
              },
              taken: {
                href: '/explorer/people/Jamal-Reyes.md',
                lines: ['Did you mean Jane Doe (Acme)?'],
                doc: meantDoc.replace('who: Jamal,', 'who: Jamal Reyes,'),
              },
              editing: [],
              doc: meantDoc.replace('who: Jamal,', 'who: Jamal Reyes,').replace('from: Jnae Doe', 'from: Jane Doe'),
            },
            addPerson: {
              offered: ['Add Priya Nair to People', 'Add Sam Rivera to People'],
              reading: {
                href: '/explorer/people/2026/pr/Priya-Nair.md',
                stillOffered: 1,
                file: newPersonMarkdown({ name: 'Priya Nair', met: '2026-08-05', created: '2026-08-05' }),
              },
              before: ['◉Jane Doe', '◉Priya Nair', '?Sam Rivera', '?sam@example.com'],
              refused: 'Sam Rivera was not added. Your notebook is still loading. Try again in a moment.',
              problems: 0,
              after: ['◉Jane Doe', '◉Priya Nair', '◉Sam Rivera', '?sam@example.com'],
              sam: newPersonMarkdown({ name: 'Sam Rivera', met: '2026-08-05', created: '2026-08-05' }),
              doc: addPersonDoc,
            },
            errorsBefore503: [],
            errors: [
              'console: Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
            ],
          },
        })
      },
    )
  },
)

test(
  { name: 'rail — Links picker filters open projects and saves working project links', timeout: 40000 },
  async (t) => {
    const projectPath = 'projects/open/Widget-V2/_project/overview.md'
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DOC,
        tempPrefix: 'wysiwyg-rail-links-',
        files: {
          ...PEOPLE,
          [projectPath]: '---\nname: Team Survey\nstatus: open\n---\n',
          'projects/completed/2025/Atlas/_project/overview.md': '---\nname: Atlas\nstatus: completed\n---\n',
          'projects/hold/Held-Atlas/_project/overview.md': '---\nname: Held Atlas\nstatus: hold\n---\n',
          'projects/open/.Hidden-Atlas/_project/overview.md': '---\nname: Hidden Atlas\nstatus: open\n---\n',
        },
        store: true,
      },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })
        await openEditor(page, origin)
        await page.getByRole('button', { name: '+ Add link', exact: true }).click()
        await page.getByRole('checkbox', { name: 'Include Projects', exact: true }).check()
        const choice = page.getByRole('checkbox', { name: 'Select Widget-V2', exact: true })
        await choice.waitFor()
        const offeredProjects = await page.locator('.sky-link-title').allTextContents()
        await page.getByLabel('Search notebook links').fill('widget')
        await choice.check()
        await page.getByRole('button', { name: 'Add 1 link', exact: true }).click()
        await waitForAutosave(page)
        const saved = await readMarkdownFromDisk(file)
        await page.goto(`${origin}/explorer/notes/preview.md`)
        const projectLink = page.locator('.sky-rail .sky-prop[data-key="rel"] a').filter({ hasText: 'Widget-V2' })
        await projectLink.waitFor()

        assert({
          given: 'the Links picker showing projects, then a partial project name searched and its record added',
          should: 'offer only the visible open folder, save projects/Folder, and link to its overview after reload',
          actual: [offeredProjects, saved, await projectLink.getAttribute('href'), errors],
          expected: [
            ['Widget-V2'],
            DOC.replace('  - Jane Doe\n', '  - Jane Doe\n  - projects/Widget-V2\n'),
            `/explorer/${projectPath}`,
            [],
          ],
        })
      },
    )
  },
)

test(
  {
    name: 'rail — attachments dialog moves from Downloads, picks unlisted files, copies bytes, unlists, and groups day-wide attachments',
    timeout: 45000,
  },
  async (t) => {
    const otherNote = path.posix.join(path.posix.dirname(DAY2_DOC), 'notes', 'review.md')
    const nextDayNote = path.posix.join('time', dayDir(new PlainDate('2026-08-08')), 'review.md')
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DOC,
        tempPrefix: 'wysiwyg-rail-files-',
        file: DAY_DOC,
        files: {
          ...PEOPLE,
          [DAY2_DOC]: DOC.replace('2026-08-05', '2026-08-07'),
          [otherNote]: '---\nattachments:\n  - file: a-other.pdf\n---\n\n# Budget review\n',
          [nextDayNote]: '---\nattachments:\n  - file: z-other-day.png\n---\n\n# Next review\n',
        },
        store: true,
        day: true,
      },
      async ({ page, origin, file, relativePath, userDataDir, downloads, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })

        // Part A: move from Downloads, pick unlisted file beside doc, copy raw bytes, unlist while keeping file.
        await openEditor(page, origin, relativePath)
        await page.waitForSelector('.sky-rail:not([data-readonly]) .sky-rail-pad')
        const chip = (name: string) =>
          `.sky-rail .sky-prop[data-key="attachments"] a.sky-prop-chip.file[href$="/${name}"]`
        const dialogRows = async () => {
          await page.click('.sky-rail-choose')
          await page.waitForSelector('.sky-attach-dialog .sky-attach-row')
          return await page.evaluate(() =>
            [...document.querySelectorAll('.sky-attach-row')].map((row) => [
              row.querySelector('.sky-attach-name')?.textContent,
              row.hasAttribute('data-listed'),
            ]),
          )
        }
        const day1FilesDir = path.join(userDataDir, 'attachments', dayAttachmentsDir(DAY))
        await mkdir(day1FilesDir, { recursive: true })
        await writeFile(path.join(day1FilesDir, 'chart.png'), 'PNG bytes')
        const rowsBefore = await dialogRows()
        const original = path.join(downloads, 'deck.pdf')
        await writeFile(original, '%PDF-1.4 deck')
        await page.setInputFiles('.sky-attach-dialog input[type="file"]', original)
        await page.waitForSelector(chip('deck.pdf'))
        const moveNote = await page.textContent('.sky-rail-note span')
        const undoOffered = await page.isVisible('.sky-rail-undo')
        await waitForAutosave(page)
        const afterMove = await readMarkdownFromDisk(file)
        const movedOut = !(await exists(original))

        const rowsAfter = await dialogRows()
        await page.click('.sky-attach-row:not([data-listed]) input[type="checkbox"]')
        await page.getByRole('button', { name: 'Add', exact: true }).click()
        await page.waitForSelector(chip('chart.png'))
        const pickNote = await page.textContent('.sky-rail-note span')
        await waitForAutosave(page)
        const afterPick = await readMarkdownFromDisk(file)

        await page.click('.sky-rail-choose')
        await page.waitForSelector('.sky-attach-dialog')
        await page.setInputFiles('.sky-attach-dialog input[type="file"]', {
          name: 'notes.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('a few notes'),
        })
        await page.waitForSelector(chip('notes.txt'))
        const copyNote = await page.textContent('.sky-rail-note span')
        await waitForAutosave(page)
        const afterCopy = await readMarkdownFromDisk(file)

        await page.click('.sky-rail .sky-prop[data-key="attachments"] button[aria-label="Remove deck.pdf"]')
        await waitForAutosave(page)
        const afterRemove = await readMarkdownFromDisk(file)

        // Part B: day-wide attachment grouping across notes on DAY2.
        const day2FilesDir = path.join(userDataDir, 'attachments', dayAttachmentsDir(DAY2))
        await mkdir(day2FilesDir, { recursive: true })
        for (const name of ['a-other.pdf', 'report.pdf', 'z-other-day.png', 'z-recording.mp4']) {
          await writeFile(path.join(day2FilesDir, name), `Mock bytes for ${name}`)
        }
        await openEditor(page, origin, DAY2_DOC)
        const openPicker = async () => {
          await page.click('.sky-rail-choose')
          await page.waitForSelector('.sky-attach-row')
        }
        await openPicker()
        const groupsBefore = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-attach-group')].map((group) => ({
            title: group.getAttribute('aria-label'),
            count: group.querySelector('.sky-attach-count')?.textContent,
            files: [...group.querySelectorAll('.sky-attach-row')].map((row) => {
              const input = row.querySelector('input')!
              return {
                name: row.querySelector('.sky-attach-name')?.textContent,
                note: row.querySelector('.sky-attach-note')?.textContent ?? null,
                checked: input.checked,
                disabled: input.disabled,
              }
            }),
          })),
        )
        await page.getByRole('checkbox', { name: 'a-other.pdf', exact: true }).check()
        await page.getByRole('checkbox', { name: 'z-recording.mp4', exact: true }).check()
        await page.getByRole('button', { name: 'Add 2 files', exact: true }).click()
        await waitForAutosave(page)
        await openPicker()
        const countsAfter = await page.locator('.sky-attach-count').allTextContents()
        const attachedAfter = await page.locator('.sky-attach-row[data-listed] .sky-attach-name').allTextContents()
        const disabledCheckedAfter = await page.locator('.sky-attach-row input:checked:disabled').count()

        const listed = (files: string) => `  - { file: "report.pdf" }\n${files}`
        const deck = '  - { file: "deck.pdf" }\n'
        const chart = '  - { file: "chart.png" }\n'
        const notes = '  - { file: "notes.txt" }\n'
        assert({
          given:
            'the rail attachments dialog across Downloads moves, day picks, raw byte copies, unlisting, and day-wide grouping',
          should:
            'move originals with Undo, pick unlisted files, copy loose bytes, unlist without deleting, and group Not Attached vs Attached per day',
          actual: {
            movesAndPicks: [
              rowsBefore,
              moveNote,
              undoOffered,
              movedOut,
              afterMove,
              rowsAfter,
              pickNote,
              afterPick,
              copyNote,
              afterCopy,
              afterRemove,
            ],
            groupsBefore,
            groupsAfter: [countsAfter, attachedAfter, disabledCheckedAfter],
            errors,
          },
          expected: {
            movesAndPicks: [
              [['chart.png', false]],
              'Moved “deck.pdf” here from Downloads',
              true,
              true,
              DOC.replace(listed(''), listed(deck)),
              [
                ['chart.png', false],
                ['deck.pdf', true],
              ],
              'Listed “chart.png”',
              DOC.replace(listed(''), listed(deck + chart)),
              'Kept a copy of “notes.txt” here',
              DOC.replace(listed(''), listed(deck + chart + notes)),
              DOC.replace(listed(''), listed(chart + notes)),
            ],
            groupsBefore: [
              {
                title: 'Not Attached',
                count: '2',
                files: [
                  { name: 'z-other-day.png', note: null, checked: false, disabled: false },
                  { name: 'z-recording.mp4', note: null, checked: false, disabled: false },
                ],
              },
              {
                title: 'Attached',
                count: '2',
                files: [
                  { name: 'a-other.pdf', note: 'Attached to Budget review', checked: false, disabled: false },
                  { name: 'report.pdf', note: null, checked: true, disabled: true },
                ],
              },
            ],
            groupsAfter: [['1', '3'], ['a-other.pdf', 'report.pdf', 'z-recording.mp4'], 3],
            errors: [],
          },
        })
      },
    )
  },
)
