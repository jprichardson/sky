import { readFile, writeFile } from 'node:fs/promises'
import type { Page } from 'playwright'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { linkTo, startWorker, waitForStorage } from './httpOfflineE2eTestHelpers.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const DAY = new PlainDate('2030-04-08')
const YESTERDAY = DAY.addDays(-1)
const OUTLINE = 'Review the Atlas outline'
const NOTE = 'Draft the release note'
const HOTEL = 'Book the hotel'
const WATER = 'Drink water'
const CONTENT = `---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- ${OUTLINE}\n- ${NOTE}\n\n## Reminders\n\n- ${WATER}\n`
const fixture = {
  initialMarkdown: CONTENT,
  tempPrefix: 'sky-offline-changes-',
  file: `time/${dayFile(DAY)}`,
  day: true,
  now: new ZonedDateTime(`${DAY.ymd}T10:00:00`, 'UTC'),
}

const row = (page: Page, text: string) => page.locator('.sky-prow').filter({ hasText: text })
const tick = (page: Page, text: string) => row(page, text).getByRole('button', { name: 'Mark done', exact: true })
const line = (page: Page) => page.locator('.sky-day-statusline[data-out-of-reach]')
const lineWords = async (page: Page) => (await line(page).innerText()).replace(/\s+/g, ' ')
const waitingRows = (page: Page) => page.locator('.sky-prow').filter({ has: page.locator('.sky-pchip[data-waiting]') })

/** Today opened once with the Mac in reach, then again with the connection cut: the saved day. */
async function openSavedDay(page: Page, origin: string, cut: () => void): Promise<void> {
  await page.goto(`${origin}/`)
  await tick(page, OUTLINE).waitFor()
  await startWorker(page)
  cut()
  await page.reload()
  await line(page).waitFor()
}

test(
  {
    name: 'a tick and a new to-do made out of reach show at once and reach the day file when the Mac answers',
    timeout: 90000,
  },
  async (t) => {
    await runWysiwygE2e(t, fixture, async ({ page, origin, file }) => {
      const link = await linkTo(origin)
      try {
        await openSavedDay(page, link.origin, () => link.set('down'))
        await tick(page, OUTLINE).click()
        await page.getByRole('button', { name: /^Completed ·/ }).click()
        await row(page, OUTLINE).getByRole('button', { name: 'Mark not done', exact: true }).waitFor()

        await tick(page, WATER).click()
        await row(page, WATER).waitFor({ state: 'detached' })
        const cleared = await lineWords(page)
        // The notice for the reminder takes the earlier tick's place once its row has folded away.
        await page
          .locator('.sky-undo')
          .filter({ hasText: 'Reminder cleared' })
          .getByRole('button', { name: 'Undo', exact: true })
          .click()
        await row(page, WATER).waitFor()
        assert({
          given: 'a reminder ticked out of reach, then Undo',
          should: 'clear it as one more change waiting, and take that change back',
          actual: [cleared, await lineWords(page)],
          expected: [
            'Can’t reach your Mac · saved 2030-04-08 10:00 2 changes waiting',
            'Can’t reach your Mac · saved 2030-04-08 10:00 1 change waiting',
          ],
        })

        await page.getByRole('button', { name: 'Add a to-do', exact: true }).click()
        await page.getByRole('textbox', { name: 'Item text', exact: true }).fill(HOTEL)
        await page.keyboard.press('Enter')
        await row(page, HOTEL).waitFor()
        assert({
          given: 'a box ticked and a to-do added with no connection to the Mac',
          should: 'show both at once, marked as waiting, with the day file as it was',
          actual: [await lineWords(page), await waitingRows(page).count(), await readFile(file, 'utf8')],
          expected: ['Can’t reach your Mac · saved 2030-04-08 10:00 2 changes waiting', 2, CONTENT],
        })

        await page.reload()
        await row(page, HOTEL).waitFor()
        assert({
          given: 'the app opened again, still out of reach',
          should: 'still show both changes waiting',
          actual: [await lineWords(page), await tick(page, OUTLINE).count(), await tick(page, HOTEL).count()],
          expected: ['Can’t reach your Mac · saved 2030-04-08 10:00 2 changes waiting', 0, 1],
        })

        // No reload: the page hears the Mac again and sends what waited.
        link.set('up')
        await line(page).waitFor({ state: 'detached', timeout: 30000 })
        await page.waitForFunction(() => !document.querySelector('.sky-pchip[data-waiting]'), null, { timeout: 30000 })
        const saved = await readFile(file, 'utf8')
        assert({
          given: 'the Mac in reach again',
          should: 'send both in order, so the day file holds the tick and the new to-do, and nothing waits',
          actual: [
            saved.includes(`~~${OUTLINE}~~`),
            saved.includes(`- ${HOTEL}`),
            saved.includes(`- ${NOTE}`),
            saved.includes(`- ${WATER}`),
          ],
          expected: [true, true, true, true],
        })
        await row(page, HOTEL).getByRole('button', { name: 'Mark done', exact: true }).waitFor()
        assert({
          given: 'the day as the Mac now has it',
          should: 'show the new to-do as an ordinary row',
          actual: [await waitingRows(page).count(), await page.locator('.sky-waiting-problems').count()],
          expected: [0, 0],
        })
      } finally {
        await link.close()
      }
    })
  },
)

test(
  { name: 'a tick the Mac refuses is kept, named with why, and dropped only by the person', timeout: 90000 },
  async (t) => {
    await runWysiwygE2e(t, fixture, async ({ page, origin, file }) => {
      const link = await linkTo(origin)
      try {
        await openSavedDay(page, link.origin, () => link.set('down'))
        await tick(page, OUTLINE).click()
        await page.getByRole('button', { name: /^Completed ·/ }).waitFor()
        // Meanwhile, on the Mac, that to-do's words change.
        const changed = CONTENT.replace(OUTLINE, `${OUTLINE}, with the team`)
        await writeFile(file, changed)

        link.set('up')
        const notice = page.locator('.sky-waiting-problems')
        await notice.waitFor({ timeout: 30000 })
        assert({
          given: 'a tick made out of reach for a to-do that changed on the Mac in the meantime',
          should: 'leave the day file alone and say which change was not saved, and why',
          actual: [(await notice.innerText()).replace(/\s+/g, ' '), await readFile(file, 'utf8')],
          expected: [
            `1 change made while your Mac was out of reach was not saved Tick “${OUTLINE}” It changed on your Mac in the meantime. Dismiss`,
            changed,
          ],
        })
        await tick(page, `${OUTLINE}, with the team`).waitFor()

        await notice.getByRole('button', { name: 'Dismiss', exact: true }).click()
        await notice.waitFor({ state: 'detached' })
        await page.reload()
        await tick(page, `${OUTLINE}, with the team`).waitFor()
        assert({
          given: 'the notice dismissed, and the page opened again',
          should: 'not bring it back',
          actual: await notice.count(),
          expected: 0,
        })
      } finally {
        await link.close()
      }
    })
  },
)

test(
  { name: 'a to-do added out of reach to a day that then gets its summary can go to today instead', timeout: 90000 },
  async (t) => {
    const earlier = {
      [`time/${dayFile(YESTERDAY)}`]: `---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- ${NOTE}\n`,
    }
    await runWysiwygE2e(t, { ...fixture, files: earlier }, async ({ page, origin, file }) => {
      const link = await linkTo(origin)
      try {
        await page.goto(`${link.origin}/`)
        await tick(page, OUTLINE).waitFor()
        await startWorker(page)
        // Yesterday's page, read once with the Mac in reach, so that day is saved on the device too.
        await page.goto(`${link.origin}/${YESTERDAY.ymd}`)
        await tick(page, NOTE).waitFor()
        link.set('down')
        await page.reload()
        await line(page).waitFor()
        await page.getByRole('button', { name: 'Add a to-do', exact: true }).click()
        await page.getByRole('textbox', { name: 'Item text', exact: true }).fill(HOTEL)
        await page.keyboard.press('Enter')
        await row(page, HOTEL).waitFor()
        // Meanwhile, on the Mac, yesterday is reviewed and gets its summary.
        const yesterdayFile = file.replace(dayFile(DAY), dayFile(YESTERDAY))
        await writeFile(daySummaryPath(yesterdayFile), '# Summary\n\nAtlas planning moved forward.\n')

        link.set('up')
        const notice = page.locator('.sky-waiting-problems')
        await notice.waitFor({ timeout: 30000 })
        assert({
          given: 'a to-do added out of reach to a day that got its summary in the meantime',
          should: 'leave that day alone, say why the to-do was not saved, and offer today for it',
          actual: [
            (await notice.innerText()).replace(/\s+/g, ' '),
            (await readFile(yesterdayFile, 'utf8')).includes(HOTEL),
          ],
          expected: [
            `1 change made while your Mac was out of reach was not saved Add “${HOTEL}” on ${YESTERDAY.ymd} That day has its summary now, so it can no longer change. Add to today Dismiss`,
            false,
          ],
        })

        await notice.getByRole('button', { name: 'Add to today', exact: true }).click()
        await notice.waitFor({ state: 'detached', timeout: 30000 })
        // A service worker can win the send lock. Its request has no page
        // response event, so check both ends of the actual delivery instead.
        await waitForStorage(
          page,
          () =>
            page.evaluate(async () => {
              const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('changes')
              const file = await (await dir.getFileHandle('waiting.json')).getFile()
              return (await file.text()) === '[]'
            }),
          'The addition to today was never confirmed on this device.',
        )
        assert({
          given: 'Add to today',
          should: 'put the to-do on the open day and leave nothing waiting',
          actual: [(await readFile(file, 'utf8')).split(`- ${HOTEL}`).length - 1, await waitingRows(page).count()],
          expected: [1, 0],
        })
      } finally {
        await link.close()
      }
    })
  },
)
