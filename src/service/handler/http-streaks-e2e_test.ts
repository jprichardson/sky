// Run with SKY_BROWSER_TESTS=1 bun test service/handler/http-streaks-e2e_test.ts.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { type Page } from 'playwright'
import DayDocument from '#shared/models/Day/mod.ts'
import StreakDocument from '#shared/models/Streak/document/mod.ts'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { createDayRoutes } from './day/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'
import { StreaksStore } from './streaks/store.ts'

const TODAY = new PlainDate('2026-05-20')

function dayMarkdown(date: string, items: string[], ended = false): string {
  return `---\ndate: ${date}\nstarted: 08:00\n${ended ? 'ended: 21:00\n' : ''}---\n\n# ${date}\n\n## Streaks\n\n${items.map((item) => `- ${item}`).join('\n')}\n\n## Notes\n\nKeep the original day narrative.\n`
}

async function streaksFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-streaks-browser-'))
  const dirs = {
    root,
    timeDir: path.join(root, 'time'),
    streaksDir: path.join(root, 'streaks'),
    stateDir: path.join(root, '.state', 'streaks'),
    dayStateDir: path.join(root, '.state', 'day'),
  }
  const put = async (relative: string, markdown: string) => {
    const file = path.join(root, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, markdown)
    return file
  }
  const original = dayMarkdown(TODAY.ymd, ['Read a chapter — 2d', '~~Read a chapter slowly~~', 'Walk outside'])
  const todayFile = await put(path.join('time', dayFile(TODAY)), original)
  const endedFile = await put(
    path.join('time', dayFile(new PlainDate('2026-05-19'))),
    dayMarkdown('2026-05-19', ['~~Read a chapter~~', 'Walk outside'], true),
  )
  await writeFile(daySummaryPath(endedFile), '# Summary\n')
  await put(
    path.join('time', dayFile(new PlainDate('2026-05-18'))),
    dayMarkdown('2026-05-18', ['~~Read a chapter~~', '~~Walk outside~~']),
  )
  for (const habit of [
    { name: 'read-a-chapter', title: 'Read a chapter', schedule: 'daily' as const },
    { name: 'read-a-chapter-slowly', title: 'Read a chapter slowly', schedule: 'daily' as const },
    { name: 'walk-outside', title: 'Walk outside', schedule: 'weekdays' as const },
  ]) {
    await put(
      `streaks/active/${habit.name}.md`,
      StreakDocument.create({
        ...habit,
        start: new PlainDate('2026-05-01'),
        why: 'Make a little room for **attention** every day.\n\nKeep the second paragraph in view.',
        details: '## What counts\n\nSpend ten focused minutes on the habit.\n',
        createdOn: '2026-05-01',
      }).toMarkdown(),
    )
  }
  return {
    dirs,
    store: new StreaksStore(
      dirs,
      async () => new PlainDateTime('14:30', TODAY),
      async () => 'Personal',
    ),
    todayFile,
    endedFile,
    original,
    dispose: () => rm(root, { recursive: true, force: true }),
  }
}

test(
  {
    name: 'streaks check-ins, period history, creation and archive use the notebook from the real UI',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 150000,
  },
  async () => {
    const f = await streaksFixture()
    const shots = env.get('SKY_STREAKS_SCREENSHOTS')
    let browser, currentPage: Page | undefined
    const notebookApp = createTestHttpApp([f.dirs.timeDir, f.dirs.streaksDir], {
      streaks: { store: f.store },
      chat: {
        timeDir: f.dirs.timeDir,
        createSession: async () => {
          throw new Error('A streaks browser fixture never starts a chat.')
        },
      },
    })
    const app = new Hono()
      .route(
        '/day',
        createDayRoutes({
          markdownBaseDir: f.dirs.root,
          timeDir: f.dirs.timeDir,
          today: () => TODAY,
          ownerNames: [],
          files: {
            userDataDir: path.join(f.dirs.root, '.user-data'),
            timeDir: f.dirs.timeDir,
            markdownBaseDir: f.dirs.root,
            spotlight: false,
          },
        }),
      )
      .route('/', notebookApp)
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    try {
      if (shots) await mkdir(shots, { recursive: true })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing streaks test server address.')
      const origin = `http://127.0.0.1:${address.port}`
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
      currentPage = page
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const shot = async (name: string) => {
        if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true })
      }

      await page.goto(`${origin}/${TODAY.ymd}`)
      await page.getByRole('link', { name: 'View all streaks' }).waitFor()
      const rowTitles = () => page.locator('.sky-streaks-habit-title > span').allTextContents()
      const complete = page.getByRole('button', { name: 'Complete Read a chapter today', exact: true })
      assert({
        given: 'a completed habit whose title contains another habit’s full title',
        should: 'keep the shorter habit incomplete',
        actual: await complete.getAttribute('aria-pressed'),
        expected: 'false',
      })
      assert({
        given: 'today’s streaks with one completed habit and two incomplete habits of different lengths',
        should: 'sort done streaks first and then by consecutive days descending',
        actual: await rowTitles(),
        expected: ['Read a chapter slowly', 'Read a chapter', 'Walk outside'],
      })
      await complete.click()
      await page.getByRole('button', { name: 'Undo Read a chapter today', exact: true }).waitFor()
      assert({
        given: 'a completion from the dated day page',
        should: 'strike exactly its own decorated list item and preserve the rest of the day',
        actual: await readFile(f.todayFile, 'utf8'),
        expected: f.original.replace('- Read a chapter — 2d', '- ~~Read a chapter — 2d~~'),
      })
      assert({
        given: 'completing a streak whose new consecutive run is longer than the other done streak',
        should: 'move it to the top of the done streaks',
        actual: await rowTitles(),
        expected: ['Read a chapter', 'Read a chapter slowly', 'Walk outside'],
      })
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await complete.waitFor()
      assert({
        given: 'Undo after completing a streak',
        should: 'restore the exact original day file and sort order',
        actual: [await readFile(f.todayFile, 'utf8'), await rowTitles()],
        expected: [f.original, ['Read a chapter slowly', 'Read a chapter', 'Walk outside']],
      })
      await shot('today-desktop')

      await page.getByRole('link', { name: 'View all streaks' }).click()
      await page.waitForURL('**/streaks')
      await page.locator('.sky-streaks-habit-title').first().waitFor()
      await page.waitForFunction(() => document.title === 'sky · Streaks')
      assert({
        given: 'the streaks overview page',
        should: 'sort done streaks first and then by consecutive days descending',
        actual: [await page.title(), await rowTitles()],
        expected: ['sky · Streaks', ['Read a chapter slowly', 'Read a chapter', 'Walk outside']],
      })
      await page.locator('a.sky-streaks-habit-title[href*="/read-a-chapter?"]').click()
      await page.waitForURL('**/streaks/read-a-chapter*')
      await page.getByRole('heading', { name: 'Read a chapter', exact: true }).waitFor()
      await page.waitForFunction(() => document.title === 'sky · Read a chapter')
      assert({
        given: 'the detailed month calendar',
        should: 'show check marks for recorded completions',
        actual: await page.locator('.sky-streaks-calendar-day[data-state="done"] svg').count(),
        expected: 2,
      })
      await shot('detail-month-desktop')
      const why = page.locator('.sky-streaks-habit-context section').filter({
        has: page.getByRole('heading', { name: 'Why this matters', exact: true }),
      })
      await why.locator('strong').filter({ hasText: 'attention' }).waitFor()
      await why.evaluate((section) => {
        const paragraphs = section.querySelectorAll('p')
        const first = paragraphs[0].firstChild!
        const last = paragraphs[1].firstChild!
        const range = document.createRange()
        range.setStart(first, 5)
        range.setEnd(last, 18)
        const selection = window.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
      })
      const selectedText = await page.evaluate(() => window.getSelection()!.toString())
      const selectedParagraph = await why.locator('p').first().elementHandle()
      const refresh = async () => {
        const response = page.waitForResponse((result) => result.url().endsWith('/streaks/_api/report'))
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await response
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
        )
      }
      await refresh()
      assert({
        given: 'a selection spanning two formatted paragraphs during a report refresh',
        should: 'preserve the selection, its original text nodes, and the streak page title',
        actual: [
          await page.evaluate(() => window.getSelection()!.toString()),
          await selectedParagraph!.evaluate((paragraph) => paragraph.isConnected),
          await page.title(),
        ],
        expected: [selectedText, true, 'sky · Read a chapter'],
      })
      const definitionFile = path.join(f.dirs.streaksDir, 'active', 'read-a-chapter.md')
      await writeFile(
        definitionFile,
        (await readFile(definitionFile, 'utf8')).replace('**attention**', '**updated attention**'),
      )
      await refresh()
      await why.locator('strong').filter({ hasText: 'updated attention' }).waitFor()
      await page.evaluate(() => window.getSelection()!.removeAllRanges())
      const endedBefore = await readFile(f.endedFile, 'utf8')
      await page.getByRole('button', { name: '2026-05-19, Completed', exact: true }).click()
      const dialog = page.getByRole('dialog')
      await dialog.waitFor()
      assert({
        given: 'a completion recorded in a summarized day',
        should: 'offer the day record without an enabled correction action',
        actual: [
          await dialog
            .getByRole('button', { name: /^(Mark complete|Remove completion)$/ })
            .filter({ visible: true })
            .evaluateAll((buttons) => buttons.some((button) => !(button as HTMLButtonElement).disabled)),
          await dialog.getByRole('button', { name: 'Open day record', exact: true }).count(),
          await readFile(f.endedFile, 'utf8'),
        ],
        expected: [false, 1, endedBefore],
      })
      await dialog.getByRole('button', { name: 'Open day record', exact: true }).click()
      await page.waitForURL('**/explorer/time/**')
      await page.getByText('Keep the original day narrative.', { exact: true }).waitFor()
      await page.goBack()
      await page.getByRole('heading', { name: 'Read a chapter', exact: true }).waitFor()
      await page.getByRole('button', { name: '2026-05-21, Upcoming', exact: true }).click()
      await dialog.waitFor()
      assert({
        given: 'a future scheduled day',
        should: 'show its status without a completion action',
        actual: await dialog.getByRole('button', { name: /^(Mark complete|Remove completion)$/ }).count(),
        expected: 0,
      })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })

      const history = '/streaks?tab=history&scope=quarter&month=2026-04&habit=read-a-chapter'
      await page.goto(`${origin}${history}`)
      await page.locator('.sky-streaks-mini-month').first().waitFor()
      assert({
        given: 'Quarter history narrowed to one streak',
        should: 'show all three months in that quarter',
        actual: await page.locator('.sky-streaks-mini-month').count(),
        expected: 3,
      })
      await shot('history-quarter-desktop')
      await page.getByRole('button', { name: 'Year', exact: true }).click()
      await page.waitForFunction(() => document.querySelectorAll('.sky-streaks-mini-month').length === 12)
      assert({
        given: 'Year history',
        should: 'show all twelve months while keeping the selected period control focused',
        actual: await page
          .getByRole('button', { name: 'Year', exact: true })
          .evaluate((el) => el === document.activeElement),
        expected: true,
      })
      assert({
        given: 'compact yearly day cells',
        should: 'use filled cells without a check mark or X glyph',
        actual: await page
          .locator('.sky-streaks-mini-day')
          .evaluateAll((cells) => cells.every((cell) => cell.textContent === '' && cell.childElementCount === 0)),
        expected: true,
      })
      await shot('history-year-desktop')
      await page.goto(`${origin}${history}`)
      await page.locator('.sky-streaks-mini-month[data-month="2026-05"]').waitFor()
      const originHistory = new URL(page.url()).search
      await page.locator('.sky-streaks-mini-month[data-month="2026-05"]').click()
      await page.waitForURL('**/streaks/read-a-chapter?*')
      await page.getByRole('link', { name: 'Streaks', exact: true }).click()
      await page.waitForURL((url) => url.pathname === '/streaks')
      assert({
        given: 'returning from a month drill-down through the Streaks breadcrumb',
        should: 'restore the original comparison period and habit filter',
        actual: new URL(page.url()).search,
        expected: originHistory,
      })
      await page.locator('.sky-streaks-mini-month[data-month="2026-05"]').click()
      await page.waitForURL('**/streaks/read-a-chapter?*')
      await page.waitForFunction(() => document.title === 'sky · Read a chapter')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Streaks · History')
      assert({
        given: 'browser Back after a month drill-down',
        should: 'restore the same history view and page title',
        actual: [new URL(page.url()).search, await page.title()],
        expected: [originHistory, 'sky · Streaks · History'],
      })

      await page.goto(`${origin}/streaks`)
      await page.getByRole('button', { name: 'New streak', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · New streak')
      await dialog.getByRole('textbox', { name: 'What’s the habit?', exact: true }).fill('Read a chapter')
      await dialog
        .getByRole('textbox', { name: 'What counts as done?', exact: true })
        .fill('Play one short piece with focused attention.')
      await dialog.getByText('A streak already uses this name. Choose a different name.', { exact: true }).waitFor()
      assert({
        given: 'a new streak with an existing title',
        should: 'keep its history identity unique',
        actual: [
          (await f.store.report()).streaks.length,
          await dialog.getByRole('button', { name: 'Create streak', exact: true }).isDisabled(),
        ],
        expected: [3, true],
      })
      await dialog.getByRole('textbox', { name: 'What’s the habit?', exact: true }).fill('Practice piano')
      await dialog
        .getByRole('textbox', { name: 'Why does it matter to you?', exact: true })
        .fill('Make space for a creative practice.')
      await dialog.getByRole('textbox', { name: 'Start', exact: true }).fill(TODAY.ymd)
      await dialog.getByRole('textbox', { name: 'End (optional)', exact: true }).fill('2026-06-30')
      await shot('new-streak-desktop')
      await dialog.getByRole('button', { name: 'Create streak', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.getByRole('heading', { name: 'Practice piano', exact: true }).waitFor()
      const createdPath = path.join(f.dirs.streaksDir, 'active', 'practice-piano.md')
      const created = await readFile(createdPath, 'utf8')
      assert({
        given: 'a streak created in the browser',
        should: 'save the definition, rule, purpose, and planned end as a streak document',
        actual: [
          created.includes('title: Practice piano'),
          created.includes('Play one short piece with focused attention.'),
          created.includes('Make space for a creative practice.'),
          created.includes('end: 2026-06-30'),
          created.includes('category: Personal'),
        ],
        expected: [true, true, true, true, true],
      })
      await page.getByRole('combobox', { name: 'Category', exact: true }).click()
      await page.getByRole('option', { name: 'Professional', exact: true }).click()
      await page.getByText('Category set to Professional.', { exact: true }).waitFor()
      const corrected = await readFile(createdPath, 'utf8')
      const dayBeforeArchive = await readFile(f.todayFile, 'utf8')
      await page.getByRole('button', { name: 'Streak options', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Archive streak', exact: true }).click()
      await page.getByRole('button', { name: 'Undo', exact: true }).waitFor()
      assert({
        given: 'archiving before a planned end, without doing it today',
        should: 'move the file, end it the day before, and record it in the corrected Professional category',
        actual: [
          (await readFile(path.join(f.dirs.streaksDir, 'archived', '2026', 'practice-piano.md'), 'utf8')).includes(
            `end: ${TODAY.addDays(-1).ymd}`,
          ),
          DayDocument.fromMarkdown(await readFile(f.todayFile, 'utf8')).lists.find(
            (list) => list.title === 'Professional Complete',
          )?.items,
        ],
        expected: [true, ['14:30 > streaks/practice-piano -> Archived | Practice piano']],
      })
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await page.locator('a.sky-streaks-habit-title[href*="/practice-piano?"]').waitFor()
      assert({
        given: 'Undo immediately after archiving',
        should: 'restore the active document, original planned end, and day record exactly',
        actual: [await readFile(createdPath, 'utf8'), await readFile(f.todayFile, 'utf8')],
        expected: [corrected, dayBeforeArchive],
      })

      for (const width of [390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 1000 })
        for (const route of [
          '/streaks',
          '/streaks/read-a-chapter?scope=month&month=2026-05',
          '/streaks/read-a-chapter?scope=quarter&month=2026-05',
          '/streaks/read-a-chapter?scope=year&month=2026-05',
          history,
        ]) {
          await page.goto(`${origin}${route}`)
          await page
            .getByRole('heading', {
              name: route.startsWith('/streaks/read-') ? 'Read a chapter' : 'Streaks',
              exact: true,
            })
            .waitFor()
          assert({
            given: `${route} at ${width}px`,
            should: 'keep the page within the viewport',
            actual: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            expected: false,
          })
          if (width === 390) {
            const view = new URL(page.url()).searchParams.get('scope') ?? 'overview'
            await shot(`${route.startsWith('/streaks/read-') ? 'detail' : 'history'}-${view}-mobile`)
          }
          if (width === 1440 && route === '/streaks') await shot('overview-desktop')
          if (width === 1440 && route === '/streaks/read-a-chapter?scope=year&month=2026-05') {
            await shot('detail-year-desktop')
            await page.evaluate(() => document.documentElement.setAttribute('data-mantine-color-scheme', 'dark'))
            await shot('detail-year-dark')
          }
        }
      }
      // An archived streak frees its name for a new one that starts after it ended.
      const earlier = StreakDocument.create({
        name: 'stretch',
        title: 'Stretch',
        start: new PlainDate('2026-05-01'),
        end: new PlainDate('2026-05-10'),
        details: '## What counts\n\nFive minutes on the mat.\n',
        createdOn: '2026-05-01',
      }).toMarkdown()
      const earlierFile = path.join(f.dirs.streaksDir, 'archived', '2026', 'stretch.md')
      await mkdir(path.dirname(earlierFile), { recursive: true })
      await writeFile(earlierFile, earlier)
      await page.goto(`${origin}/streaks`)
      await page.getByRole('button', { name: 'New streak', exact: true }).click()
      await dialog.getByRole('textbox', { name: 'What’s the habit?', exact: true }).fill('Stretch')
      await dialog
        .getByRole('textbox', { name: 'What counts as done?', exact: true })
        .fill('Ten minutes before breakfast.')
      const nameInUse = dialog.getByText(
        '“Stretch” ran through 2026-05-10. Start on 2026-05-11 or later, or choose a different name.',
        { exact: true },
      )
      const freeToday = [
        await nameInUse.count(),
        await dialog.getByRole('button', { name: 'Create streak', exact: true }).isDisabled(),
      ]
      await dialog.getByRole('textbox', { name: 'Start', exact: true }).fill('2026-05-10')
      await nameInUse.waitFor()
      const sharedDay = await dialog.getByRole('button', { name: 'Create streak', exact: true }).isDisabled()
      // The dialog is still fading in here; capture it at rest.
      if (shots)
        await page.screenshot({
          path: path.join(shots, 'new-streak-name-in-use-until.png'),
          fullPage: true,
          animations: 'disabled',
        })
      await dialog.getByRole('textbox', { name: 'Start', exact: true }).fill('2026-05-11')
      await dialog.getByRole('button', { name: 'Create streak', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.getByRole('heading', { name: 'Stretch', exact: true }).waitFor()
      assert({
        given: 'a name an archived streak used: starting today, on its last day, then the day after it ended',
        should: 'allow today, block the shared day with the first free date, and create a separate streak',
        actual: [
          freeToday,
          sharedDay,
          new URL(page.url()).pathname,
          (await readFile(path.join(f.dirs.streaksDir, 'active', 'stretch-2.md'), 'utf8')).includes(
            'start: 2026-05-11',
          ),
          await readFile(earlierFile, 'utf8'),
        ],
        expected: [[0, false], true, '/streaks/stretch-2', true, earlier],
      })

      // Reset only this temporary notebook to exercise the first-use path.
      await rm(f.dirs.streaksDir, { recursive: true })
      await rm(f.dirs.timeDir, { recursive: true })
      await page.goto(`${origin}/streaks`)
      await page.getByRole('heading', { name: 'Start with one small habit', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Create your first streak', exact: true }).click()
      await dialog.getByRole('textbox', { name: 'What’s the habit?', exact: true }).fill('Read a chapter')
      await dialog
        .getByRole('textbox', { name: 'What counts as done?', exact: true })
        .fill('Read one chapter with attention.')
      await dialog.getByRole('button', { name: 'Create streak', exact: true }).click()
      await page.getByRole('heading', { name: 'Read a chapter', exact: true }).waitFor()
      assert({
        given: 'a first streak created before a day has been started',
        should: 'explain how to begin and prevent writing to a nonexistent day',
        actual: [
          await page.getByRole('button', { name: 'Mark done today', exact: true }).isDisabled(),
          await page.getByText('Start your day in Today to check in.', { exact: true }).count(),
          (await f.store.report()).days.length,
        ],
        expected: [true, 1, 0],
      })
      await shot('first-streak-no-day')
      assert({ given: 'the streaks workflows', should: 'raise no browser errors', actual: errors, expected: [] })
    } catch (error) {
      if (shots && currentPage)
        await currentPage.screenshot({ path: path.join(shots, 'failure.png'), fullPage: true }).catch(() => {})
      throw error
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await f.dispose()
    }
  },
)

// The sun on a day's summary. Reading is daily and walking is for weekdays, so the weekend schedules only reading.
const SUN_DAY = '2026-05-18'
const MISSED_DAY = '2026-05-19'
const SUN_SUMMARY =
  '## Day at a Glance\n\n### A quiet day at the desk\n\nYou read in the morning and kept the afternoon clear.\n'

async function sunFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-streak-sun-browser-'))
  const dirs = {
    root,
    timeDir: path.join(root, 'time'),
    streaksDir: path.join(root, 'streaks'),
    stateDir: path.join(root, '.state', 'streaks'),
    dayStateDir: path.join(root, '.state', 'day'),
  }
  const put = async (relative: string, markdown: string) => {
    const file = path.join(root, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, markdown)
    return file
  }
  const day = (date: string, items: string[]) =>
    put(path.join('time', dayFile(new PlainDate(date))), dayMarkdown(date, items))
  await day('2026-05-14', ['~~Read a chapter~~', '~~Walk outside~~'])
  await day('2026-05-15', ['~~Read a chapter~~', '~~Walk outside~~'])
  await day('2026-05-16', ['~~Read a chapter~~'])
  await day('2026-05-17', ['~~Read a chapter~~'])
  await writeFile(daySummaryPath(await day(SUN_DAY, ['~~Read a chapter~~', '~~Walk outside~~'])), SUN_SUMMARY)
  await writeFile(daySummaryPath(await day(MISSED_DAY, ['~~Read a chapter~~', 'Walk outside'])), SUN_SUMMARY)
  await day(TODAY.ymd, ['Read a chapter', 'Walk outside'])
  for (const habit of [
    { name: 'read-a-chapter', title: 'Read a chapter', schedule: 'daily' as const },
    { name: 'walk-outside', title: 'Walk outside', schedule: 'weekdays' as const },
  ]) {
    await put(
      `streaks/active/${habit.name}.md`,
      StreakDocument.create({
        ...habit,
        start: new PlainDate('2026-05-01'),
        why: 'Make a little room for attention every day.',
        details: '## What counts\n\nTen focused minutes.\n',
        createdOn: '2026-05-01',
      }).toMarkdown(),
    )
  }
  return {
    dirs,
    store: new StreaksStore(
      dirs,
      async () => new PlainDateTime('14:30', TODAY),
      async () => 'Personal',
    ),
    dispose: () => rm(root, { recursive: true, force: true }),
  }
}

test(
  {
    name: 'a summary opens with a sun only on a day that kept every streak, on a desk and on a phone',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await sunFixture()
    let browser
    const notebookApp = createTestHttpApp([f.dirs.timeDir, f.dirs.streaksDir], {
      streaks: { store: f.store },
      chat: {
        timeDir: f.dirs.timeDir,
        createSession: async () => {
          throw new Error('A streaks browser fixture never starts a chat.')
        },
      },
    })
    const app = new Hono()
      .route(
        '/day',
        createDayRoutes({
          markdownBaseDir: f.dirs.root,
          timeDir: f.dirs.timeDir,
          today: () => TODAY,
          ownerNames: [],
          files: {
            userDataDir: path.join(f.dirs.root, '.user-data'),
            timeDir: f.dirs.timeDir,
            markdownBaseDir: f.dirs.root,
            spotlight: false,
          },
        }),
      )
      .route('/', notebookApp)
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing streak sun test server address.')
      const origin = `http://127.0.0.1:${address.port}`
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const sun = page.locator('.sky-streak-sun')
      const layout = () =>
        page.evaluate(() => {
          const figure = document.querySelector('.sky-streak-sun')!
          const scroll = document.querySelector('.sky-scroll')!
          const headline = document.querySelector('.sky-summary-opening h1')!
          return {
            beside: getComputedStyle(figure).float === 'right',
            aboveHeadline: figure.getBoundingClientRect().bottom <= headline.getBoundingClientRect().top,
            sideways: scroll.scrollWidth - scroll.clientWidth,
          }
        })
      // A picture is only worth taking once the days have come round.
      const shot = async (name: string) => {
        await page.waitForFunction(() =>
          document.getAnimations().every((animation) => animation.playState !== 'running'),
        )
        await maybeScreenshot(page, name, { envVar: 'SKY_STREAKS_SCREENSHOTS' })
      }

      await page.goto(`${origin}/${SUN_DAY}`)
      await sun.waitFor()
      assert({
        given: 'a summarized day that kept both streaks, after four full days before it',
        should: 'open with the sun, its count, and one full ray for each of those days',
        actual: [
          await sun.locator('strong').textContent(),
          await sun.locator('.sky-streak-sun-words span').textContent(),
          await sun.locator('.sky-streak-sun-ray[data-full="true"]').count(),
          await sun.getAttribute('href'),
        ],
        expected: ['Every streak kept', 'Both, 5 days in a row.', 5, '/streaks?tab=history&month=2026-05'],
      })
      assert({
        given: 'a wide page',
        should: 'set the sun beside the headline without widening the page',
        actual: await layout(),
        expected: { beside: true, aboveHeadline: false, sideways: 0 },
      })
      await sun.locator('.sky-streak-sun-reach').last().hover({ force: true })
      await page
        .getByRole('tooltip')
        .filter({ hasText: `${SUN_DAY} · 2 of 2 kept` })
        .waitFor()
      await shot('streak-sun-desktop.png')

      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.sky-streak-sun')!).float === 'none')
      assert({
        given: 'the same day on a phone',
        should: 'set the sun in a row above the headline, still inside the page',
        actual: await layout(),
        expected: { beside: false, aboveHeadline: true, sideways: 0 },
      })
      await shot('streak-sun-phone.png')

      const report = page.waitForResponse((response) => response.url().endsWith('/streaks/_api/report'))
      await page.goto(`${origin}/${MISSED_DAY}`)
      await page.locator('.sky-summary-opening h1').waitFor()
      await report
      assert({
        given: 'a summarized day that missed one streak',
        should: 'show no sun',
        actual: await sun.count(),
        expected: 0,
      })

      await page.goto(`${origin}/${SUN_DAY}`)
      await sun.click()
      await page.waitForURL('**/streaks?tab=history&month=2026-05')
      assert({ given: 'the sun on both days', should: 'raise no browser errors', actual: errors, expected: [] })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await f.dispose()
    }
  },
)
