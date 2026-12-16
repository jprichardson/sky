import { readFile, readdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { Page } from 'playwright'
import type { MIDraft, MIDraftInput, MISuggestion, MostImportantAI } from '#lib/mostImportant/types.ts'
import {
  type NeedsResponseHost,
  type NeedsResponseItem,
  type NeedsResponseList,
  sortNeedsResponseItems,
} from '#lib/needsResponse/mod.ts'
import { exists } from '#shared/fs/mod.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { holding } from '../activity.ts'
import { replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { composerDraft, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const DAY = new PlainDate('2026-01-27')
const FILE = path.posix.join('time', dayFile(DAY))
const BRIEF = path.posix.join('time', dayDir(DAY), 'brief.md')
const EDIT_CONTENT = `---
started: 08:00
ended:
tz: America/Chicago
---

# A sample day

## Professional Todos

- Review the outline
  Keep this note with the task.
- Read [Atlas brief](brief.md)
- ~~Send the checklist~~

## Personal Commitments

- 09:30 > Call Jane Doe

## Reminders

- Water the plants
`

const EMPTY = '---\nstarted: 08:00\nended:\ntz: America/Chicago\n---\n\n# 2026-01-27\n'

/** The day file once `wanted` holds of it: a row can show an edit before the save it sent lands on disk. */
async function settled(file: string, wanted: (text: string) => boolean): Promise<string> {
  let text = ''
  for (let tries = 0; tries < 200; tries++) {
    text = await readFile(file, 'utf8').catch(() => '')
    if (wanted(text)) return text
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return text
}

test(
  {
    name: 'day quick edits carry drafts into Details, preserve links and completion, offer Undo, and protect drafts on failure',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EDIT_CONTENT,
        file: FILE,
        tempPrefix: 'day-edit-browser-',
        files: { [BRIEF]: '# Atlas brief\n' },
        day: true,
      },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1500, height: 1000 })
        await page.goto(`${origin}/${DAY.ymd}?view=record`)
        const row = (text: string) => page.locator('.sky-prow').filter({ hasText: text })
        const input = page.getByRole('textbox', { name: 'Item text', exact: true })

        // Escape cancels without touching disk.
        await row('Review the outline').locator('.sky-ptext').dblclick()
        await input.fill('An unsaved draft')
        await input.press('Escape')
        await input.waitFor({ state: 'detached' })
        assert({
          given: 'Escape from an inline edit',
          should: 'leave the original file intact',
          actual: await readFile(file, 'utf8'),
          expected: EDIT_CONTENT,
        })

        // Inline edit -> Details -> validation -> reschedule -> Undo.
        await row('Review the outline').locator('.sky-ptext').dblclick()
        await input.fill('Review the revised outline')
        assert({
          given: 'an unsaved inline edit',
          should: 'keep the file unchanged',
          actual: await readFile(file, 'utf8'),
          expected: EDIT_CONTENT,
        })
        await page.locator('.sky-item-inline-actions').getByRole('button', { name: 'Details', exact: true }).click()
        await page.getByRole('dialog', { name: 'Item details' }).waitFor()
        assert({
          given: 'an inline draft opened in Details',
          should: 'carry the text into the full editor',
          actual: await input.inputValue(),
          expected: 'Review the revised outline',
        })
        await page.getByRole('button', { name: 'Add a time', exact: true }).click()
        await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        await page.getByRole('alert').filter({ hasText: 'Enter a time' }).waitFor()
        await page.getByRole('textbox', { name: 'Time', exact: true }).fill('25:30')
        await page.getByRole('combobox', { name: 'Category', exact: true }).click()
        await page.getByRole('option', { name: 'Personal', exact: true }).click()
        await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        await page.getByRole('dialog').waitFor({ state: 'detached' })
        await row('Review the revised outline').waitFor()
        assert({
          given: 'a quick text edit expanded into rescheduling',
          should: 'save the entire task in its new section with notes intact',
          actual: (await settled(file, (text) => text.includes('- 25:30 > Review the revised outline'))).includes(
            '- 25:30 > Review the revised outline\n  Keep this note with the task.',
          ),
          expected: true,
        })
        await page.locator('.sky-item-edit-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await row('Review the outline').waitFor()
        assert({
          given: 'Undo immediately after editing',
          should: 'restore the original file',
          actual: await settled(file, (text) => text === EDIT_CONTENT),
          expected: EDIT_CONTENT,
        })

        // Rename completed task and edit Markdown link.
        await page.getByRole('button', { name: /^Completed ·/ }).click()
        await row('Send the checklist').locator('.sky-ptext').dblclick()
        await input.fill('Send the final checklist')
        await input.press('Enter')
        await row('Send the final checklist').waitFor()
        assert({
          given: 'renaming a completed task',
          should: 'keep completion',
          actual: (await settled(file, (text) => text.includes('Send the final checklist'))).includes(
            '- ~~Send the final checklist~~',
          ),
          expected: true,
        })
        await row('Read Atlas brief').getByRole('button', { name: 'Item details', exact: true }).click()
        assert({
          given: 'a linked item opened through Details',
          should: 'retain the editable Markdown link',
          actual: await input.inputValue(),
          expected: 'Read [Atlas brief](brief.md)',
        })
        await input.fill('Read [Atlas launch brief](brief.md)')
        await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        await page.getByRole('dialog').waitFor({ state: 'detached' })
        await page.getByRole('link', { name: 'Read Atlas launch brief', exact: true }).click()
        await page.waitForURL(`**/explorer/${BRIEF}`)
        assert({
          given: 'the edited link opened',
          should: 'navigate normally without browser errors',
          actual: errors,
          expected: [],
        })

        // Return to day, verify write failure and summarized 409 retain drafts.
        await page.goBack()
        await row('Review the outline').waitFor()
        await row('Review the outline').locator('.sky-ptext').dblclick()
        await input.fill('Keep this draft')
        await page.route('**/item/edit', (route) => route.abort(), { times: 1 })
        await input.press('Enter')
        await page.locator('.sky-item-inline .sky-plan-error').waitFor()
        assert({
          given: 'a network failure while saving',
          should: 'retain the draft for retry',
          actual: await input.inputValue(),
          expected: 'Keep this draft',
        })
        const current = await readFile(file, 'utf8')
        await writeFile(file, current.replace('ended:\n', 'ended: 13.5h\n'))
        await writeFile(daySummaryPath(file), '# Summary\n')
        await input.press('Enter')
        await page.getByRole('dialog', { name: 'Item details' }).waitFor()
        assert({
          given: 'a summary saved while an edit is open',
          should: 'preserve a copyable draft and disable saving',
          actual: {
            text: await input.inputValue(),
            disabled: await page.getByRole('button', { name: 'Save changes', exact: true }).isDisabled(),
          },
          expected: { text: 'Keep this draft', disabled: true },
        })
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await page.getByRole('dialog').waitFor({ state: 'detached' })
        assert({
          given: 'returning to a summarized day',
          should: 'show no editing actions',
          actual: await page.locator('.sky-prow button').count(),
          expected: 0,
        })
        const unexpected = errors.filter(
          (error) => !error.includes('net::ERR_FAILED') && !error.includes('409 (Conflict)'),
        )
        assert({
          given: 'expected failed requests',
          should: 'have no other browser errors',
          actual: unexpected,
          expected: [],
        })
        errors.splice(0, errors.length, ...unexpected)
      },
    )
  },
)

test(
  { name: 'mobile tap edits inline, Details is reachable, and the sheet fits above the keyboard', timeout: 45000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: EDIT_CONTENT, file: FILE, tempPrefix: 'day-edit-touch-', day: true },
      async ({ page: desktop, origin, file, errors }) => {
        const context = await desktop
          .context()
          .browser()!
          .newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
        try {
          const page = await context.newPage()
          page.on('pageerror', (error) => errors.push(error.message))
          await page.goto(`${origin}/${DAY.ymd}?view=record`)
          const row = page.locator('.sky-prow').filter({ hasText: 'Water the plants' })
          const details = row.getByRole('button', { name: 'Item details', exact: true })
          assert({
            given: 'a touch device with no hover',
            should: 'show a finger-sized Details control',
            actual: await details.evaluate((button) => ({
              opacity: getComputedStyle(button).opacity,
              width: button.getBoundingClientRect().width,
              height: button.getBoundingClientRect().height,
            })),
            expected: { opacity: '1', width: 44, height: 44 },
          })
          await row.locator('.sky-ptext').tap()
          const input = page.getByRole('textbox', { name: 'Item text', exact: true })
          await input.fill('Water the garden before breakfast')
          await page.evaluate(() => {
            Object.defineProperties(window.visualViewport!, {
              height: { configurable: true, value: 420 },
              offsetTop: { configurable: true, value: 60 },
            })
            window.visualViewport!.dispatchEvent(new Event('resize'))
          })
          await page.waitForFunction(() => {
            const input = document.querySelector('.sky-item-inline textarea')?.getBoundingClientRect()
            const toolbar = document.querySelector('.sky-item-mobile-actions')?.getBoundingClientRect()
            return input && toolbar && input.top >= 60 && input.bottom <= toolbar.top && toolbar.bottom <= 480
          })
          await page.locator('.sky-item-mobile-actions').getByRole('button', { name: 'Details', exact: true }).tap()
          await page.getByRole('dialog', { name: 'Item details' }).waitFor()
          assert({
            given: 'a mobile inline draft expanded into the sheet',
            should: 'retain the text',
            actual: await input.inputValue(),
            expected: 'Water the garden before breakfast',
          })
          // Headless browsers do not display an OS keyboard. Model its reduced visual viewport.
          await page.evaluate(() => {
            Object.defineProperties(window.visualViewport!, {
              height: { configurable: true, value: 420 },
              offsetTop: { configurable: true, value: 60 },
            })
            window.visualViewport!.dispatchEvent(new Event('resize'))
          })
          await page.waitForFunction(() => {
            const save = [...document.querySelectorAll('button')].find(
              (button) => button.textContent === 'Save changes',
            )
            const bounds = save?.getBoundingClientRect()
            return bounds && bounds.top >= 60 && bounds.bottom <= 480
          })
          assert({
            given: 'the keyboard reducing and panning the visible viewport',
            should: 'keep the save action visible without horizontal overflow',
            actual: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            expected: false,
          })
          await page.getByRole('button', { name: 'Save changes', exact: true }).tap()
          await page.getByRole('dialog').waitFor({ state: 'detached' })
          await page.locator('.sky-prow').filter({ hasText: 'Water the garden before breakfast' }).waitFor()
          assert({
            given: 'a mobile edit saved from the sheet',
            should: 'write the new reminder',
            actual: (await settled(file, (text) => text.includes('Water the garden before breakfast'))).includes(
              '- Water the garden before breakfast',
            ),
            expected: true,
          })
          assert({ given: 'both mobile edit paths', should: 'produce no browser errors', actual: errors, expected: [] })
        } finally {
          await context.close()
        }
      },
    )
  },
)

test(
  {
    name: 'Done today adds timed entries, prefills notebook clock, validates duration, classifies meetings, and supports Undo',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: EMPTY, tempPrefix: 'day-complete-', file: FILE, day: true },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1500, height: 900 })
        // The notebook clock, scripted: past midnight on the day under way, then on another day.
        let clockDay = DAY.ymd
        await page.route('**/clock/_api/now', (route) =>
          route.fulfill({
            json: {
              notebook: { date: clockDay, time: '25:10', timezone: 'America/Chicago' },
              system: { date: DAY.addDays(1).ymd, time: '01:10', timezone: 'America/Chicago' },
            },
          }),
        )
        await page.goto(`${origin}/${DAY.ymd}?view=record`)
        const block = page.locator('.sky-block').filter({ has: page.locator('.sky-bhead', { hasText: 'Done today' }) })
        const add = block.getByRole('button', { name: 'Add entry', exact: true })
        await add.click()
        const form = block.getByRole('form', { name: 'Add entry', exact: true })
        const time = form.getByRole('textbox', { name: 'Entry time' })
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[aria-label="Entry time"]')?.value)
        const started = await time.inputValue()

        // Clearing time triggers validation; saving adds Personal Complete with Undo back to EMPTY.
        const text = form.getByRole('textbox', { name: 'Item text', exact: true })
        await time.fill('')
        await text.fill('Activity/Walk: Park loop')
        await add.click()
        await form.getByRole('alert').filter({ hasText: 'Enter a time' }).waitFor()
        await time.fill('9:30')
        await form.getByRole('combobox', { name: 'Category', exact: true }).click()
        await page.getByRole('option', { name: 'Personal', exact: true }).click()
        await add.click()
        const walkRow = block.locator('.sky-prow').filter({ hasText: 'Activity/Walk: Park loop' })
        await walkRow.waitFor()
        const walkContent = DayDocument.fromMarkdown(await readFile(file, 'utf8'))
        const walkOverflow: boolean[] = []
        for (const width of [1500, 390]) {
          await page.setViewportSize({ width, height: 900 })
          walkOverflow.push(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
        }
        await page.setViewportSize({ width: 1500, height: 900 })
        assert({
          given: 'Done today has no entries and the first entry is added through its form',
          should: 'start at the notebook clock and save directly to Personal Complete without checkbox or overflow',
          actual: {
            started,
            entries: walkContent.lists.find((list) => list.title === 'Personal Complete')?.items,
            commitments: walkContent.lists.some((list) => list.title.endsWith('Commitments')),
            checkbox: await walkRow.getByRole('checkbox').count(),
            category: await walkRow.locator('.sky-pchip').innerText(),
            overflow: walkOverflow,
          },
          expected: {
            started: '25:10',
            entries: ['09:30 > Activity/Walk: Park loop'],
            commitments: false,
            checkbox: 0,
            category: 'Personal',
            overflow: [false, false],
          },
        })
        await page.locator('.sky-plan-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await walkRow.waitFor({ state: 'detached' })
        await add.waitFor()
        assert({
          given: 'Undo of the first entry',
          should: 'restore the original day and keep the add action available',
          actual: await readFile(file, 'utf8'),
          expected: EMPTY,
        })

        // Duration validation and formatted display.
        await add.click()
        await text.fill('Garden -> Planted the beds')
        await time.fill('9:30')
        const length = form.getByRole('textbox', { name: 'Duration' })
        await length.fill('90')
        await add.click()
        await form.getByRole('alert').filter({ hasText: 'how long it took' }).waitFor()
        await length.fill('1h 30m')
        await add.click()
        const gardenRow = block.locator('.sky-prow').filter({ hasText: 'Garden -> Planted the beds' })
        await gardenRow.waitFor()
        await page.locator('.sky-plan-undo').getByRole('button', { name: 'Dismiss notification' }).click()
        assert({
          given: 'a changed time and a length typed as 1h 30m after bare-number refusal',
          should: 'save and show the length on the row',
          actual: {
            entries: DayDocument.fromMarkdown(await readFile(file, 'utf8')).lists.find(
              (list) => list.title === 'Professional Complete',
            )?.items,
            time: await gardenRow.locator('.sky-when').innerText(),
            words: await gardenRow.locator('.sky-done-text').evaluate((element) => element.firstChild?.textContent),
            length: await gardenRow.locator('.sky-entry-length').innerText(),
          },
          expected: {
            entries: ['09:30(90m) > Garden -> Planted the beds'],
            time: '9:30',
            words: 'Garden -> Planted the beds',
            length: '1 hour 30 min',
          },
        })

        // Next-day notebook clock leaves entry time blank.
        clockDay = DAY.addDays(1).ymd
        const asked = page.waitForResponse('**/clock/_api/now')
        await add.click()
        await (await asked).finished()
        assert({
          given: 'the notebook clock already on the next day',
          should: 'leave this day’s entry time for the person to fill',
          actual: { started: await time.inputValue(), errors },
          expected: { started: '', errors: [] },
        })

        // Manual In Person meeting classifies into Meetings, supports Undo, and survives reload + Back.
        const beforeMeeting = await readFile(file, 'utf8')
        await text.fill('Jane Doe In Person -> Reviewed the launch plan')
        await time.fill('10:15')
        await length.fill('45m')
        await add.click()
        const meetings = page.locator('.sky-block').filter({ has: page.locator('.sky-bhead', { hasText: 'Meetings' }) })
        const meeting = meetings.getByRole('link', { name: 'Jane Doe In Person', exact: true })
        await meeting.waitFor()
        assert({
          given: 'a manual In Person meeting with a duration added from Done today',
          should: 'show its notes and duration in Meetings without duplicating it in Done today',
          actual: {
            saved: (await readFile(file, 'utf8')).includes(
              '- 10:15(45m) > Jane Doe In Person -> Reviewed the launch plan',
            ),
            notes: await meetings.getByText('Reviewed the launch plan', { exact: true }).isVisible(),
            duration: await meetings.getByText('45 min', { exact: true }).isVisible(),
            done: await block.getByText('Jane Doe In Person -> Reviewed the launch plan', { exact: true }).count(),
            overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          },
          expected: { saved: true, notes: true, duration: true, done: 0, overflow: false },
        })
        await page.locator('.sky-plan-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await meeting.waitFor({ state: 'detached' })
        assert({
          given: 'Undo after the completed entry was classified as a meeting',
          should: 'remove that entry and preserve the earlier ordinary activity',
          actual: await readFile(file, 'utf8'),
          expected: beforeMeeting,
        })

        await add.click()
        await text.fill('Jane Doe In Person -> Reviewed the launch plan')
        await time.fill('10:15')
        await length.fill('45m')
        await add.click()
        await meeting.waitFor()

        // Extended-hours entry persists across reload, Back navigation, and summarization.
        await add.click()
        await text.fill('Research: Read the brief')
        await time.fill('25:30')
        await form.getByRole('combobox', { name: 'Category', exact: true }).click()
        await page.getByRole('option', { name: 'Professional', exact: true }).click()
        await text.press('Enter')
        const saved = block.locator('.sky-prow').filter({ hasText: 'Research: Read the brief' })
        await saved.waitFor()
        await page.reload()
        await meeting.waitFor()
        await saved.waitFor()
        await page.waitForFunction(() => document.title.includes('January 27, 2026'))
        const meetingPageTitle = await page.title()
        await page.goto(`${origin}/${DAY.addDays(1).ymd}`)
        await page.waitForFunction(() => document.title.includes('January 28, 2026'))
        await page.goBack()
        await meeting.waitFor()
        const ended = (await readFile(file, 'utf8')).replace('ended:', 'ended: 26:00')
        await writeFile(file, ended)
        await writeFile(daySummaryPath(file), '# Summary\n')
        await page.reload()
        await page.locator('.sky-day-summarized').waitFor()
        assert({
          given: 'saved manual meeting and extended-hours entry after Back navigation and summarizing the day',
          should: 'retain the records, keep the day title, and hide Add entry once summarized',
          actual: {
            title: meetingPageTitle,
            entries: DayDocument.fromMarkdown(ended)
              .lists.find((list) => list.title === 'Professional Complete')
              ?.items.includes('25:30 > Research: Read the brief'),
            visible: await saved.count(),
            add: await add.count(),
            errors,
          },
          expected: {
            title: 'sky · Tuesday, January 27, 2026 · Day record',
            entries: true,
            visible: 1,
            add: 0,
            errors: [],
          },
        })
      },
    )
  },
)

const PLANNING_EMPTY =
  '---\nstarted: 08:00\nended:\ntz: America/Chicago\n---\n\n# 2026-01-27\n\n## Notes\n\nA sample day.\n'
const NEXT =
  '# Professional\n\n## Next\n\n- Read [Atlas brief][brief]\n- Review the outline\n\n[brief]: ../projects/Atlas/launch%20brief.md#summary "Launch details"\n'
const PERSONAL = '# Personal\n\n## Next\n\n- Water the plants\n'

test(
  {
    name: 'Next picker and day composers move/add todos, reminders and commitments with Undo on desktop and mobile',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: PLANNING_EMPTY,
        tempPrefix: 'day-planning-',
        file: FILE,
        day: true,
        files: {
          'time/next-professional.md': NEXT,
          'time/next-personal.md': PERSONAL,
          'time/schedule-professional.md': '# Schedule\n\n## 2026-01-27\n\n- 09:30 > A scheduled meeting\n',
          'projects/Atlas/launch brief.md': '# Atlas\n\nA sample brief.\n',
        },
      },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1500, height: 1000 })
        await page.goto(`${origin}/${DAY.ymd}?view=record`)

        // Next picker: inline delete + Undo, checked preservation across delete, multi-source move + link + mobile Undo.
        await page.getByRole('button', { name: 'From next lists', exact: true }).click()
        let dialog = page.getByRole('dialog')
        const outlineRow = dialog.locator('.sky-next-option-row', { hasText: 'Review the outline' })
        await outlineRow.hover()
        const outlineDelete = outlineRow.getByRole('button', { name: 'Delete Review the outline', exact: true })
        const [labelBox, deleteBox] = await Promise.all([
          outlineRow.locator('.mantine-Checkbox-label').boundingBox(),
          outlineDelete.boundingBox(),
        ])
        assert({
          given: 'a short Next list item on desktop',
          should: 'place the × button directly after the item text rather than at the far dialog edge',
          actual: Boolean(labelBox && deleteBox && deleteBox.x - (labelBox.x + labelBox.width) < 32),
          expected: true,
        })
        await outlineDelete.click()
        await outlineRow.waitFor({ state: 'detached' })
        await dialog.locator('.sky-next-undo').getByText('Deleted — “Review the outline”', { exact: true }).waitFor()
        const root = path.resolve(file, ...FILE.split('/').map(() => '..'))
        assert({
          given: 'deleting an item with × inside From next lists',
          should: 'remove it from the open picker and file, keep the dialog open, and offer inline Undo',
          actual: [
            (await readFile(path.join(root, 'time/next-professional.md'), 'utf8')).includes('Review the outline'),
            await dialog.isVisible(),
          ],
          expected: [false, true],
        })
        await dialog.locator('.sky-next-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await outlineRow.waitFor()
        assert({
          given: 'Undo inside From next lists',
          should: 'restore the deleted item immediately in the picker and source file',
          actual: await readFile(path.join(root, 'time/next-professional.md'), 'utf8'),
          expected: NEXT,
        })
        await dialog.getByRole('checkbox', { name: 'Review the outline', exact: true }).check()
        const briefRow = dialog.locator('.sky-next-option-row', { hasText: 'Read Atlas brief' })
        await briefRow.hover()
        await briefRow.getByRole('button', { name: 'Delete Read Atlas brief', exact: true }).click()
        await briefRow.waitFor({ state: 'detached' })
        assert({
          given: 'deleting an item above a checked item in the same Next list',
          should: 'keep the other checked item selected with a fresh id',
          actual: await dialog.getByRole('checkbox', { name: 'Review the outline', exact: true }).isChecked(),
          expected: true,
        })
        await dialog.locator('.sky-next-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await briefRow.waitFor()
        await dialog.getByRole('checkbox', { name: 'Review the outline', exact: true }).uncheck()
        await dialog.getByRole('checkbox', { name: 'Read Atlas brief', exact: true }).check()
        await dialog.getByRole('textbox', { name: 'Search next lists' }).fill('Water')
        await dialog.getByRole('checkbox', { name: 'Water the plants', exact: true }).check()
        await dialog.getByRole('button', { name: 'Move 2 to this day', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        const link = page.locator('.sky-ptext').getByRole('link', { name: 'Read Atlas brief', exact: true })
        await link.waitFor()
        const linkedDocument = await page.request.get(`${origin}${await link.getAttribute('href')}`)
        assert({
          given: 'a selection across both sources with a moved reference link',
          should: 'move both items and open the linked document',
          actual: [
            linkedDocument.status(),
            await link.getAttribute('href'),
            await page.locator('.sky-ptext').filter({ hasText: 'Water the plants' }).count(),
          ],
          expected: [200, '/explorer/projects/Atlas/launch%20brief.md#summary', 1],
        })
        await page.locator('.sky-plan-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await link.waitFor({ state: 'detached' })

        await page.setViewportSize({ width: 390, height: 844 })
        await page.getByRole('button', { name: 'From next lists', exact: true }).click()
        dialog = page.getByRole('dialog')
        await dialog.getByRole('textbox', { name: 'Search next lists' }).fill('')
        await dialog.getByRole('checkbox', { name: 'Water the plants', exact: true }).check()
        await dialog.getByRole('combobox', { name: 'Move to', exact: true }).click()
        await page.getByRole('option', { name: 'Reminders', exact: true }).click()
        const move = dialog.getByRole('button', { name: 'Move 1 to this day', exact: true })
        const box = await move.boundingBox()
        assert({
          given: 'the mobile Next sheet',
          should: 'offer untimed destinations and keep the action in the viewport',
          actual: [
            await dialog.getByRole('textbox', { name: 'To-do time' }).count(),
            Boolean(box && box.y >= 0 && box.y + box.height <= 844),
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          ],
          expected: [0, true, false],
        })
        await move.click()
        await dialog.waitFor({ state: 'detached' })
        await page.locator('.sky-ptext').filter({ hasText: 'Water the plants' }).waitFor()
        await page.locator('.sky-plan-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await page.locator('.sky-ptext').filter({ hasText: 'Water the plants' }).waitFor({ state: 'detached' })
        assert({
          given: 'both Next moves undone',
          should: 'restore the day and Next files without touching the schedule',
          actual: [
            await readFile(file, 'utf8'),
            await readFile(path.join(root, 'time/next-professional.md'), 'utf8'),
            await readFile(path.join(root, 'time/next-personal.md'), 'utf8'),
          ],
          expected: [PLANNING_EMPTY, NEXT, PERSONAL],
        })

        // Day composers on desktop and mobile.
        await page.setViewportSize({ width: 1500, height: 1000 })
        const text = page.getByRole('textbox', { name: 'Item text', exact: true })
        await page.getByRole('button', { name: 'Add a to-do', exact: true }).click()
        await text.fill('Review the launch outline')
        await text.press('Enter')
        await page.locator('.sky-ptext').filter({ hasText: 'Review the launch outline' }).waitFor()
        await page.getByRole('button', { name: 'Add a to-do', exact: true }).click()
        await page.getByRole('button', { name: 'Add a time', exact: true }).click()
        await text.fill('Call Jane Doe')
        await page.getByRole('button', { name: 'Add to-do', exact: true }).click()
        await page.getByRole('alert').filter({ hasText: 'Enter a time' }).waitFor()
        await page.getByRole('textbox', { name: 'To-do time' }).fill('9:30')
        await text.press('Enter')
        await page.locator('.sky-prow').filter({ hasText: 'Call Jane Doe' }).waitFor()
        assert({
          given: 'an empty day on desktop',
          should: 'add a to-do and require a commitment time',
          actual: [
            (await readFile(file, 'utf8')).includes('- Review the launch outline'),
            (await readFile(file, 'utf8')).includes('- 09:30 > Call Jane Doe'),
            await page.getByRole('button', { name: 'Add a file' }).getAttribute('title'),
          ],
          expected: [true, true, 'Add file'],
        })

        await page.setViewportSize({ width: 390, height: 844 })
        await page.getByRole('button', { name: 'Add a reminder', exact: true }).click()
        await text.fill('Leave space for a walk')
        await page.getByRole('button', { name: 'Add reminder', exact: true }).click()
        await page.locator('.sky-ptext').filter({ hasText: 'Leave space for a walk' }).waitFor()
        await page.getByRole('button', { name: 'Add a to-do', exact: true }).click()
        await text.fill('Send the handoff')
        await page.getByRole('button', { name: 'Add a time', exact: true }).click()
        await page.getByRole('textbox', { name: 'To-do time' }).fill('25:30')
        await page.getByRole('button', { name: 'Add to-do', exact: true }).click()
        await page.locator('.sky-prow').filter({ hasText: 'Send the handoff' }).waitFor()
        await page.locator('.sky-plan-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await page.locator('.sky-prow').filter({ hasText: 'Send the handoff' }).waitFor({ state: 'detached' })
        await page.getByRole('button', { name: 'Add a to-do', exact: true }).click()
        await page.getByRole('button', { name: 'Add a time', exact: true }).click()
        await text.fill('Book a desk')
        await page.getByRole('button', { name: 'Remove time' }).click()
        await page.getByRole('button', { name: 'Add to-do', exact: true }).click()
        await page.locator('.sky-prow').filter({ hasText: 'Book a desk' }).waitFor()
        const content = await readFile(file, 'utf8')
        assert({
          given: 'mobile additions, adding and removing times, and Undo',
          should: 'save the correct lists with no overflow or browser errors',
          actual: {
            reminder: content.includes('- Leave space for a walk'),
            undone: !content.includes('Send the handoff'),
            converted: content.includes('- Book a desk'),
            overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            errors,
          },
          expected: { reminder: true, undone: true, converted: true, overflow: false, errors: [] },
        })
        await page.reload()
        await page.locator('.sky-ptext').filter({ hasText: 'Book a desk' }).waitFor()

        await writeFile(file, PLANNING_EMPTY.replace('ended:', 'ended: 17:00'))
        await writeFile(daySummaryPath(file), '# Summary\n')
        await page.reload()
        await page.locator('.sky-day-summarized').waitFor()
        assert({
          given: 'the summarized day',
          should: 'hide all planning controls',
          actual: [
            await page.getByRole('button', { name: /^Add a (to-do|commitment|reminder)$/ }).count(),
            await page.getByRole('button', { name: 'From next lists' }).count(),
          ],
          expected: [0, 0],
        })
      },
    )
  },
)

test(
  {
    name: 'web composers prepare missing this-week days on desktop and next-week dates on mobile',
    timeout: 45000,
  },
  async (t) => {
    const saturday = new PlainDate('2031-03-15')
    const sunday = saturday.addDays(1)
    const monday = saturday.addDays(2)
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: PLANNING_EMPTY,
        file: `time/${dayFile(saturday)}`,
        tempPrefix: 'day-lazy-composer-',
        day: true,
        now: new ZonedDateTime('2031-03-15T08:00:00', 'UTC'),
      },
      async ({ page, origin, userDataDir, errors }) => {
        const timeDir = path.join(path.dirname(userDataDir), 'time')
        await page.setViewportSize({ width: 1500, height: 1000 })
        await page.goto(`${origin}/${sunday.ymd}`)
        await page.getByRole('button', { name: 'Add a to-do', exact: true }).click()
        await page.getByRole('textbox', { name: 'Item text', exact: true }).fill('Review Atlas')
        await page.getByRole('button', { name: 'Add to-do', exact: true }).click()
        await page.locator('.sky-ptext').filter({ hasText: 'Review Atlas' }).waitFor()
        const sundayFile = path.join(timeDir, dayFile(sunday))
        assert({
          given: 'an add on a missing day this week',
          should: 'create the day without starting it',
          actual: DayDocument.fromMarkdown(await readFile(sundayFile, 'utf8')).started,
          expected: undefined,
        })
        await page.locator('.sky-plan-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await page.locator('.sky-prow').filter({ hasText: 'Review Atlas' }).waitFor({ state: 'detached' })
        assert({
          given: 'Undo of the first item on the day',
          should: 'remove the untouched day file',
          actual: await exists(sundayFile),
          expected: false,
        })

        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(`${origin}/${monday.ymd}`)
        await page.getByRole('button', { name: 'Add a reminder', exact: true }).click()
        await page.getByRole('textbox', { name: 'Item text', exact: true }).fill('Water the plants')
        const saved = page.waitForResponse((response) => response.url().endsWith('/item/add'))
        await page.getByRole('button', { name: 'Add reminder', exact: true }).click()
        const result = (await (await saved).json()) as { undo: string }
        await page.locator('.sky-plan-undo .sky-undo-text').waitFor()
        const mondayFile = path.join(timeDir, dayFile(monday))
        assert({
          given: 'an add on a date next week on mobile',
          should: 'prepare that day without starting it, with the reminder in it',
          actual: {
            started: DayDocument.fromMarkdown(await readFile(mondayFile, 'utf8')).started,
            reminder: (await readFile(mondayFile, 'utf8')).includes('- Water the plants'),
          },
          expected: { started: undefined, reminder: true },
        })
        const undo = await page.request.post(`${origin}/day/${monday.ymd}/item/undo`, { data: { id: result.undo } })
        if (!undo.ok()) throw new Error(await undo.text())
        assert({
          given: 'Undo of the first item on that day',
          should: 'remove the untouched day file with no browser errors',
          actual: { exists: await exists(mondayFile), errors },
          expected: { exists: false, errors: [] },
        })
      },
    )
  },
)

const NOTE_DAY = new PlainDate('2026-10-28')
const NOTE_DAY_MD = `---
date: ${NOTE_DAY.ymd}
---

# **${NOTE_DAY.ymd}**

## Professional Complete

- 11:00 > Called Jamal about the pilot

## Personal Complete

-
`

test(
  {
    name: 'day note — New note files under the day, / inserts a table, and Markdown view edits the same file',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: NOTE_DAY_MD,
        file: path.posix.join('time', dayFile(NOTE_DAY)),
        day: true,
        now: new ZonedDateTime('2026-10-28T10:30:00', 'UTC'),
        tempPrefix: 'day-note-new-',
      },
      async ({ page, origin, file, errors }) => {
        // The calendar stays out of the test: the rail's schedule reads no account.
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
        )
        await page.route('**/chat', (route) => route.fulfill({ json: { threads: [] } }))
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.goto(`${origin}/${NOTE_DAY.ymd}`)
        await page.locator('.sky-day-note-entry').getByRole('link', { name: 'New note', exact: true }).click()
        await page.waitForSelector('.sky-note-editor')
        const blankTitle = await page.title()
        await page.keyboard.type('Atlas launch plan')
        await page.keyboard.press('Enter')
        await page.keyboard.type('Launch moves to November 12.')
        const note = path.join(path.dirname(file), 'actions', 'notes', 'Atlas-launch-plan.md')
        const written = await settled(note, (text) => text.includes('Launch moves to November 12.'))
        await page.waitForFunction(() => location.pathname.endsWith('/notes/Atlas-launch-plan'))
        const savedTitle = await page.title()
        const day = await readFile(file, 'utf8')

        await page.locator('.sky-crumb').first().click()
        const listed = page.locator('.sky-rec-line a', { hasText: 'Atlas launch plan' })
        const href = await listed.getAttribute('href')
        await listed.click()
        await page.waitForSelector('.sky-note-editor')
        const reopened = await page.locator('.sky-note-editor').innerText()

        assert({
          given: 'New note on the day, a title, Enter, and a line',
          should:
            'save the note with its summary, time and type, list it under Professional Complete and in Notes, and open it from there',
          actual: [
            blankTitle,
            written,
            savedTitle,
            day.includes('- 10:30 > Notes -> [Atlas launch plan](actions/notes/Atlas-launch-plan.md)'),
            href,
            reopened.includes('Launch moves to November 12.'),
          ],
          expected: [
            'sky · New note',
            '---\nsummary: Atlas launch plan\nwhen: 10:30\ntype: Notes\n---\n\n# Atlas launch plan\n\nLaunch moves to November 12.\n',
            'sky · Atlas launch plan',
            true,
            '/2026-10-28/notes/Atlas-launch-plan',
            true,
          ],
        })

        // Second note: "/" slash menu inserts a table, and Markdown view edits the same file.
        await page.goto(`${origin}/${NOTE_DAY.ymd}/notes/new`)
        await page.waitForSelector('.sky-note-editor')
        await page.keyboard.type('Owners')
        await page.keyboard.press('Enter')
        await page.keyboard.type('/ta')
        const offered = await page.locator('.sky-insert-option').allInnerTexts()
        await page.keyboard.press('Enter')
        await page.keyboard.type('Area')
        await page.keyboard.press('Tab')
        await page.keyboard.type('Owner')
        const ownersNote = path.join(path.dirname(file), 'actions', 'notes', 'Owners.md')
        const withTable = await settled(ownersNote, (text) => text.includes('| Area | Owner |'))

        await page.getByText('Markdown', { exact: true }).click()
        const source = page.getByRole('textbox', { name: 'Markdown', exact: true })
        const shownAsMarkdown = (await source.inputValue()).startsWith('---\nsummary: Owners\n')
        await source.fill(`${await source.inputValue()}\nWritten as markdown.`)
        const fromMarkdown = await settled(ownersNote, (text) => text.includes('Written as markdown.'))
        await page.getByText('Rich text', { exact: true }).click()
        await page.waitForSelector('.sky-note-editor')

        assert({
          given: 'a title, "/ta" and Enter, two header cells, then a line added in the Markdown view',
          should:
            'offer Table first, write a table, show the whole file as markdown, and keep the Markdown edit in both views',
          actual: [
            offered.map((text) => text.split('\n')[0]),
            withTable.includes('| Area | Owner |\n| ---- | ----- |\n|      |       |'),
            shownAsMarkdown,
            fromMarkdown.trimEnd().endsWith('Written as markdown.'),
            (await page.locator('.sky-note-editor').innerText()).includes('Written as markdown.'),
            errors,
          ],
          expected: [['Table', 'Checklist'], true, true, true, true, []],
        })
      },
    )
  },
)

const NR_TODAY = new PlainDate('2031-03-17')
const NR_YESTERDAY = NR_TODAY.addDays(-1)
const NR_CAPTURE = 'time/Atlas meeting (notes).md'
const SLACK_WORKSPACE = 'https://atlas.enterprise.slack.com'
const SLACK_REPLY = `${SLACK_WORKSPACE}/messages/D1/p1931342400000200?thread_ts=1931342060.000100&skip_today=1`

function makeMockNeedsResponseHost(
  initial: NeedsResponseItem[],
  missed: NeedsResponseItem[] = [],
): {
  host: NeedsResponseHost
  opened: string[]
} {
  const dismissed = new Set<string>()
  const ticked = new Set<string>()
  const opened: string[] = []
  const visible = () => initial.filter((item) => !dismissed.has(item.id))
  const earned = () => initial.filter((item) => ticked.has(item.id)).reduce((sum, item) => sum + item.points, 0)
  const list = (): NeedsResponseList => ({
    items: sortNeedsResponseItems(visible()),
    hasMissed: missed.length > 0,
    lastScanAt: '2031-03-17T15:00:00Z',
    todayPoints: earned(),
    weekPoints: earned(),
  })

  const host: NeedsResponseHost = {
    list: async () => list(),
    missed: async () => missed,
    addMissed: async (id, version) => {
      const index = missed.findIndex((item) => item.id === id && item.version === version)
      if (index < 0) return null
      initial.push(...missed.splice(index, 1))
      return list()
    },
    scan: async () => ({
      scannedAt: '2031-03-17T15:00:00Z',
      capturesFound: initial.length,
      gmailThreadsChecked: 0,
      screened: 0,
      active: visible().length,
      errors: [],
    }),
    dismiss: async (id, _version, how) => {
      dismissed.add(id)
      if (how === 'responded') ticked.add(id)
      return list()
    },
    undismiss: async (id) => {
      dismissed.delete(id)
      ticked.delete(id)
      return list()
    },
    score: async () => ({
      today: { points: earned(), replies: ticked.size, quick: 0 },
      week: { points: 460 + earned(), replies: 5 + ticked.size },
      days: Array.from({ length: 30 }, (_, index) => ({
        date: NR_TODAY.addDays(index - 29).ymd,
        points: index === 29 ? earned() : index % 7 === 0 ? 0 : 60 + index * 20,
        replies: index === 29 ? ticked.size : index % 7 === 0 ? 0 : 1 + (index % 4),
      })),
      waits: [3, 1, 1, 0, 0, 1],
    }),
    openInApp: async (id) => {
      opened.push(id)
    },
    refreshIfStale: () => {},
  }
  return { host, opened }
}

test(
  {
    name: 'Needs response orders above To-dos, scores replies, supports Undo, score page, and missed-reply recovery',
    timeout: 60000,
  },
  async (t) => {
    const items: NeedsResponseItem[] = [
      {
        id: `Slack:dm:${SLACK_WORKSPACE}:D1`,
        version: 'v1',
        source: 'Slack',
        kind: 'dm',
        sender: 'Jane Doe',
        contextLabel: 'Atlas team',
        urgency: 'high',
        summary: 'Can you approve the Atlas scope?',
        receivedAt: '2031-03-15T12:00:00Z',
        receivedLocal: '2031-03-15 12:00',
        ageHours: 51,
        points: 40,
        dropsInMinutes: 1260,
        personScore: 420,
        priority: 40,
        href: SLACK_REPLY,
      },
      {
        id: 'Beeper:imessage:!chat-1',
        version: 'v2',
        source: 'iMessage',
        kind: 'dm',
        sender: 'Alex Rivera',
        summary: 'Are we still meeting at 4?',
        receivedAt: '2031-03-17T13:00:00Z',
        receivedLocal: '2031-03-17 13:00',
        ageHours: 2,
        points: 100,
        dropsInMinutes: 120,
        personScore: 180,
        priority: 100,
        href: null,
        openInApp: 'beeper',
        savedPath: NR_CAPTURE,
      },
    ]
    const missedItem: NeedsResponseItem = {
      id: 'Beeper:whatsapp:!chat-2',
      version: 'v2',
      source: 'WhatsApp',
      kind: 'dm',
      sender: 'Jane Doe',
      summary: 'Let’s go for a walk next month.',
      savedPath: 'time/2031/03/03-17/actions/messages/14-30_WhatsApp_Jane.md',
      urgency: 'low',
      receivedAt: '2031-03-17T14:30:00Z',
      receivedLocal: '2031-03-17 14:30',
      ageHours: 0.5,
      points: 100,
      dropsInMinutes: 30,
      personScore: 10,
      priority: 100,
      href: null,
      openInApp: 'beeper',
    }
    const { host, opened } = makeMockNeedsResponseHost(items, [missedItem])

    await runWysiwygE2e(
      t,
      {
        initialMarkdown: `---\nstarted: 08:00\ntz: UTC\n---\n\n## Most Important\n\n- Decide the Atlas scope\n\n## Professional Todos\n\n- Draft Atlas brief\n\n## Reminders\n\n- Leave room for a walk\n`,
        files: {
          ['time/' + dayFile(NR_YESTERDAY)]:
            `---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Wrap up slides\n`,
          [NR_CAPTURE]: 'Alex Rivera: Are we still meeting at 4?\n',
        },
        file: 'time/' + dayFile(NR_TODAY),
        tempPrefix: 'day-needs-response-',
        day: true,
        now: new ZonedDateTime({ date: NR_TODAY.ymd, time: '15:00', timezone: 'UTC' }),
        needsResponse: host,
        chat: (root) => replyThreadTestHost(root),
      },
      async ({ page, origin, errors }) => {
        await page.goto(`${origin}/?view=record`)
        const card = page.locator('.sky-needs-response')
        await card.waitFor()
        await card.getByText('Time-sensitive').waitFor()

        await page.context().route(`${SLACK_WORKSPACE}/**`, (route) => route.fulfill({ body: 'Slack message' }))
        const [slackTab] = await Promise.all([
          page.waitForEvent('popup'),
          card.getByRole('link', { name: /Jane Doe/ }).click(),
        ])
        await slackTab.waitForLoadState()
        assert({
          given: 'a Slack reply in Needs response',
          should: 'open its exact permalink in a new tab',
          actual: slackTab.url(),
          expected: SLACK_REPLY,
        })
        await slackTab.close()

        // Verify section ordering: Most important -> Needs response -> To-dos -> Reminders
        const headings = await page
          .locator('.sky-col > .sky-block > .sky-block-head')
          .evaluateAll((els) => els.map((el) => el.childNodes[0]?.textContent?.trim()))
        const nrIdx = headings.indexOf('Needs response')
        const miIdx = headings.indexOf('Most important')
        const todoIdx = headings.indexOf('To-dos')
        assert({
          given: 'Today with pending responses',
          should: 'render Needs response directly below Most important and above To-dos',
          actual: [miIdx >= 0 && nrIdx === miIdx + 1, todoIdx === nrIdx + 1],
          expected: [true, true],
        })

        const services = await card
          .locator('.sky-nr-icon')
          .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
        const dots = await card
          .locator('.sky-score-dots')
          .evaluateAll((els) => els.map((el) => [el.getAttribute('data-level'), el.getAttribute('aria-label')]))
        const scoreLink = card.locator('a.sky-score-link')
        const scoreAtStart = await scoreLink.getAttribute('aria-label')

        let sent = 0
        page.on('request', (request) => {
          if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/messages')) sent++
        })
        const desktop = page.viewportSize()!
        const temporary = page.locator('.sky-main[data-temporary="true"]')
        const discard = page.getByRole('button', { name: 'Discard', exact: true, disabled: false })
        for (const item of items) {
          const help = card
            .locator('.sky-nr-row', { hasText: item.sender })
            .getByRole('button', { name: 'Get Sky’s help', exact: true })
          if (item.openInApp) {
            await page.setViewportSize({ width: 390, height: 844 })
            await help.click()
          } else {
            await help.focus()
            await page.keyboard.press('Enter')
          }
          await page.waitForURL(`${origin}/thread/*`)
          await temporary.waitFor()
          const id = new URL(page.url()).pathname.split('/').at(-1)!
          const threadTitle = await page.title()
          await page.goBack()
          await card.waitFor()
          const dayTitle = await page.title()
          await page.goForward()
          await temporary.waitFor()
          const draft = await composerDraft(page, id)
          assert({
            given: `Sky help opened for ${item.sender}`,
            should: 'preserve an unsent reply request with its source across browser navigation',
            actual: {
              request: draft.startsWith(`Help me draft a reply to ${item.sender} on ${item.source}`),
              preview: draft.includes(`> ${item.summary}`),
              source: draft.includes(item.href ?? '/explorer/time/Atlas%20meeting%20%28notes%29.md'),
              context: item.contextLabel ? draft.includes(`(${item.contextLabel})`) : true,
              titles: [threadTitle, dayTitle, await page.title()],
              sent,
            },
            expected: {
              request: true,
              preview: true,
              source: true,
              context: true,
              titles: ['sky:chat - New chat', 'sky · Monday, March 17, 2031 · Day record', 'sky:chat - New chat'],
              sent: 0,
            },
          })
          await discard.click()
          await card.waitFor()
          await page.locator('.sky-chat-close-toast').filter({ hasText: 'Chat discarded' }).waitFor()
        }
        await page.setViewportSize(desktop)

        // Clicking Beeper item invokes the native open endpoint.
        const [openResponse] = await Promise.all([
          page.waitForResponse((response) => response.url().endsWith('/needs-response/open')),
          card.locator('button.sky-nr-link', { hasText: 'Alex Rivera' }).click(),
        ])
        await openResponse.finished()

        // Checking off Jane Doe removes the row and offers Undo; Undo restores it.
        await card.getByRole('button', { name: 'Mark Jane Doe responded', exact: true }).click()
        await page.getByText('Responded — Jane Doe').waitFor()
        const afterFirstCheck = await card.locator('.sky-nr-sender').allTextContents()

        await page.getByRole('button', { name: 'Undo', exact: true }).click()
        await card.locator('.sky-nr-sender', { hasText: 'Jane Doe' }).waitFor()
        const afterUndo = await card.locator('.sky-nr-sender').allTextContents()

        // Pressing the × button dismisses Jane Doe with Undo, then Undo restores it.
        const janeRow = card.locator('.sky-nr-row', { hasText: 'Jane Doe' })
        await janeRow.hover()
        await janeRow.getByRole('button', { name: 'Dismiss Jane Doe', exact: true }).click()
        await page.getByText('Dismissed — Jane Doe').waitFor()
        const afterX = await card.locator('.sky-nr-sender').allTextContents()

        await page.getByRole('button', { name: 'Undo', exact: true }).click()
        await card.locator('.sky-nr-sender', { hasText: 'Jane Doe' }).waitFor()

        // Clearing both with X while missed items remain empties the queue and lets the owner recover a missed reply.
        await janeRow.hover()
        await janeRow.getByRole('button', { name: 'Dismiss Jane Doe', exact: true }).click()
        await page.getByText('Dismissed — Jane Doe').waitFor()
        const alexRow = card.locator('.sky-nr-row', { hasText: 'Alex Rivera' })
        await alexRow.hover()
        await alexRow.getByRole('button', { name: 'Dismiss Alex Rivera', exact: true }).click()
        await page.setViewportSize({ width: 390, height: 844 })
        await card.getByRole('button', { name: 'Add a missed reply' }).click()
        const missedDialog = page.getByRole('dialog', { name: 'Add a missed reply' })
        const search = missedDialog.getByRole('textbox')
        await search.fill('Atlas')
        await missedDialog.getByText('No matches.', { exact: false }).waitFor()
        await search.fill('jane')
        assert({
          given: 'a missed WhatsApp conversation saved to a day',
          should: 'let the owner inspect the source before adding it',
          actual: await missedDialog.getByRole('link', { name: missedItem.summary }).getAttribute('href'),
          expected: '/2031-03-17/messages/14-30_WhatsApp_Jane',
        })
        await missedDialog.getByRole('button', { name: 'Add Jane Doe on WhatsApp to Needs response' }).click()
        await card.getByText(missedItem.summary).waitFor()
        await page.reload()
        await card.getByText('Flexible').waitFor()
        assert({
          given: 'a manually flagged low-urgency conversation on a phone',
          should: 'show the request with its timing and keep the day title across reload',
          actual: [await card.locator('.sky-nr-summary').textContent(), await page.title()],
          expected: [missedItem.summary, 'sky · Monday, March 17, 2031 · Day record'],
        })
        // Dismissing the recovered missed reply with no missed items left hides the card completely.
        await page.setViewportSize(desktop)
        const missedRow = card.locator('.sky-nr-row', { hasText: 'Jane Doe' })
        await missedRow.hover()
        await missedRow.getByRole('button', { name: 'Dismiss Jane Doe', exact: true }).click()
        await card.waitFor({ state: 'detached' })

        // A tick earns the message's points, and the card then stays for the day even with nothing waiting.
        await host.undismiss(items[0].id)
        await host.undismiss(items[1].id)
        await page.reload()
        await card.waitFor()
        await card.getByRole('button', { name: 'Mark Jane Doe responded', exact: true }).click()
        await page.getByText('Responded — Jane Doe').waitFor()
        await card.locator('a.sky-score-link', { hasText: '40' }).waitFor()
        await alexRow.hover()
        await alexRow.getByRole('button', { name: 'Dismiss Alex Rivera', exact: true }).click()
        await card.getByText('No replies flagged.').waitFor()
        const scoreAfterTick = await scoreLink.getAttribute('aria-label')

        // The link opens the score page and returns to Today.
        await scoreLink.click()
        const scorePage = page.locator('.sky-rs')
        await scorePage.locator('.sky-rs-hero-number').waitFor()
        const score = {
          path: new URL(page.url()).pathname,
          title: await page.title(),
          today: await scorePage.locator('.sky-rs-hero-number').textContent(),
          sections: await scorePage.locator('.sky-rs-section-head h2').allTextContents(),
          waited: await scorePage.locator('.sky-rs-split-part').allTextContents(),
          columns: await scorePage.locator('.sky-rs-daily-bar').count(),
          steps: await scorePage.locator('.sky-rs-value').allTextContents(),
        }
        await scorePage.getByRole('link', { name: 'Today', exact: true }).click()
        await page.locator('.sky-needs-response').waitFor()
        const backOnToday = { path: new URL(page.url()).pathname, title: await page.title() }

        // Past day never renders Needs response.
        await host.undismiss(items[0].id)
        await page.goto(`${origin}/${NR_YESTERDAY.ymd}?view=record`)
        await page.getByText('Wrap up slides').waitFor()
        const pastCardCount = await page.locator('.sky-needs-response').count()

        assert({
          given: 'service badges, Beeper open, checkbox clear + × dismiss with Undo, and viewing a past day',
          should: 'show service badges, support both checkbox and × with Undo, hide when empty, and omit on past days',
          actual: {
            services,
            opened,
            afterFirstCheck,
            afterUndo,
            afterX,
            pastCardCount,
            errors,
          },
          expected: {
            services: ['iMessage', 'Slack'],
            opened: ['Beeper:imessage:!chat-1'],
            afterFirstCheck: ['Alex Rivera'],
            afterUndo: ['Alex Rivera', 'Jane Doe'],
            afterX: ['Alex Rivera'],
            pastCardCount: 0,
            errors: [],
          },
        })
        assert({
          given: 'messages worth 40 and 100 points, then a tick on the 40-point message',
          should: 'show the five-dot message first, start the day at 0, and earn 40 for the tick',
          actual: { dots, scoreAtStart, scoreAfterTick },
          expected: {
            dots: [
              ['5', 'Worth 100 points'],
              ['2', 'Worth 40 points'],
            ],
            scoreAtStart: 'Response score: 0 points today',
            scoreAfterTick: 'Response score: 40 points today',
          },
        })
        assert({
          given: 'the score link followed from Today, then the link back',
          should: 'open the score page under its own title with every section, and return to Today',
          actual: { score, backOnToday },
          expected: {
            score: {
              path: '/responses',
              title: 'sky · Response score',
              today: '40',
              sections: ['How long people waited', 'Last 30 days', 'How a message is graded', 'What counts'],
              waited: ['3', '1', '1', '1'],
              columns: 25,
              steps: ['100', '80', '60', '40', '20', '0'],
            },
            backOnToday: { path: '/', title: 'sky · Monday, March 17, 2031 · Day record' },
          },
        })
      },
    )
  },
)

const MI_DAY = new PlainDate('2030-06-17')
const MI_FILE = path.posix.join('time', dayFile(MI_DAY))
const MI_EMPTY = '---\nstarted: 08:00\nended:\n---\n\n# 2030-06-17\n\n## Notes\n\nA sample day.\n'

interface ActivityPayload {
  id: string
  active: boolean
}

function waitForActivity(page: Page, active: boolean, id?: string): Promise<string> {
  return page
    .waitForResponse((response) => {
      if (!response.url().endsWith('/mi/activity')) return false
      const payload = response.request().postDataJSON() as ActivityPayload
      return payload.active === active && (id === undefined || payload.id === id)
    })
    .then((response) => (response.request().postDataJSON() as ActivityPayload).id)
}

const miChoices: MISuggestion[] = [
  {
    summary: 'Send Atlas proposal for feedback',
    reason: 'Jane needs the pricing options before reviewing the proposal.',
  },
  { summary: 'Decide the Widget launch scope', reason: 'The team needs a clear boundary for the next release.' },
  { summary: 'Review the Team Survey results', reason: 'Choose a useful response to the recurring feedback.' },
  { summary: 'Share the Atlas research notes', reason: 'Give the team enough context to challenge the assumptions.' },
  { summary: 'Send the Widget handoff', reason: 'The support team is waiting for the documented changes.' },
]

const longDraft: MIDraft = {
  summary: 'Prepare the Atlas release handoff and send the review draft to Jane',
  dueBy: '',
  body: [
    'Prepare a handoff that gives the support team the context they need for the Atlas release. Bring the current product brief and the open support questions into one document, then send the draft to Jane for review.',
    '## Why this matters',
    'The product brief explains what is changing, but the support team still needs a clear account of what customers will notice. A shared draft gives both teams something specific to review before launch. It also puts the remaining questions in one place so they can be resolved without another round of scattered messages.',
    'The handoff should preserve the distinctions already established in the brief: features that are ready, changes still under review, and issues that need a follow-up. The purpose is to give the team an accurate starting point for the release, with enough context to recognize where they need more information.',
    '**Done when**',
    'Jane has the draft, with the agreed release scope and unresolved support questions clearly described. Include links to the product brief and the current issue list so the team can find the supporting detail. Keep the document focused on the handoff rather than reproducing every discussion that led to it.',
    'The review draft is ready to share with the support team.',
  ].join('\n\n'),
}

test(
  { name: 'Most Important long draft review keeps document text clear of its controls', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: MI_EMPTY,
        tempPrefix: 'sky-mi-review-',
        file: MI_FILE,
        day: true,
        files: { [path.posix.join('time', dayFile(PlainDate.today()))]: '---\nstarted: 08:00\ntz: UTC\n---\n' },
      },
      async ({ page, origin, errors }) => {
        await page.addInitScript(
          ({ day, draft }) =>
            sessionStorage.setItem(`sky-mi-draft:${day}`, JSON.stringify({ step: 'review', answers: [], draft })),
          { day: MI_DAY.ymd, draft: longDraft },
        )
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(`${origin}/${MI_DAY.ymd}`)
        const session = waitForActivity(page, true)
        await page.getByRole('button', { name: 'Continue draft', exact: true }).click()
        const sessionId = await session
        const dialog = page.getByRole('dialog')
        const editor = dialog.getByRole('textbox', { name: 'Task document', exact: true })
        await editor.getByText('The review draft is ready to share with the support team.', { exact: true }).waitFor()
        const title = dialog.getByRole('textbox', { name: 'Most important', exact: true })
        const scroller = dialog.locator('.sky-mi-scroll')
        const feedback = dialog.getByRole('textbox', { name: 'Refine with Sky', exact: true })
        try {
          for (const viewport of [
            { width: 1280, height: 800 },
            { width: 1024, height: 600 },
            { width: 390, height: 844 },
          ]) {
            await page.setViewportSize(viewport)
            await page.locator(viewport.width <= 900 ? '.mantine-Drawer-content' : '.mantine-Modal-content').waitFor()
            await editor.waitFor()
            await dialog.evaluate((element) =>
              Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
            )
            await scroller.evaluate((element) => {
              element.scrollTop = 0
            })
            assert({
              given: `a long review at ${viewport.width} × ${viewport.height}`,
              should: 'wrap the title, grow the document, and keep the footer below a single scroller',
              actual: {
                overlaps: await editor.evaluate((element) => {
                  const last = element.lastElementChild!.getBoundingClientRect()
                  return last.bottom > document.querySelector('.sky-mi-refinement')!.getBoundingClientRect().top
                }),
                titleClipped: await title.evaluate((element) => element.scrollHeight > element.clientHeight + 1),
                footerVisible: await dialog.locator('.sky-mi-footer').evaluate((element) => {
                  const footer = element.getBoundingClientRect()
                  const scroll = document.querySelector('.sky-mi-scroll')!.getBoundingClientRect()
                  return scroll.bottom <= footer.top + 1 && footer.bottom <= innerHeight
                }),
                feedbackVisible: await feedback.isVisible(),
                overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
              },
              expected: {
                overlaps: false,
                titleClipped: false,
                footerVisible: true,
                feedbackVisible: false,
                overflow: false,
              },
            })
            assert({
              given: `section labels written as a heading and as a bold line at ${viewport.width} × ${viewport.height}`,
              should: 'set each label much closer to its own text than to the section above',
              actual: await editor.evaluate((element) =>
                [...element.children]
                  .filter((block) =>
                    ['Why this matters', 'Done when'].includes((block as HTMLElement).innerText.trim()),
                  )
                  .map((label) => {
                    const box = label.getBoundingClientRect()
                    const above = box.top - label.previousElementSibling!.getBoundingClientRect().bottom
                    const below = label.nextElementSibling!.getBoundingClientRect().top - box.bottom
                    return above > 2 * below
                  }),
              ),
              expected: [true, true],
            })
            await editor.locator(':scope > :last-child').scrollIntoViewIfNeeded()
            assert({
              given: 'scrolling to the end of the draft',
              should: 'make the final paragraph readable above the action bar',
              actual: await editor.locator(':scope > :last-child').evaluate((element) => {
                const paragraph = element.getBoundingClientRect()
                const scroll = document.querySelector('.sky-mi-scroll')!.getBoundingClientRect()
                return paragraph.top >= scroll.top && paragraph.bottom <= scroll.bottom + 1
              }),
              expected: true,
            })
          }
          await dialog.getByRole('button', { name: 'Refine with Sky', exact: true }).click()
          await feedback.fill('Keep the handoff focused on the release scope.')
          await feedback.scrollIntoViewIfNeeded()
          assert({
            given: 'refinement opened beneath a long draft on a phone',
            should: 'keep its input below the document',
            actual: await feedback.evaluate((element) => {
              const paragraph = document.querySelector('.sky-mi-document')!.lastElementChild!.getBoundingClientRect()
              return element.getBoundingClientRect().top >= paragraph.bottom
            }),
            expected: true,
          })
          await dialog.getByRole('button', { name: 'Add a deadline', exact: true }).click()
          const deadline = dialog.getByRole('textbox', { name: 'Due by (optional)', exact: true })
          await deadline.fill('Friday')
          await title.fill('Prepare the Atlas release handoff\nand send it to Jane')
          assert({
            given: 'an optional deadline and a title pasted with a line break',
            should: 'keep the title valid for saving and preserve the draft body',
            actual: {
              title: await title.inputValue(),
              deadline: await deadline.inputValue(),
              finalParagraph: await editor
                .getByText('The review draft is ready to share with the support team.')
                .count(),
            },
            expected: {
              title: 'Prepare the Atlas release handoff and send it to Jane',
              deadline: 'Friday',
              finalParagraph: 1,
            },
          })
          assert({ given: 'the long review', should: 'render without browser errors', actual: errors, expected: [] })
        } finally {
          const released = waitForActivity(page, false, sessionId)
          await dialog.getByRole('button', { name: 'Close', exact: true }).click()
          await released
        }
      },
    )
  },
)

test(
  {
    name: 'day MI creation offers more choices, asks relevant questions, refines an editable draft and saves once',
    timeout: 60000,
  },
  async (t) => {
    const drafts: MIDraftInput[] = []
    const contextReady = Promise.withResolvers<void>()
    const suggestionsReady = Promise.withResolvers<void>()
    const writingReady = Promise.withResolvers<void>()
    let suggestionCalls = 0
    const ai: MostImportantAI = {
      suggest: async (_day, options, progress) => {
        suggestionCalls += 1
        if (suggestionCalls === 1) {
          progress?.({ stage: 'context' })
          await contextReady.promise
          progress?.({ stage: 'thinking', documents: 24 })
          await suggestionsReady.promise
          progress?.({ stage: 'writing' })
          await writingReady.promise
        }
        return {
          contextSummary: 'Several useful decisions are ready for your attention. '.repeat(15),
          suggestions: options?.previous?.length
            ? [{ summary: 'Review the Atlas launch risks', reason: 'Resolve the remaining uncertainty.' }]
            : miChoices,
        }
      },
      question: async (_day, input) =>
        input.answers.length ? null : 'Should Jane review the pricing options or receive a final recommendation?',
      draft: async (_day, input) => {
        drafts.push(input)
        return {
          summary: input.previous?.summary ?? 'Send Atlas pricing options for feedback',
          dueBy: '',
          body: input.previous
            ? input.previous.body + '\n## First move\n\nCompare the two pricing options against the brief.\n'
            : 'Jane will review the options before a final decision.\n\n## Why this matters\n\nAn early review will reveal which assumptions need checking.\n\n## Done when\n\n- The two options and trade-offs are sent to Jane.\n\n## Scope\n\nFeedback first; final approval follows later.\n',
        }
      },
    }
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: MI_EMPTY,
        tempPrefix: 'sky-mi-browser-',
        file: MI_FILE,
        day: true,
        mostImportant: ai,
        files: { [path.posix.join('time', dayFile(PlainDate.today()))]: '---\nstarted: 08:00\ntz: UTC\n---\n' },
      },
      async ({ page, origin, file, errors }) => {
        page.on('response', (response) => {
          if (response.status() >= 500) errors.push(`http: ${response.status()} ${new URL(response.url()).pathname}`)
        })
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.clock.install()
        await page.goto(`${origin}/${MI_DAY.ymd}`)
        const invitation = page.getByRole('button', { name: "What's most important?", exact: true })
        await invitation.waitFor()
        assert({
          given: 'a day without a most important task',
          should: 'offer a single invitation in an open section',
          actual: {
            cards: await page.locator('.sky-day-priority').count(),
            copy: (await invitation.locator('xpath=..').innerText()).replace(/\s+/g, ' ').trim(),
          },
          expected: { cards: 0, copy: "＋ What's most important?" },
        })
        const firstSession = waitForActivity(page, true)
        await invitation.click()
        const dialog = page.getByRole('dialog')
        await dialog.getByText('Reading your recent days and plans…', { exact: true }).waitFor()
        contextReady.resolve()
        await dialog.getByText('24 notes and plans in context', { exact: true }).waitFor()
        const beforeCaption = await dialog.getByRole('status').locator('strong').innerText()
        await page.clock.runFor(8000)
        await dialog.getByRole('status').locator('strong').filter({ hasNotText: beforeCaption }).waitFor()
        assert({
          given: 'a slow model after the notebook context is ready',
          should: 'show animated placeholders, changing copy and real stages while writing your own stays available',
          actual: {
            skeletons: await dialog.locator('.sky-mi-skeleton').count(),
            changing: beforeCaption !== (await dialog.getByRole('status').locator('strong').innerText()),
            completed: await dialog.locator('.sky-mi-stages [data-state="done"]').count(),
            active: await dialog.locator('.sky-mi-stages [aria-current="step"]').innerText(),
            own: await dialog.getByRole('button', { name: 'Write your own', exact: true }).isEnabled(),
          },
          expected: { skeletons: 3, changing: true, completed: 1, active: '2\nChoose priorities', own: true },
        })
        suggestionsReady.resolve()
        await dialog.getByText('Writing your shortlist…', { exact: true }).waitFor()
        // Run each tick through the seven-second caption period and the elapsed counter's next refresh.
        await page.clock.runFor(8000)
        await dialog.getByRole('status').locator('strong').filter({ hasNotText: 'Writing your shortlist…' }).waitFor()
        assert({
          given: 'a slow response after writing starts',
          should: 'rotate writing captions without resetting elapsed time or advancing the real stage',
          actual: {
            changing: (await dialog.getByRole('status').locator('strong').innerText()) !== 'Writing your shortlist…',
            elapsed: Number.parseInt(await dialog.locator('.sky-mi-elapsed').innerText(), 10) >= 15,
            completed: await dialog.locator('.sky-mi-stages [data-state="done"]').count(),
            active: await dialog.locator('.sky-mi-stages [aria-current="step"]').innerText(),
          },
          expected: { changing: true, elapsed: true, completed: 2, active: '3\nWrite options' },
        })
        writingReady.resolve()
        await dialog.locator('.sky-mi-suggestion').first().waitFor()
        assert({
          given: 'the initial recommendations',
          should: 'show one recommended MI and two alternatives with a write-own option',
          actual: [
            await dialog.locator('.sky-mi-suggestion').count(),
            await dialog.getByText('Sky recommends', { exact: true }).count(),
            await dialog.getByRole('button', { name: 'Write your own', exact: true }).count(),
          ],
          expected: [3, 1, 1],
        })
        const firstSessionId = await firstSession
        const footer = await dialog.locator('.sky-mi-footer').boundingBox()
        assert({
          given: 'a shortlist with a long background explanation',
          should: 'keep the explanation collapsed and all initial choices above visible controls',
          actual: {
            background: await dialog.locator('.sky-mi-background .sky-mi-context').isVisible(),
            choicesFit: await dialog
              .locator('.sky-mi-suggestion')
              .last()
              .evaluate((element) => element.getBoundingClientRect().bottom < innerHeight),
            footer: footer !== null && footer.y + footer.height <= 900,
            restartBlocked: holding().includes('creating a most important'),
          },
          expected: { background: false, choicesFit: true, footer: true, restartBlocked: true },
        })
        await page.setViewportSize({ width: 390, height: 844 })
        await page.locator('.mantine-Drawer-content').waitFor()
        await dialog.locator('.sky-mi-suggestion').first().waitFor()
        const mobileFooter = await dialog.locator('.sky-mi-footer').boundingBox()
        assert({
          given: 'the same shortlist on a phone',
          should: 'keep write-your-own visible without horizontal scrolling',
          actual: {
            footer: mobileFooter !== null && mobileFooter.y + mobileFooter.height <= 844,
            overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          },
          expected: { footer: true, overflow: false },
        })
        await page.setViewportSize({ width: 1280, height: 900 })
        await dialog.getByRole('button', { name: 'More suggestions', exact: true }).click()
        assert({
          given: 'more suggestions requested',
          should: 'reveal the remaining choices without another model call',
          actual: [await dialog.locator('.sky-mi-suggestion').count(), suggestionCalls],
          expected: [5, 1],
        })
        await dialog.getByRole('button', { name: 'More suggestions', exact: true }).click()
        await dialog.getByRole('button', { name: /Review the Atlas launch risks/ }).waitFor()
        await dialog.getByRole('button', { name: /Send Atlas proposal for feedback/ }).click()
        const answer = dialog.getByRole('textbox', { name: 'Answer Sky', exact: true })
        await answer.fill('Only feedback on the two options.\nDo not turn this into a final decision.')
        await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
        const title = dialog.getByRole('textbox', { name: 'Most important', exact: true })
        await title.waitFor()
        await title.fill('Send Jane the Atlas options for review')
        const editor = dialog.getByRole('textbox', { name: 'Task document', exact: true })
        await editor.click()
        await page.keyboard.press('ControlOrMeta+End')
        await page.keyboard.press('Enter')
        await page.keyboard.type('Keep the optional support package out of this draft.')
        await dialog.getByRole('button', { name: 'Refine with Sky', exact: true }).click()
        await dialog.getByRole('textbox', { name: 'Refine with Sky', exact: true }).fill('Add a concrete first move.')
        await dialog.getByRole('button', { name: 'Refine draft', exact: true }).click()
        await editor.getByText('Compare the two pricing options against the brief.', { exact: true }).waitFor()
        const folder = path.join(path.dirname(file), 'most-important')
        assert({
          given: 'answers, a title edit, a document edit and a refinement',
          should: 'retain edits, improve the task and keep the notebook unsaved',
          actual: {
            title: await title.inputValue(),
            directEdit: drafts[1].previous?.body.includes('Keep the optional support package out of this draft.'),
            answers: drafts[1].answers.length,
            files: await readdir(folder).catch(() => []),
            scheduling: await dialog.getByRole('textbox', { name: /start time|duration|work slot/i }).count(),
          },
          expected: {
            title: 'Send Jane the Atlas options for review',
            directEdit: true,
            answers: 1,
            files: [],
            scheduling: 0,
          },
        })
        const firstReleased = waitForActivity(page, false, firstSessionId)
        await dialog.getByRole('button', { name: 'Keep for later', exact: true }).click()
        await firstReleased
        await page.reload()
        await page.getByRole('button', { name: 'Continue draft', exact: true }).waitFor()
        assert({
          given: 'an unfinished draft',
          should: 'keep the invitation open until the task is added to the day',
          actual: await page.locator('.sky-day-priority').count(),
          expected: 0,
        })
        const secondSession = waitForActivity(page, true)
        await page.getByRole('button', { name: 'Continue draft', exact: true }).click()
        const secondSessionId = await secondSession
        const secondReleased = waitForActivity(page, false, secondSessionId)
        await dialog.getByRole('button', { name: 'Add to day', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        await secondReleased
        const row = page.locator('.sky-prow').filter({ hasText: 'Send Jane the Atlas options for review' })
        await row.waitFor()
        const card = page.locator('.sky-day-priority')
        assert({
          given: 'a most important task added to the day',
          should: 'show the task in a card with a quiet header action',
          actual: {
            task: await card.locator('.sky-prow').innerText(),
            add: await card.locator('.sky-block-head').getByRole('button', { name: 'Add another' }).count(),
            invitation: await invitation.count(),
          },
          expected: { task: 'Send Jane the Atlas options for review', add: 1, invitation: 0 },
        })
        const files = await readdir(folder)
        const saved = await readFile(path.join(folder, files[0]), 'utf8')
        assert({
          given: 'the draft resumed after reload and accepted',
          should: 'save exactly one untimed task with the final wording and no interview transcript',
          actual: {
            files: files.length,
            name: files[0].startsWith('MI1_'),
            headers: Object.keys(Document.fromMarkdown(saved).yaml),
            firstMove: saved.includes('## First move'),
            transcript: saved.includes('Do not turn this into a final decision.'),
            time: await row.locator('.sky-ptime').count(),
          },
          expected: {
            files: 1,
            name: true,
            headers: ['summary', 'complete', 'dateStarted', 'rel', 'tags'],
            firstMove: true,
            transcript: false,
            time: 0,
          },
        })
        await page.setViewportSize({ width: 390, height: 844 })
        const thirdSession = waitForActivity(page, true)
        const thirdSuggest = page.waitForResponse((response) => response.url().endsWith('/mi/suggest'))
        await page.getByRole('button', { name: 'Add another', exact: true }).click()
        const thirdSessionId = await thirdSession
        await dialog.getByRole('button', { name: 'Write your own', exact: true }).click()
        await dialog
          .getByRole('textbox', { name: 'Your most important task', exact: true })
          .fill('Review the Atlas assumptions')
        const thirdQuestion = page.waitForResponse((response) => response.url().endsWith('/mi/question'))
        await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
        await dialog.getByRole('textbox', { name: 'Answer Sky', exact: true }).waitFor()
        await dialog.locator('button:not(:disabled)').filter({ hasText: 'Draft now' }).waitFor()
        assert({
          given: 'writing an MI on a phone',
          should: 'start the same intelligent interview without overflow or browser errors',
          actual: { overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), errors },
          expected: { overflow: false, errors: [] },
        })
        const released = waitForActivity(page, false, thirdSessionId)
        await dialog.getByRole('button', { name: 'Discard draft', exact: true }).click()
        await released
        await (await thirdSuggest).finished()
        await (await thirdQuestion).finished()
        assert({
          given: 'the creation dialog is discarded after the questions',
          should: 'release its restart blocker',
          actual: holding().includes('creating a most important'),
          expected: false,
        })
      },
    )
  },
)

test(
  {
    name: 'Most Important section lets the person return to an in-flight request or draft across close, navigation, reload, and another tab',
    timeout: 60000,
  },
  async (t) => {
    const suggestGate = Promise.withResolvers<void>()
    const draftGate = Promise.withResolvers<void>()
    let suggestCalls = 0
    const ai: MostImportantAI = {
      suggest: async (_day, _options, progress) => {
        suggestCalls += 1
        progress?.({ stage: 'thinking', documents: 18 })
        if (suggestCalls === 1) await suggestGate.promise
        return { contextSummary: 'Atlas needs a decision.', suggestions: miChoices }
      },
      question: async () => null,
      draft: async (_day, input, progress) => {
        progress?.({ stage: 'writing' })
        await draftGate.promise
        return {
          summary: input.statement,
          dueBy: '',
          body: '## Why this matters\n\nJane needs the pricing options before reviewing the proposal.\n',
        }
      },
    }
    const otherDay = MI_DAY.addDays(-1)
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: MI_EMPTY,
        tempPrefix: 'sky-mi-resume-',
        file: MI_FILE,
        day: true,
        mostImportant: ai,
        files: {
          [path.posix.join('time', dayFile(PlainDate.today()))]: '---\nstarted: 08:00\ntz: UTC\n---\n',
          [path.posix.join('time', dayFile(otherDay))]: '---\nstarted: 08:00\ntz: UTC\n---\n\n# Day\n',
        },
      },
      async ({ page, origin, errors }) => {
        page.on('response', (response) => {
          if (response.status() >= 500) errors.push(`http: ${response.status()} ${new URL(response.url()).pathname}`)
        })
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.goto(`${origin}/${MI_DAY.ymd}`)
        const invitation = page.getByRole('button', { name: "What's most important?", exact: true })
        await invitation.waitFor()
        const firstSession = waitForActivity(page, true)
        await invitation.click()
        const firstSessionId = await firstSession
        const dialog = page.getByRole('dialog', { name: 'Most important' })
        await dialog.getByText('18 notes and plans in context', { exact: true }).waitFor()

        // Closing while suggest is running leaves a live entry in the Most Important section.
        const firstReleased = waitForActivity(page, false, firstSessionId)
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })
        await firstReleased
        const statusCard = page.locator('.sky-mi-in-progress')
        await statusCard.getByText("Finding what's most important", { exact: true }).waitFor()
        const openBtn = statusCard.getByRole('button', { name: 'Open', exact: true })
        await openBtn.click()
        await dialog.getByText('18 notes and plans in context', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })

        // Navigating away and returning reconnects to the running server job without duplicating the AI call.
        await page.goto(`${origin}/${otherDay.ymd}`)
        await page.goto(`${origin}/${MI_DAY.ymd}`)
        await statusCard.getByText("Finding what's most important", { exact: true }).waitFor()
        assert({
          given: 'returning to the day while suggestions are still running',
          should: 'show the running request in the Most Important section without starting a second call',
          actual: { suggestCalls, hasOpen: await openBtn.isVisible() },
          expected: { suggestCalls: 1, hasOpen: true },
        })

        // Completing suggest in the background updates the section and is visible in another tab.
        suggestGate.resolve()
        await statusCard.getByText('3 suggestions ready', { exact: true }).waitFor()
        const secondTab = await page.context().newPage()
        try {
          await secondTab.goto(`${origin}/${MI_DAY.ymd}`)
          await secondTab.locator('.sky-mi-in-progress').getByText('3 suggestions ready', { exact: true }).waitFor()
          assert({
            given: 'a second tab opened on the same day after suggestions finished',
            should: 'show the ready suggestions in its Most Important section too',
            actual: await secondTab.getByRole('button', { name: 'View suggestions', exact: true }).isVisible(),
            expected: true,
          })

          // Starting draft in tab 1 and reloading mid-request recovers both progress and the completed draft.
          await statusCard.getByRole('button', { name: 'View suggestions', exact: true }).click()
          await dialog.getByRole('button', { name: /Send Atlas proposal for feedback/ }).click()
          await dialog.getByText('Writing your draft…', { exact: true }).waitFor()
          await page.reload()
          await statusCard.getByText('Send Atlas proposal for feedback', { exact: true }).waitFor()
          await statusCard.getByText('Writing your draft…', { exact: true }).waitFor()
          draftGate.resolve()
          await statusCard.getByText('Draft ready to review', { exact: true }).waitFor()
          // Open the draft in tab 1, then resume and save it from tab 2: tab 1 closes its stale modal and releases its hold.
          await statusCard.getByRole('button', { name: 'Continue draft', exact: true }).click()
          await dialog.getByRole('textbox', { name: 'Most important', exact: true }).waitFor()
          const secondStatus = secondTab.locator('.sky-mi-in-progress')
          await secondStatus.getByText('Draft ready to review', { exact: true }).waitFor()
          await secondStatus.getByRole('button', { name: 'Continue draft', exact: true }).click()
          const secondDialog = secondTab.getByRole('dialog', { name: 'Most important' })
          await secondDialog.getByRole('textbox', { name: 'Most important', exact: true }).waitFor()
          await secondDialog.getByRole('button', { name: 'Add to day', exact: true }).click()
          await secondDialog.waitFor({ state: 'hidden' })
          await dialog.waitFor({ state: 'hidden' })
          await page.locator('.sky-day-priority').getByText('Send Atlas proposal for feedback').waitFor()
          await statusCard.waitFor({ state: 'hidden' })
          await secondStatus.waitFor({ state: 'hidden' })
          assert({
            given: 'tab 2 saved a draft while tab 1 still had the modal open',
            should:
              'clear the in-progress row and immediately restore Add another in both tabs without holding restart',
            actual: {
              tab1AddAnother: await page.getByRole('button', { name: 'Add another', exact: true }).isVisible(),
              tab2AddAnother: await secondTab.getByRole('button', { name: 'Add another', exact: true }).isVisible(),
              holdingAfterSave: holding().includes('creating a most important'),
            },
            expected: { tab1AddAnother: true, tab2AddAnother: true, holdingAfterSave: false },
          })

          // With a saved MI present, an in-progress creation appears inside the card and can be dismissed.
          await page.getByRole('button', { name: 'Add another', exact: true }).click()
          await dialog.locator('.sky-mi-suggestion').first().waitFor()
          await dialog.getByRole('button', { name: 'Close', exact: true }).click()
          await dialog.waitFor({ state: 'hidden' })
          await page.locator('.sky-day-priority .sky-mi-in-progress').getByText('3 suggestions ready').waitFor()
          await page.getByRole('button', { name: 'Dismiss suggestions', exact: true }).click()
          await page.locator('.sky-mi-in-progress').waitFor({ state: 'hidden' })
          assert({
            given: 'suggestions dismissed after adding a task',
            should: 'restore Add another cleanly without browser errors',
            actual: {
              addAnother: await page.getByRole('button', { name: 'Add another', exact: true }).isVisible(),
              holding: holding().includes('creating a most important'),
              errors,
            },
            expected: { addAnother: true, holding: false, errors: [] },
          })
        } finally {
          suggestGate.resolve()
          draftGate.resolve()
          await secondTab.close()
        }
      },
    )
  },
)
