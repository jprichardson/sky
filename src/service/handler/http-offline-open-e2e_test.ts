import { readFile } from 'node:fs/promises'
import type { Page } from 'playwright'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { SILENT_MS } from '../../web/client/offline/savedApp.ts'
import { linkTo, startWorker } from './httpOfflineE2eTestHelpers.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const DAY = new PlainDate('2030-04-08')
const TODO = 'Review the Atlas outline'
const fixture = {
  initialMarkdown: `---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- ${TODO}\n`,
  tempPrefix: 'sky-offline-open-',
  file: `time/${dayFile(DAY)}`,
  day: true,
  now: new ZonedDateTime(`${DAY.ymd}T10:00:00`, 'UTC'),
}

/** The frame every page shares, drawn with the app's own stylesheet. */
async function frameShown(page: Page): Promise<boolean> {
  await page.locator('.sky-app nav.sky-side').waitFor({ state: 'attached' })
  return page.evaluate(() =>
    [...document.styleSheets].some((sheet) => sheet.href?.endsWith('/_assets/main.css') && sheet.cssRules.length > 0),
  )
}

test({ name: 'the app opens from its saved copy while the Mac is out of reach', timeout: 60000 }, async (t) => {
  await runWysiwygE2e(t, fixture, async ({ page, origin }) => {
    const link = await linkTo(origin)
    try {
      await page.goto(`${link.origin}/`)
      await page.getByText(TODO, { exact: true }).waitFor()
      await startWorker(page)

      link.set('down')
      await page.reload()
      await page.getByText(TODO, { exact: true }).waitFor()
      assert({
        given: 'no connection to the Mac, on the start page',
        should: 'open the app from its saved copy, on the open day as last saved',
        actual: [await frameShown(page), await page.title()],
        expected: [true, 'sky · Monday, April 8, 2030 · Day record'],
      })

      await page.goto(`${link.origin}/${DAY.ymd}`)
      assert({
        given: 'no connection to the Mac, on a page this device never read',
        should: 'open that page from the same saved app, at its own address, with nothing to show yet',
        actual: [await frameShown(page), await page.title(), page.url(), await page.getByText(TODO).count()],
        expected: [true, `sky · ${DAY.ymd}`, `${link.origin}/${DAY.ymd}`, 0],
      })

      link.set('silent')
      const asked = performance.now()
      await page.goto(`${link.origin}/`)
      const shown = await frameShown(page)
      const shell = performance.now() - asked
      await page.getByText(TODO, { exact: true }).waitFor()
      const waited = performance.now() - asked
      assert({
        given: 'a Mac that takes the connection and never answers',
        should: 'open the staged shell immediately and give the day read its silence limit before showing a saved copy',
        actual: [shown, shell < SILENT_MS, waited >= SILENT_MS - 100, waited < 20000],
        expected: [true, true, true, true],
      })

      link.set('up')
      await page.reload()
      await page.getByText(TODO, { exact: true }).waitFor()
      assert({
        given: 'the Mac in reach again',
        should: 'open the app and the day from the Mac',
        actual: [await frameShown(page), await page.locator('[data-out-of-reach]').count()],
        expected: [true, 0],
      })
    } finally {
      await link.close()
    }
  })
})

test({ name: 'Today shows the day as last saved until the Mac answers again', timeout: 60000 }, async (t) => {
  await runWysiwygE2e(t, fixture, async ({ page, origin, file }) => {
    const link = await linkTo(origin)
    try {
      await page.goto(`${link.origin}/`)
      const tick = page
        .locator('.sky-prow')
        .filter({ hasText: TODO })
        .getByRole('button', { name: 'Mark done', exact: true })
      const organize = page.getByRole('button', { name: 'Organize', exact: true })
      const fromNext = page.getByRole('button', { name: 'From next lists', exact: true })
      await tick.waitFor()
      await organize.waitFor()
      await fromNext.waitFor()
      await startWorker(page)

      link.set('down')
      await page.reload()
      await page.getByText(TODO, { exact: true }).waitFor()
      const line = page.locator('.sky-day-statusline[data-out-of-reach]')
      assert({
        given: 'no connection to the Mac, on Today',
        should:
          'show the day as last saved, say so with the time the Mac gave it, and offer nothing that needs the Mac',
        actual: [(await line.innerText()).replace(/\s+/g, ' '), await organize.count(), await fromNext.count()],
        expected: ['Can’t reach your Mac · saved 2030-04-08 10:00', 0, 0],
      })

      // No reload: the page hears the Mac again by itself.
      link.set('up')
      await line.waitFor({ state: 'detached', timeout: 30000 })
      const saved = page.waitForResponse(
        (response) => response.url() === `${link.origin}/day/${DAY.ymd}/item` && response.ok(),
      )
      await tick.click()
      await saved
      assert({
        given: 'the Mac in reach again, on the same page',
        should: 'drop the line and take a tick that lands in the day file',
        actual: (await readFile(file, 'utf8')).includes(`~~${TODO}~~`),
        expected: true,
      })
    } finally {
      await link.close()
    }
  })
})
