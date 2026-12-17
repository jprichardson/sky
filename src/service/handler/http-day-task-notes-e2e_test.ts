import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { fileTaskItems } from '#lib/nbfs/fileTaskItems.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  { name: 'day state renders nested task notes and source links through reload and browser history', timeout: 60000 },
  async (t) => {
    const day = new PlainDate('2031-03-16')
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DayDocument.createFutureDay(day).toMarkdown(),
        tempPrefix: 'day-task-notes-',
        file: path.join('time', dayFile(day)),
        day: true,
        now: new ZonedDateTime('2031-03-16T08:00:00', 'UTC'),
      },
      async ({ page, origin, file, userDataDir, errors }) => {
        const root = path.dirname(userDataDir)
        const config = { DIR_BASE: root, DIR_TIME: path.join(root, 'time'), DIR_STATE: path.join(userDataDir, 'state') }
        await fileTaskItems(config, day, day, 'Professional Todos', [
          {
            title: 'Review Atlas',
            notes: 'Agree on the owner.\n\n- Send draft\n  - Include figures',
            sourceChat: '/chat/source/atlas',
          },
        ])
        const text = await readFile(file, 'utf8')
        const notes = page.locator('.sky-item-notes')
        await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
        page.on('response', async (response) => {
          if (response.status() >= 500)
            errors.push(`HTTP ${response.status()}: ${response.url()} ${(await response.text()).slice(0, 400)}`)
        })
        const dated = (date: string) =>
          page.waitForFunction((date) => document.title.includes(date), date, { timeout: 7000 })
        await page.goto(`${origin}/${day.ymd}?view=record`)
        await dated('March 16, 2031')
        await notes.getByText('Include figures').waitFor()
        await page.reload()
        await notes.getByText('Include figures').waitFor()
        await page.goto(`${origin}/${day.addDays(1).ymd}?view=record`)
        await dated('March 17, 2031')
        await page.goBack()
        await dated('March 16, 2031')
        await notes.getByText('Include figures').waitFor()
        assert({
          given: 'a task whose Markdown file contains only a reference',
          should: 'restore the nested list and the link without writing context into the file',
          actual: [
            await notes.locator('li li').innerText(),
            await notes.getByRole('link', { name: 'Source chat' }).getAttribute('href'),
            text.includes('sky-item:'),
            text.includes('Include figures'),
            text === (await readFile(file, 'utf8')),
            errors,
          ],
          expected: ['Include figures', '/chat/source/atlas', true, false, true, []],
        })
        await page.goForward()
        await dated('March 17, 2031')
      },
    )
  },
)
