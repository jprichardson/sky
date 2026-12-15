import { appendFile, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { reviewFixture, REVIEW_DAY, REVIEW_TODAY } from './day/review/testFixture.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import {
  launchSharedBrowser,
  maybeScreenshot,
  runWysiwygE2e,
  type SharedBrowserSession,
} from './httpWysiwygE2eTestHelpers.ts'

async function withReviewServer(
  run: (ctx: {
    f: Awaited<ReturnType<typeof reviewFixture>>
    origin: string
    browser: SharedBrowserSession
  }) => Promise<void>,
) {
  const f = await reviewFixture()
  const app = new Hono()
  app.route('/day-review/_api', f.app)
  app.route(
    '/',
    createTestHttpApp([f.timeDir], {
      now: f.now,
      userDataDir: path.join(f.root, '.state'),
      chat: {
        timeDir: f.timeDir,
        createSession: async () => {
          throw new Error('No model in this fixture.')
        },
      },
      week: f.dayOptions.commands,
      tracking: { store: f.tracking },
      streaks: { store: f.streaks },
    }),
  )
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  let browser: SharedBrowserSession | undefined
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No test server port.')
    const origin = `http://127.0.0.1:${address.port}`
    browser = await launchSharedBrowser()
    await run({ f, origin, browser })
  } finally {
    await browser?.close()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    await f.dispose()
  }
}

test(
  {
    name: 'Today follows the background start and morning review resumes saved choices on desktop and phone',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 120000,
  },
  async () => {
    await withReviewServer(async ({ f, origin, browser }) => {
      await appendFile(f.file(REVIEW_DAY), '\n## Most Important\n\n- Draft the Widget proposal\n')
      const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } })
      await page.route('**/day/*/schedule', (route) =>
        route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
      )
      page.setDefaultTimeout(15000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(origin)
      const dialog = page.getByRole('dialog', { name: `Review ${REVIEW_DAY}` })
      await page.waitForFunction(() => document.title === 'sky · Monday, June 17, 2030 · Day record')
      await f.startWhileAway()
      await f.waitFor((view) => view.start?.status === 'done')
      await page.waitForFunction(() => document.title === 'sky · Tuesday, June 18, 2030 · Day record', undefined, {
        timeout: 25000,
      })
      assert({
        given: 'Today open while the machine is idle',
        should: 'move Today and its title before showing a review',
        actual: await dialog.count(),
        expected: 0,
      })
      await f.returnFromIdle()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await dialog.waitFor()
      await dialog.getByRole('heading', { name: 'How did your Most Importants go?' }).waitFor()
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Most important`, REVIEW_DAY)
      await maybeScreenshot(page, 'most-important.png', { envVar: 'SKY_REVIEW_SCREENSHOTS', fullPage: true })
      await dialog.getByRole('button', { name: 'Add outcome' }).click()
      await dialog.getByRole('textbox', { name: 'What happened?' }).fill('The first draft is ready.')
      await f.waitFor((view) =>
        Object.values(view.drafts).some((draft) => draft.outcome === 'The first draft is ready.'),
      )
      await page.reload()
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Most important`, REVIEW_DAY)
      await dialog.getByRole('button', { name: 'Save outcome' }).click()
      await dialog.getByText('Outcome: The first draft is ready.').waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await maybeScreenshot(page, 'most-important-phone.png', { envVar: 'SKY_REVIEW_SCREENSHOTS', fullPage: true })
      await dialog.getByRole('button', { name: 'Copy to today', exact: true }).click()
      await dialog.getByRole('link', { name: `Copied to ${REVIEW_TODAY}` }).waitFor()
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await page.setViewportSize({ width: 1440, height: 1100 })
      await dialog.getByRole('heading', { name: 'Did you do these?' }).waitFor()
      await maybeScreenshot(page, 'desktop.png', { envVar: 'SKY_REVIEW_SCREENSHOTS', fullPage: true })
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Streaks`, REVIEW_DAY)
      assert({
        given: 'the Streaks step after reviewing the Most Important',
        should: 'focus on streaks while later decisions stay out of the way',
        actual: [
          await dialog.getByRole('heading', { name: 'Did you do these?' }).count(),
          await dialog.getByRole('textbox').count(),
          await dialog.getByText('Water the plants').count(),
        ],
        expected: [1, 0, 0],
      })
      await dialog.getByRole('button', { name: 'Done', exact: true }).click()
      await dialog.getByRole('button', { name: 'Done', exact: true }).waitFor({ state: 'detached' })
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await dialog.getByRole('textbox', { name: 'hours', exact: true }).fill('3.25')
      await dialog.getByRole('button', { name: 'Back', exact: true }).click()
      await dialog.getByRole('heading', { name: 'Did you do these?' }).waitFor()
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      assert({
        given: 'Back and Continue before the next poll',
        should: 'retain the typed value',
        actual: await dialog.getByRole('textbox', { name: 'hours', exact: true }).inputValue(),
        expected: '3.25',
      })
      await f.waitFor((view) => Object.values(view.drafts).some((draft) => draft.hours === '3.25'))
      await dialog.getByRole('button', { name: 'Close for now' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.reload()
      await page.getByRole('button', { name: 'Review yesterday', exact: true }).click()
      await dialog.waitFor()
      await dialog.getByRole('textbox', { name: 'hours', exact: true }).waitFor()
      assert({
        given: 'close and reload',
        should: 'resume the saved step with its unfinished tracking draft',
        actual: [await dialog.getByRole('textbox', { name: 'hours', exact: true }).inputValue(), (await f.view()).step],
        expected: ['3.25', 'tracking'],
      })
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('dialog', { name: `Review ${REVIEW_DAY}` }).waitFor()
      await maybeScreenshot(page, 'phone.png', { envVar: 'SKY_REVIEW_SCREENSHOTS', fullPage: true })
      await dialog.getByRole('button', { name: `Save for ${REVIEW_DAY}` }).click()
      await dialog.getByRole('button', { name: `Save for ${REVIEW_DAY}` }).waitFor({ state: 'detached' })
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await dialog.getByRole('heading', { name: 'Anything worth keeping?' }).waitFor()
      await dialog.getByRole('button', { name: 'Skip this step' }).click()
      await dialog.getByRole('heading', { name: 'What’s coming with you?' }).waitFor()
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Todos`, REVIEW_DAY)
      const todos = dialog.getByRole('region', { name: 'Todos' })
      assert({
        given: 'to-dos and a reminder waiting',
        should: 'show the to-dos alone, offering to copy them',
        actual: [
          await todos.locator('.sky-review-item').count(),
          await dialog.getByRole('button', { name: 'Copy to today (2)' }).count(),
          await dialog.getByText('Water the plants').count(),
        ],
        expected: [2, 1, 0],
      })
      await todos.getByRole('button', { name: 'Done', exact: true }).first().click()
      await dialog.getByRole('button', { name: 'Copy to today (1)' }).click()
      await dialog.getByRole('button', { name: 'Copy to today (1)' }).waitFor({ state: 'detached' })
      const [reviewed, nextDay] = [await f.readDay(REVIEW_DAY), await f.readDay(REVIEW_TODAY)]
      assert({
        given: 'one to-do marked done and the other copied to today with reminder auto-rollover enabled',
        should:
          'strike the first, keep the copied one unfinished, omit the Reminders step, and leave past reminders untouched',
        actual: [
          reviewed.includes('- ~~Review Atlas outline~~\n  Keep the attached notes.'),
          reviewed.includes('- Review Atlas outline\n  Keep this separate copy.'),
          reviewed.includes('Water the plants'),
          nextDay.includes('- Review Atlas outline\n  Keep this separate copy.'),
          nextDay.includes('Keep the attached notes.'),
          await dialog.getByRole('button', { name: /^Reminders/ }).count(),
        ],
        expected: [true, true, true, true, false, 0],
      })
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await dialog.getByRole('heading', { name: 'Keep the conversation going' }).waitFor()
      await maybeScreenshot(page, 'continuing-chats-phone.png', { envVar: 'SKY_REVIEW_SCREENSHOTS', fullPage: true })
      await dialog
        .locator('.sky-review-item')
        .filter({ hasText: 'Widget questions' })
        .getByRole('button', { name: 'Save & close' })
        .click()
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      assert({
        given: 'one continuing chat kept open',
        should: 'allow summary without closing the remaining conversation',
        actual: f.chats.map((chat) => chat.title),
        expected: ['Atlas planning'],
      })
      await maybeScreenshot(page, 'summary-phone.png', { envVar: 'SKY_REVIEW_SCREENSHOTS', fullPage: true })
      await dialog.getByRole('button', { name: 'Back', exact: true }).click()
      await dialog.getByRole('heading', { name: 'Keep the conversation going' }).waitFor()
      await dialog.getByRole('button', { name: /^Meetings/ }).click()
      await dialog.locator('summary', { hasText: '1 handled or skipped' }).click()
      await dialog.getByRole('button', { name: 'Review again' }).click()
      await dialog.getByRole('button', { name: 'Import notes' }).waitFor()
      await dialog.getByRole('button', { name: 'Skip this step' }).click()
      await dialog.getByRole('heading', { name: 'What’s coming with you?' }).waitFor()
      await dialog.getByRole('button', { name: /^Summary/ }).click()
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      await dialog.getByRole('button', { name: 'Read summary' }).click()
      await page.waitForURL(`**/${REVIEW_DAY}?view=summary`)
      // The summary view keeps no status line; the day record's offers the closed review.
      await page.goto(`${origin}/${REVIEW_DAY}?view=record`)
      await page.getByRole('button', { name: 'Open review', exact: true }).click()
      await dialog.waitFor()
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      assert({
        given: 'completed review reopened from the original day',
        should: 'preserve choices, the single background start, and one summary',
        actual: [
          await dialog.getByRole('button', { name: / to today/ }).count(),
          f.calls.filter((c) => ['start', 'end', 'summary'].includes(c)),
          errors,
        ],
        expected: [0, ['start', 'summary'], []],
      })
      await dialog.getByRole('button', { name: 'Close for now' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.goto(`${origin}/${REVIEW_DAY}?review=${REVIEW_DAY}`)
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      await page.goBack()
      await dialog.waitFor({ state: 'detached' })
      await page.goForward()
      await dialog.waitFor()
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Summary`, REVIEW_DAY)
      await dialog.getByRole('button', { name: 'Close for now' }).click()
      await page.waitForFunction(() => !document.title.includes('Review'))
    })
  },
)

test(
  {
    name: 'morning review shows in every open tab until the person acts on it in one of them',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 120000,
  },
  async () => {
    await withReviewServer(async ({ f, origin, browser }) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
      await context.route('**/day/*/schedule', (route) =>
        route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
      )
      const pauses: string[] = []
      context.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith(`/${REVIEW_DAY}/close`)) pauses.push(request.url())
      })
      const tab = async () => {
        const page = await context.newPage()
        page.setDefaultTimeout(15000)
        const status = page.waitForResponse((response) => response.url().endsWith('/day-review/_api/status'))
        await page.goto(origin)
        return {
          page,
          pending: ((await (await status).json()) as { pending: string | null }).pending,
          dialog: page.getByRole('dialog', { name: `Review ${REVIEW_DAY}` }),
        }
      }
      await f.startWhileAway()
      await f.returnFromIdle()
      const first = await tab()
      await first.dialog.waitFor()
      const second = await tab()
      await second.dialog.waitFor()
      await first.page.bringToFront()
      await first.page.reload()
      await first.dialog.waitFor()
      await second.page.bringToFront()
      const acknowledged = second.page.waitForResponse((response) =>
        response.url().endsWith(`/${REVIEW_DAY}/acknowledge`),
      )
      await second.dialog.getByRole('button', { name: 'Skip this step' }).click()
      await acknowledged
      await second.dialog.getByRole('heading', { name: 'Fill in the missing pieces' }).waitFor()
      await first.page.bringToFront()
      await first.page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await first.dialog.waitFor({ state: 'detached' })
      const later = await tab()
      assert({
        given: 'the review shown in two tabs, one reloaded, then a choice made in the other',
        should:
          'keep it where the person acted, withdraw it elsewhere without pausing it, and not show it in a new tab',
        actual: [
          new URL(second.page.url()).searchParams.get('review'),
          await second.dialog.count(),
          pauses,
          (await f.view()).paused,
          later.pending,
          await later.dialog.count(),
        ],
        expected: [REVIEW_DAY, 1, [], false, null, 0],
      })
    })
  },
)

const SUMMARY_DAY = new PlainDate('2025-04-07')
const SUMMARY = `---
title: Daily Summary
---

# Daily Summary

## Day at a Glance

### The Atlas pilot got a start date

You and Jane agreed to begin with one team and a smaller release. The first customer signed the proposal that afternoon. [meeting 10:15](<actions/meetings/10-15_Atlas Planning.md>)

The evening belonged to the pottery studio, where the bowl you had been working on was ready to take home. [journal](<journal/evening.md>)

## Meaningful Moments

### A smaller release made the start possible

**When:** 10:15

You chose the two features the first team needs and moved everything else to a later release. Jane could commit to a start date with that scope. [meeting 10:15](<actions/meetings/10-15_Atlas Planning.md>)

### The first customer said yes

**When:** 14:00

The signed proposal arrived after lunch. The pilot starts on Monday, with a weekly conversation about what the team learns. [email 14:00](<actions/messages/14-00_Pilot approval.md>)

### A finished bowl came home

**When:** 18:30

At the studio, you picked up the bowl from the kiln and saw its blue glaze for the first time. You wrote that you wanted to make another. [journal](<journal/evening.md>)

## Done

- Agreed the pilot scope.
- Filed the signed proposal.

<!-- SUMMARY-CONTEXT hidden record -->
`

const SUMMARY_DAY_RECORD = `---
started: 08:00
ended: 12h
tz: UTC
---

## Professional Todos

- ~~Prepare the Atlas checklist~~
`

test(
  {
    name: 'day summaries open by default, follow live file changes, and keep view and title synced across history',
    timeout: 90000,
  },
  async (t) => {
    const dir = `time/${dayDir(SUMMARY_DAY)}`
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: SUMMARY_DAY_RECORD,
        tempPrefix: 'sky-day-summary-browser-',
        file: `time/${dayFile(SUMMARY_DAY)}`,
        files: {
          [`${dir}/summary.md`]: SUMMARY,
          [`${dir}/actions/meetings/10-15_Atlas Planning.md`]:
            '# Atlas planning\n\nA smaller release for the first team.',
          [`${dir}/actions/messages/14-00_Pilot approval.md`]: '# Pilot approval\n\nThe pilot can begin.',
          [`${dir}/journal/evening.md`]: '# Evening\n\nThe blue bowl came home.',
          [`time/${dayFile(SUMMARY_DAY.addDays(1))}`]: '## Professional Todos\n\n- Plan the next workshop',
          [`time/${dayDir(SUMMARY_DAY.addDays(-1))}/summary.md`]:
            '## Day at a Glance\n\nAn afternoon in the garden.\n\n## Done\n\n- Planted herbs.',
        },
        day: true,
        now: new ZonedDateTime('2025-04-08T10:00:00', 'UTC'),
      },
      async ({ page, origin, file, errors }) => {
        await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
        page.on('response', (response) => {
          if (response.status() >= 500) errors.push(`HTTP ${response.status()}: ${response.url()}`)
        })
        const summaryFile = path.join(path.dirname(file), 'summary.md')
        const summaryTitle = 'sky · Monday, April 7, 2025 · Summary'
        const recordTitle = 'sky · Monday, April 7, 2025 · Day record'
        const waitForTitle = (title: string) => page.waitForFunction((title) => document.title === title, title)
        await page.setViewportSize({ width: 1500, height: 1100 })
        await page.goto(`${origin}/${SUMMARY_DAY.ymd}`)
        await page.getByRole('heading', { name: 'The Atlas pilot got a start date', exact: true }).waitFor()
        await waitForTitle(summaryTitle)
        assert({
          given: 'a day with a saved summary',
          should: 'open the story and three authored moments, with source and full-file links',
          actual: {
            title: await page.title(),
            moments: await page.locator('.sky-summary-moment').count(),
            record: await page.locator('.sky-day .sky-col').count(),
            rail: await page.locator('.sky-day-rail').count(),
            source: await page.locator('.sky-summary-sources a').first().getAttribute('href'),
            full: await page.getByRole('link', { name: /Read full summary/ }).getAttribute('href'),
          },
          expected: {
            title: summaryTitle,
            moments: 3,
            record: 0,
            rail: 0,
            source: `/explorer/${dir}/actions/meetings/10-15_Atlas%20Planning.md`,
            full: `/explorer/${dir}/summary.md`,
          },
        })

        await writeFile(
          summaryFile,
          SUMMARY.replace('The Atlas pilot got a start date', 'The Atlas pilot begins on Monday'),
        )
        await page
          .getByRole('heading', { name: 'The Atlas pilot begins on Monday', exact: true })
          .waitFor({ timeout: 10000 })
        await page.getByText('Day record', { exact: true }).click()
        await page.getByRole('button', { name: 'Completed · 1', exact: true }).click()
        await page.getByText('Prepare the Atlas checklist', { exact: true }).waitFor()
        await waitForTitle(recordTitle)
        const refreshed = page.waitForResponse(
          (response) => response.url().endsWith(`/day/${SUMMARY_DAY.ymd}`) && response.ok(),
        )
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await refreshed
        assert({
          given: 'the reader switches to the day record and a background refresh follows',
          should: 'keep their chosen view and leave the saved day untouched',
          actual: {
            summaryVisible: await page.locator('.sky-day-summary').count(),
            day: await readFile(file, 'utf8'),
            title: await page.title(),
            url: page.url(),
          },
          expected: {
            summaryVisible: 0,
            day: SUMMARY_DAY_RECORD,
            title: recordTitle,
            url: `${origin}/${SUMMARY_DAY.ymd}?view=record`,
          },
        })

        await page.reload()
        await page.getByRole('button', { name: 'Completed · 1', exact: true }).click()
        await page.getByText('Prepare the Atlas checklist', { exact: true }).waitFor()
        await waitForTitle(recordTitle)
        assert({
          given: 'a reload after choosing Day record',
          should: 'restore the record and its tab title',
          actual: { mode: await page.locator('.sky-day').getAttribute('data-view'), title: await page.title() },
          expected: { mode: 'record', title: recordTitle },
        })
        await page.getByRole('link', { name: 'Summary file', exact: true }).click()
        await waitForTitle('sky · Daily Summary')
        await page.goBack()
        await waitForTitle(recordTitle)
        assert({
          given: 'browser Back after opening a document from Day record',
          should: 'return to the chosen view rather than the default summary',
          actual: { mode: await page.locator('.sky-day').getAttribute('data-view'), title: await page.title() },
          expected: { mode: 'record', title: recordTitle },
        })
        await page.goForward()
        await waitForTitle('sky · Daily Summary')
        await page.goBack()
        await waitForTitle(recordTitle)
        await page.getByRole('button', { name: 'Today', exact: true }).click()
        await page.getByText('Plan the next workshop', { exact: true }).waitFor()
        await waitForTitle('sky · Tuesday, April 8, 2025 · Day record')
        await page.goBack()
        await waitForTitle(recordTitle)
        await page.getByText('Summary', { exact: true }).click()
        await waitForTitle(summaryTitle)
        await page.goBack()
        await waitForTitle(recordTitle)
        await page.goForward()
        await waitForTitle(summaryTitle)
        await page.reload()
        await waitForTitle(summaryTitle)
        assert({
          given: 'Back and Forward through view choices, followed by a reload',
          should: 'restore the Summary choice and its matching tab title',
          actual: {
            mode: await page.locator('.sky-day').getAttribute('data-view'),
            title: await page.title(),
            url: page.url(),
          },
          expected: { mode: 'summary', title: summaryTitle, url: `${origin}/${SUMMARY_DAY.ymd}?view=summary` },
        })
        await page.setViewportSize({ width: 390, height: 844 })
        await page.getByText('Day record', { exact: true }).click()
        assert({
          given: 'the day record on a phone with the summary switch present',
          should: 'keep every header control inside the viewport',
          actual: await page.locator('.sky-day .sky-head').evaluate((element) =>
            [...element.querySelectorAll('button, [role="radiogroup"]')].every((control) => {
              const box = control.getBoundingClientRect()
              return box.left >= 0 && box.right <= window.innerWidth + 1
            }),
          ),
          expected: true,
        })
        await page.getByText('Summary', { exact: true }).click()
        await page.locator('.sky-summary-sources a').first().click()
        await page.waitForURL(`**/explorer/${dir}/actions/meetings/10-15_Atlas%20Planning.md`)
        await page.goBack()
        await page.getByRole('link', { name: /Read full summary/ }).click()
        await page.waitForURL(`**/explorer/${dir}/summary.md`)
        await page.goBack()

        for (const theme of ['light', 'dark']) {
          await page.evaluate(
            (theme) => document.documentElement.setAttribute('data-mantine-color-scheme', theme),
            theme,
          )
          await page.setViewportSize({ width: 390, height: 844 })
          await page.locator('.sky-summary-file').scrollIntoViewIfNeeded()
          assert({
            given: `a narrow screen in ${theme} mode`,
            should: 'fit the story and moments within the viewport and keep the full summary reachable',
            actual: await page.evaluate(() => {
              const nodes = [
                ...document.querySelectorAll('.sky-day-summary, .sky-summary-moment, .sky-summary-read-full'),
              ]
              return nodes.every((node) => {
                const box = node.getBoundingClientRect()
                return box.left >= 0 && box.right <= window.innerWidth + 1
              })
            }),
            expected: true,
          })
        }

        await page.goto(`${origin}/${SUMMARY_DAY.addDays(1).ymd}?view=summary`)
        await page.getByText('Plan the next workshop', { exact: true }).waitFor()
        await waitForTitle('sky · Tuesday, April 8, 2025 · Day record')
        assert({
          given: 'a summary link for a day without a saved summary',
          should: 'open its normal record with a matching title and no empty summary tab',
          actual: { switches: await page.locator('.sky-day-view-switch').count(), title: await page.title() },
          expected: { switches: 0, title: 'sky · Tuesday, April 8, 2025 · Day record' },
        })
        await page.goto(`${origin}/${SUMMARY_DAY.addDays(-1).ymd}`)
        await page.getByText('An afternoon in the garden.', { exact: true }).waitFor()
        await waitForTitle('sky · Sunday, April 6, 2025 · Summary')
        assert({
          given: 'an older summary with no meaningful moments',
          should: 'show the saved opening without invented moments',
          actual: await page.locator('.sky-summary-moment').count(),
          expected: 0,
        })
        assert({
          given: 'summary reading, navigation, and refreshes',
          should: 'raise no browser errors',
          actual: errors,
          expected: [],
        })

        const unavailable = await page.context().newPage()
        const pendingRead = Promise.withResolvers<void>()
        try {
          await unavailable.route(`${origin}/day/${SUMMARY_DAY.ymd}`, async (route) => {
            await pendingRead.promise
            await route.fulfill({ status: 503, json: { error: 'The test day is unavailable.' } })
          })
          await unavailable.goto(`${origin}/${SUMMARY_DAY.ymd}?view=record`)
          await unavailable.waitForFunction(() => document.title === 'sky · 2025-04-07 · Day record')
          const loadingTitle = await unavailable.title()
          const failedRead = unavailable.waitForResponse(
            (response) => response.url() === `${origin}/day/${SUMMARY_DAY.ymd}` && response.status() === 503,
          )
          pendingRead.resolve()
          await failedRead
          await unavailable.waitForResponse((response) => new URL(response.url()).pathname === '/chat')
          assert({
            given: 'a direct record link whose day is loading and then unavailable, while the shell refreshes',
            should: 'keep the requested day and view in the tab title',
            actual: { loading: loadingTitle, unavailable: await unavailable.title() },
            expected: { loading: 'sky · 2025-04-07 · Day record', unavailable: 'sky · 2025-04-07 · Day record' },
          })
        } finally {
          pendingRead.resolve()
          await unavailable.close()
        }
      },
    )
  },
)
