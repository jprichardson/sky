import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { Page, Request, Response } from 'playwright'
import { priorityOrderRows } from '#lib/nbfs/priorityOrder.ts'
import { exists } from '#shared/fs/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, Week, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { DayView } from './day/mod.ts'
import { dayItemKey, type DayItemAddress } from './day/organizingTypes.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const DAY = new PlainDate('2026-01-27')
const CONTENT = `---
started: 08:00
ended:
tz: America/Chicago
---

# A sample day

## Professional Commitments

- 09:30 > Check in with Jane Doe
- 14:00 > Review the launch plan

## Professional Todos

- Review the Atlas proposal
  Keep the attached notes.
- Outline the next release
- Share the launch checklist with the team

## Reminders

- Send the venue options
- Book a table for Friday
`

async function dragRow(page: Page, text: string, targetText: string, touch: boolean) {
  const row = page.locator('.sky-prow').filter({ hasText: text })
  const target = page.locator('.sky-prow').filter({ hasText: targetText })
  await page.locator('.sky-organize-bar').getByRole('button', { name: 'Done', exact: true }).waitFor()
  // Organize animates row padding; measuring mid-transition gives the touch stale drop coordinates.
  await page.evaluate(() =>
    Promise.all(
      [...document.querySelectorAll('.sky-prow[data-organize-key]')]
        .flatMap((row) => row.getAnimations())
        .map((animation) => animation.finished.catch(() => {})),
    ),
  )
  const targetKey = await target.getAttribute('data-organize-key')
  const expectedOrder = await row.evaluate((node, targetKey) => {
    // The save carries the whole list. A row lands only among its own kind: timed to-dos stay above untimed ones.
    const rows = [...node.parentElement!.querySelectorAll<HTMLElement>(':scope > [data-organize-key]')]
    const target = rows.find(
      (row) =>
        row.dataset.organizeKey === targetKey &&
        row.dataset.organizeGroup === (node as HTMLElement).dataset.organizeGroup,
    )!
    const scroll = node.closest('.sky-scroll')!
    const from = node.getBoundingClientRect()
    const to = target.getBoundingClientRect()
    const bounds = scroll.getBoundingClientRect()
    // Both rows must clear the scroll edges: holding a touch there intentionally keeps scrolling the list.
    scroll.scrollTop +=
      (Math.min(from.top, to.top) + Math.max(from.bottom, to.bottom)) / 2 -
      (bounds.top + Math.min(bounds.bottom, innerHeight)) / 2
    const ordered = rows.filter((row) => row !== node)
    ordered.splice(ordered.indexOf(target) + 1, 0, node as HTMLElement)
    return ordered.map((row) => row.dataset.organizeKey!)
  }, targetKey)
  const from = (await row.locator('.sky-item-grip').boundingBox())!
  const to = (await target.boundingBox())!
  const width = (await row.boundingBox())!.width
  const x = from.x + from.width / 2,
    start = from.y + from.height / 2,
    end = to.y + to.height / 2 + 4
  const bounds = await row.evaluate((node) => {
    const bounds = node.closest('.sky-scroll')!.getBoundingClientRect()
    return { top: bounds.top, bottom: Math.min(bounds.bottom, innerHeight) }
  })
  assert({
    given: `${touch ? 'touch' : 'mouse'} reordering without edge scrolling`,
    should: 'keep the drop point outside the scroll edges',
    actual: end > bounds.top + 48 && end < bounds.bottom - 48,
    expected: true,
  })
  const drop = async (release: () => Promise<unknown>) => {
    const [response] = await Promise.all([
      page.waitForResponse((response) => /\/item\/organize\/(?:reorder|priority)$/.test(response.url())),
      release(),
    ])
    return response
  }
  // The row in hand: a copy of the whole row rides under the pointer while its slot waits in the list.
  const inHand = async () => {
    await page
      .waitForFunction(
        (expected) => {
          const rows = [...document.querySelectorAll<HTMLElement>('.sky-prow[data-organize-key]')]
            .filter((row) => expected.includes(row.dataset.organizeKey!))
            .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
          return rows.length === expected.length && rows.every((row, i) => row.dataset.organizeKey === expected[i])
        },
        expectedOrder,
        { timeout: 5000 },
      )
      .catch(async (cause) => {
        const actual = await page
          .locator('.sky-prow[data-sort]')
          .evaluateAll((rows) =>
            rows
              .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
              .map((row) => (row as HTMLElement).dataset.organizeKey),
          )
        throw new Error(
          `Could not drag "${text}" after "${targetText}": ${JSON.stringify({ expected: expectedOrder, actual })}`,
          { cause },
        )
      })
    const actual = await page.evaluate(
      ({ text, end, width }) => {
        const lift = document.querySelector<HTMLElement>('.sky-sort-lift')!
        const box = lift.getBoundingClientRect()
        return {
          text: lift.innerText.includes(text),
          underPointer: box.top <= end && end <= box.bottom,
          wholeRow: box.width >= width,
          slots: document.querySelectorAll('.sky-prow[data-sort="slot"]').length,
        }
      },
      { text, end, width },
    )
    assert({
      given: `${touch ? 'touch' : 'mouse'} dragging a row`,
      should: 'carry the whole row, text and all, under the pointer',
      actual,
      expected: { text: true, underPointer: true, wholeRow: true, slots: 1 },
    })
  }
  let response: Response
  if (touch) {
    const cdp = await page.context().newCDPSession(page)
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: start }] })
      for (let step = 1; step <= 10; step++)
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x, y: start + ((end - start) * step) / 10 }],
        })
      await inHand()
      response = await drop(() => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }))
    } finally {
      await cdp.detach()
    }
  } else {
    await page.mouse.move(x, start)
    await page.mouse.down()
    await page.mouse.move(x, end, { steps: 10 })
    await inHand()
    response = await drop(() => page.mouse.up())
  }
  await response.finished()
  assert({
    given: `${touch ? 'touch' : 'mouse'} dragging`,
    should: 'save the reordered list',
    actual: response.status(),
    expected: 200,
  })
  assert({
    given: `${touch ? 'touch' : 'mouse'} dropping after the intended row`,
    should: 'send exactly the previewed order',
    actual: (response.request().postDataJSON() as { items: DayItemAddress[] }).items.map(dayItemKey),
    expected: expectedOrder,
  })
  await page.waitForFunction(
    () =>
      !document.querySelector('.sky-sort-lift, .sky-prow[data-sort]') &&
      !document.activeElement?.hasAttribute('data-sort-grip'),
  )
  assert({
    given: 'a dropped row',
    should: 'leave no copy, no row standing aside, and no focus ring on its grip',
    actual: {
      rowsAside: await page.locator('.sky-prow[data-sort]').count(),
      gripFocused: await page.evaluate(() => document.activeElement?.hasAttribute('data-sort-grip') ?? false),
    },
    expected: { rowsAside: 0, gripFocused: false },
  })
}

/** Escape during a drag puts the row back: nothing is saved and nothing is left floating. */
async function escapeDrag(page: Page, text: string, targetText: string, file: string) {
  const before = await readFile(file, 'utf8')
  const requests: string[] = []
  const watch = (request: Request) => {
    if (request.url().includes('/item/organize/')) requests.push(request.url())
  }
  page.on('request', watch)
  const row = page.locator('.sky-prow').filter({ hasText: text })
  const from = (await row.locator('.sky-item-grip').boundingBox())!
  const to = (await page.locator('.sky-prow').filter({ hasText: targetText }).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, to.y + to.height - 4, { steps: 10 })
  await page.locator('.sky-sort-lift').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.sky-sort-lift').waitFor({ state: 'detached' })
  await page.mouse.up()
  page.off('request', watch)
  assert({
    given: 'Escape during a drag',
    should: 'put the row back and save nothing',
    actual: {
      requests,
      rowsAside: await page.locator('.sky-prow[data-sort]').count(),
      unchanged: (await readFile(file, 'utf8')) === before,
    },
    expected: { requests: [], rowsAside: 0, unchanged: true },
  })
}

test(
  {
    name: 'Organize supports mouse and keyboard reordering, mixed selections, date moves, Undo and single-item rescheduling',
    timeout: 90000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: CONTENT,
        file: `time/${dayFile(DAY)}`,
        tempPrefix: 'day-organizing-',
        day: true,
        now: new ZonedDateTime('2026-01-27T08:00:00', 'UTC'),
      },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1500, height: 1000 })
        await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
        await page.goto(`${origin}/${DAY.ymd}`)
        await page.getByRole('button', { name: 'Organize', exact: true }).click()
        await escapeDrag(page, 'Review the Atlas proposal', 'Outline the next release', file)
        await dragRow(page, 'Review the Atlas proposal', 'Outline the next release', false)
        const savedRows = priorityOrderRows(await readFile(file, 'utf8')).filter(
          (row) => row.list === 'Professional Todos',
        )
        assert({
          given: 'mouse reordering a task with notes',
          should: 'save the requested task order and preserve its complete Markdown block',
          actual: {
            order: savedRows.map((row) => row.raw),
            block: savedRows.find((row) => row.raw === 'Review the Atlas proposal')?.block,
          },
          expected: {
            order: [
              'Outline the next release',
              'Review the Atlas proposal',
              'Share the launch checklist with the team',
            ],
            block: '- Review the Atlas proposal\n  Keep the attached notes.',
          },
        })
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        await page.reload()
        await page.locator('.sky-prow').filter({ hasText: 'Review the Atlas proposal' }).waitFor()
        const displayed = await page.locator('[data-organize-list="Professional Todos"] .sky-ptext').allTextContents()
        assert({
          given: 'a page reload',
          should: 'keep the manual order',
          actual: displayed[0],
          expected: 'Outline the next release',
        })
        const keyboardGrip = page.getByRole('button', { name: 'Reorder Review the Atlas proposal', exact: true })
        await page.getByRole('button', { name: 'Organize', exact: true }).click()
        await keyboardGrip.focus()
        for (const [key, first] of [
          ['ArrowUp', 'Review the Atlas proposal'],
          ['ArrowDown', 'Outline the next release'],
          ['ArrowUp', 'Review the Atlas proposal'],
        ] as const) {
          const keyboardSave = page.waitForResponse((response) =>
            /\/item\/organize\/(?:reorder|priority)$/.test(response.url()),
          )
          // Use the retained focus: locator.press would refocus the grip and hide a broken keyboard sequence.
          await page.keyboard.press(key)
          assert({
            given: 'successive arrow keys',
            should: 'save each move successfully',
            actual: (await keyboardSave).status(),
            expected: 200,
          })
          await page.waitForFunction(
            () => document.activeElement?.getAttribute('aria-label') === 'Reorder Review the Atlas proposal',
          )
          assert({
            given: 'a saved keyboard move',
            should: 'move the same task and keep the day title',
            actual: {
              first: await page.locator('[data-organize-list="Professional Todos"] .sky-ptext').first().innerText(),
              title: await page.title(),
            },
            expected: { first, title: 'sky · Tuesday, January 27, 2026 · Day record' },
          })
        }
        await page.getByRole('button', { name: 'Reorder Outline the next release', exact: true }).waitFor()
        assert({
          given: 'timed to-dos while organizing',
          should: 'offer no grip, since they follow the clock',
          actual: await page.locator('.sky-prow[data-timed] [data-sort-grip]').count(),
          expected: 0,
        })
        await dragRow(page, 'Outline the next release', 'Share the launch checklist with the team', false)
        await page.locator('.sky-organize-toast').getByRole('button', { name: 'Undo', exact: true }).click()
        await page.getByRole('button', { name: 'Reorder Outline the next release', exact: true }).waitFor()
        for (const text of ['Review the Atlas proposal', 'Check in with Jane Doe', 'Send the venue options'])
          await page.getByRole('checkbox', { name: `Select ${text}`, exact: true }).click()
        const beforeMove = await readFile(file, 'utf8')
        const selection = await page.locator('.sky-organize-count').innerText()
        const footerVisible = await page
          .locator('.sky-organize-bar')
          .evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight)
        assert({
          given: 'three selected items across three lists',
          should: 'keep selection separate from completion with the actions visible',
          actual: { selection, footerVisible, noStrikes: !beforeMove.includes('~~') },
          expected: { selection: '3 selected', footerVisible: true, noStrikes: true },
        })
        await page.getByRole('button', { name: 'Move to tomorrow', exact: true }).click()
        await page.locator('.sky-organize-toast').getByText('3 items moved to tomorrow', { exact: true }).waitFor()
        await page.locator('.sky-organize-toast').getByRole('button', { name: 'Undo', exact: true }).click()
        await page.locator('.sky-prow').filter({ hasText: 'Send the venue options' }).waitFor()
        assert({
          given: 'Undo after moving to tomorrow',
          should: 'restore the source file exactly',
          actual: await readFile(file, 'utf8'),
          expected: beforeMove,
        })

        const sourceView = (await (await page.request.get(`${origin}/day/${DAY.ymd}`)).json()) as DayView
        const destination = new PlainDate(sourceView.today.ymd).addDays(4)
        await page.getByRole('button', { name: 'Organize', exact: true }).click()
        await page.getByRole('checkbox', { name: 'Select Review the Atlas proposal', exact: true }).click()
        await page.getByRole('checkbox', { name: 'Select Send the venue options', exact: true }).click()
        await page.getByRole('button', { name: 'Choose date…', exact: true }).click()
        const calendar = page.getByRole('dialog')
        if (!(await calendar.locator(`[data-date="${destination.ymd}"]`).count()))
          await calendar.getByRole('button', { name: 'Next month', exact: true }).click()
        await calendar.locator(`[data-date="${destination.ymd}"]`).click()
        const dateSave = page.waitForResponse((response) => response.url().endsWith('/item/organize/move'))
        await calendar.getByRole('button', { name: 'Move 2 items', exact: true }).click()
        const dateResponse = await dateSave
        if (!dateResponse.ok()) throw new Error(`Desktop date move failed: ${await dateResponse.text()}`)
        const customUndo = (await dateResponse.json()) as { undo: string }
        await page.locator('.sky-organize-toast').getByRole('button', { name: 'Open date', exact: true }).click()
        await page.waitForURL(`${origin}/${destination.ymd}`)
        await page.locator('.sky-prow').filter({ hasText: 'Review the Atlas proposal' }).waitFor()
        const moved = (await (await page.request.get(`${origin}/day/${destination.ymd}`)).json()) as DayView
        assert({
          given: 'Choose date and Open date',
          should: 'show the new day containing the selected types',
          actual: {
            date: moved.day.ymd,
            todos: moved.record.todos.length,
            reminders: moved.record.reminders.length,
          },
          expected: { date: destination.ymd, todos: 1, reminders: 1 },
        })

        await page.goto(`${origin}/${DAY.ymd}`)
        const single = page.locator('.sky-prow').filter({ hasText: 'Outline the next release' })
        await single.getByRole('button', { name: 'Item details', exact: true }).click()
        const details = page.getByRole('dialog')
        await details.getByRole('button', { name: 'Tomorrow', exact: true }).click()
        await details.getByRole('button', { name: 'Save changes', exact: true }).click()
        await single.waitFor({ state: 'detached' })
        await page.locator('.sky-item-edit-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await single.waitFor()
        // Undo the custom-date move after the later single-item edit and Undo.
        const restored = await page.request.post(`${origin}/day/${DAY.ymd}/item/organize/undo`, {
          data: { id: customUndo.undo },
        })
        if (!restored.ok()) throw new Error(`Fixture cleanup failed: ${await restored.text()}`)
        assert({ given: 'desktop organizing', should: 'finish without browser errors', actual: errors, expected: [] })
      },
    )
  },
)

test(
  {
    name: 'mobile touch drag reorders, cancels at scroll edges, and fits narrow viewports',
    timeout: 90000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: CONTENT,
        file: `time/${dayFile(DAY)}`,
        tempPrefix: 'day-organizing-touch-',
        day: true,
        now: new ZonedDateTime('2026-01-27T08:00:00', 'UTC'),
      },
      async ({ page: desktop, origin, file, errors }) => {
        const context = await desktop
          .context()
          .browser()!
          .newContext({
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
          })
        const page = await context.newPage()
        const touch = await context.newCDPSession(page)
        const browserErrors: string[] = []
        page.on('pageerror', (error) => browserErrors.push(error.message))
        await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
        try {
          await page.goto(`${origin}/${DAY.ymd}`)
          await page.getByRole('button', { name: 'Organize', exact: true }).click()
          await dragRow(page, 'Review the Atlas proposal', 'Outline the next release', true)
          const savedRows = priorityOrderRows(await readFile(file, 'utf8')).filter(
            (row) => row.list === 'Professional Todos',
          )
          assert({
            given: 'touch reordering a task with notes',
            should: 'save the requested task order and preserve its complete Markdown block',
            actual: {
              order: savedRows.map((row) => row.raw),
              block: savedRows.find((row) => row.raw === 'Review the Atlas proposal')?.block,
            },
            expected: {
              order: [
                'Outline the next release',
                'Review the Atlas proposal',
                'Share the launch checklist with the team',
              ],
              block: '- Review the Atlas proposal\n  Keep the attached notes.',
            },
          })
          await page.getByRole('checkbox', { name: 'Select Review the Atlas proposal', exact: true }).click()
          await page.getByRole('button', { name: 'Tomorrow', exact: true }).click()
          await page.locator('.sky-organize-toast').getByText('1 item moved to tomorrow', { exact: true }).waitFor()
          await page.locator('.sky-organize-toast').getByRole('button', { name: 'Undo', exact: true }).click()
          await page.locator('.sky-prow').filter({ hasText: 'Review the Atlas proposal' }).waitFor()
          const single = page.locator('.sky-prow').filter({ hasText: 'Outline the next release' })
          await single.locator('.sky-ptext').tap()
          await page.locator('.sky-item-mobile-actions').getByRole('button', { name: 'Details', exact: true }).click()
          const details = page.getByRole('dialog')
          await details.getByRole('button', { name: 'Tomorrow', exact: true }).click()
          await details.getByRole('button', { name: 'Save changes', exact: true }).click()
          await single.waitFor({ state: 'detached' })
          await page.locator('.sky-item-edit-undo').getByRole('button', { name: 'Undo', exact: true }).click()
          await single.waitFor()
          await page.setViewportSize({ width: 320, height: 640 })
          assert({
            given: 'mobile single-item rescheduling on a narrow 320px viewport',
            should: 'support Undo without horizontal overflow',
            actual: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            expected: false,
          })

          // Edge-scroll cancel check using fake clock.
          await page.setViewportSize({ width: 390, height: 844 })
          await page.clock.install({ time: '2026-01-27T08:00:00Z' })
          const requests: string[] = []
          page.on('request', (request) => {
            if (request.url().includes('/item/organize/')) requests.push(request.url())
          })
          await page.goto(`${origin}/${DAY.ymd}`)
          await page.getByRole('button', { name: 'Organize', exact: true }).click()
          await page.clock.pauseAt('2026-01-27T08:05:00Z')
          const row = page.locator('.sky-prow').filter({ hasText: 'Review the Atlas proposal' })
          const from = (await row.locator('.sky-item-grip').boundingBox())!
          const scroll = page.locator('.sky-scroll').filter({ has: row })
          const bounds = (await scroll.boundingBox())!
          const before = await readFile(file, 'utf8')
          const initialScroll = await scroll.evaluate((node) => node.scrollTop)
          const x = from.x + from.width / 2
          await touch.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x, y: from.y + from.height / 2 }],
          })
          await touch.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x, y: bounds.y + bounds.height - 4 }],
          })
          await page.clock.runFor(160)
          assert({
            given: 'a held touch at the bottom scroll edge',
            should: 'scroll the column while the pointer stays still',
            actual: (await scroll.evaluate((node) => node.scrollTop)) > initialScroll,
            expected: true,
          })
          await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
          await page.clock.runFor(300)
          await page.locator('.sky-sort-lift').waitFor({ state: 'detached' })
          const stopped = await scroll.evaluate((node) => node.scrollTop)
          await page.clock.runFor(160)
          assert({
            given: 'a cancelled touch after edge scrolling',
            should: 'stop scrolling, put the row back, and leave the file unchanged',
            actual: {
              scrollTop: await scroll.evaluate((node) => node.scrollTop),
              rowsAside: await page.locator('.sky-prow[data-sort]').count(),
              requests,
              markdown: await readFile(file, 'utf8'),
              errors: [...browserErrors, ...errors],
            },
            expected: { scrollTop: stopped, rowsAside: 0, requests: [], markdown: before, errors: [] },
          })
        } finally {
          await touch.detach()
          await context.close()
        }
      },
    )
  },
)

test(
  {
    name: 'Sunday moves to tomorrow land on Monday and Open date shows that day on desktop and mobile',
    timeout: 60000,
  },
  async (t) => {
    const sunday = new PlainDate('2031-03-16')
    const monday = sunday.addDays(1)
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: CONTENT,
        file: `time/${dayFile(sunday)}`,
        tempPrefix: 'day-schedule-routing-',
        day: true,
        now: new ZonedDateTime('2031-03-16T08:00:00', 'UTC'),
      },
      async ({ page, origin, file, userDataDir, errors }) => {
        await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
        const timeDir = path.join(path.dirname(userDataDir), 'time')
        const mondayFile = path.join(timeDir, dayFile(monday))
        await page.setViewportSize({ width: 1500, height: 1000 })
        await page.goto(`${origin}/${sunday.ymd}`)
        const move = async (mobile: boolean) => {
          await page.getByRole('button', { name: 'Organize', exact: true }).click()
          await page.getByRole('checkbox', { name: 'Select Review the Atlas proposal', exact: true }).click()
          await page.getByRole('checkbox', { name: 'Select Send the venue options', exact: true }).click()
          const saved = page.waitForResponse((response) => response.url().endsWith('/item/organize/move'))
          await page.getByRole('button', { name: mobile ? 'Tomorrow' : 'Move to tomorrow', exact: true }).click()
          const response = await saved
          if (!response.ok()) throw new Error(await response.text())
          return (await response.json()) as { undo: string }
        }
        await move(false)
        await page.locator('.sky-organize-toast').getByText('2 items moved to tomorrow', { exact: true }).waitFor()
        await page.locator('.sky-organize-toast').getByRole('button', { name: 'Undo', exact: true }).click()
        await page.locator('.sky-prow').filter({ hasText: 'Review the Atlas proposal' }).waitFor()
        assert({
          given: 'Undo of a Sunday-to-Monday move',
          should: 'restore the source exactly and remove the day the move created',
          actual: { source: await readFile(file, 'utf8'), dayCreated: await exists(mondayFile) },
          expected: { source: CONTENT, dayCreated: false },
        })
        await page.setViewportSize({ width: 390, height: 844 })
        const result = await move(true)
        await page.locator('.sky-organize-toast').getByRole('button', { name: 'Open date', exact: true }).click()
        await page.waitForURL(`${origin}/${monday.ymd}`)
        await page.locator('.sky-prow').filter({ hasText: 'Review the Atlas proposal' }).waitFor()
        await page.locator('.sky-prow').filter({ hasText: 'Send the venue options' }).waitFor()
        assert({
          given: 'mobile Open date after a move to tomorrow',
          should: "show the tasks on Monday's page, keep attached notes, and leave the schedule alone",
          actual: {
            notes: (await readFile(mondayFile, 'utf8')).includes('  Keep the attached notes.'),
            scheduled: await exists(path.join(timeDir, 'schedule-professional.md')),
            overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            errors,
          },
          expected: { notes: true, scheduled: false, overflow: false, errors: [] },
        })
        const undo = await page.request.post(`${origin}/day/${sunday.ymd}/item/organize/undo`, {
          data: { id: result.undo },
        })
        if (!undo.ok()) throw new Error(await undo.text())
      },
    )
  },
)

const DUP_TARGET = DAY.addDays(1)
// Past the rolling seven days from the test's today (01-28), so moves there wait in the schedule.
const DUP_LATER = new PlainDate('2026-02-05')
const DUP_SCHEDULE = `## ${DUP_LATER.ymd}\n\n- Review the budget\n  Keep the scheduled notes.\n`
const DUP_SOURCE = `---
started: 08:00
ended:
---

## Professional Todos

- Review the budget
  Keep the source notes.
- Review the budget
  Keep the source notes.
- Share the outline
`
const DUP_DESTINATION = `---
started: 08:00
ended:
---

## Professional Todos

- Review the budget
  Keep the existing notes.
`

test(
  { name: 'duplicate moves and individual duplicate row actions preserve every copy and Undo cleanly', timeout: 90000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DUP_SOURCE,
        file: `time/${dayFile(DAY)}`,
        files: { [`time/${dayFile(DUP_TARGET)}`]: DUP_DESTINATION, 'time/schedule-professional.md': DUP_SCHEDULE },
        tempPrefix: 'day-duplicates-',
        day: true,
        now: new ZonedDateTime('2026-01-28T14:00:00', 'UTC'),
      },
      async ({ page, origin, file, errors }) => {
        const targetFile = path.join(file.slice(0, -dayFile(DAY).length), dayFile(DUP_TARGET))
        const scheduleFile = path.join(file.slice(0, -dayFile(DAY).length), 'schedule-professional.md')
        await page.setViewportSize({ width: 1500, height: 1000 })
        await page.route('**/schedule', (route) => route.fulfill({ json: { read: true, errors: [], meetings: [] } }))
        await page.goto(`${origin}/${DAY.ymd}`)
        await page.locator('.sky-prow').first().waitFor()
        const sourceTitle = await page.title()

        await page.getByRole('button', { name: 'Organize', exact: true }).click()
        await page.getByRole('checkbox', { name: 'Select Review the budget', exact: true }).nth(1).click()
        assert({
          given: 'one of two identical rows selected',
          should: 'select that row independently',
          actual: await page.locator('.sky-organize-count').innerText(),
          expected: '1 selected',
        })
        await page.getByRole('button', { name: 'Select all', exact: true }).click()
        await page.getByRole('button', { name: 'Choose date…', exact: true }).click()
        const calendar = page.getByRole('dialog')
        await calendar.locator(`[data-date="${DUP_TARGET.ymd}"]`).click()
        const move = page.waitForResponse((response) => response.url().endsWith('/item/organize/move'))
        await calendar.getByRole('button', { name: 'Move 3 items', exact: true }).click()
        assert({
          given: 'a bulk move to a day containing a matching task',
          should: 'move every selected row',
          actual: (await move).status(),
          expected: 200,
        })
        await calendar.waitFor({ state: 'detached' })
        const moved = await readFile(targetFile, 'utf8')
        assert({
          given: 'the saved destination',
          should: 'keep all copies and their notes',
          actual: {
            copies: moved.match(/- Review the budget/g)?.length,
            sourceNotes: moved.match(/Keep the source notes/g)?.length,
            existing: moved.includes('Keep the existing notes.'),
          },
          expected: { copies: 3, sourceNotes: 2, existing: true },
        })
        await page.locator('.sky-organize-toast').getByRole('button', { name: 'Open date', exact: true }).click()
        await page.waitForURL(`${origin}/${DUP_TARGET.ymd}`)
        const copies = page.locator('.sky-prow').filter({ hasText: 'Review the budget' })
        await copies.nth(2).waitFor()
        const targetTitle = await page.title()
        await page.goBack()
        await page.locator('.sky-organize-toast').waitFor({ state: 'detached' })
        await page.waitForFunction((title) => document.title === title, sourceTitle)
        const backTitle = await page.title()
        await page.goForward()
        await copies.nth(2).waitFor()
        await page.waitForFunction((title) => document.title === title, targetTitle)
        assert({
          given: 'navigation and browser history between days',
          should: 'keep meaningful day titles in sync',
          actual: { distinct: targetTitle !== sourceTitle, source: backTitle, forward: await page.title() },
          expected: { distinct: true, source: sourceTitle, forward: targetTitle },
        })

        const check = page.waitForResponse((response) => response.url().endsWith('/item'))
        await copies.nth(2).getByRole('button', { name: 'Mark done', exact: true }).click()
        assert({
          given: 'checking a moved duplicate',
          should: 'save successfully',
          actual: (await check).status(),
          expected: 200,
        })
        await page.getByRole('button', { name: /^Completed ·/ }).click()
        await page.getByRole('button', { name: 'Mark not done', exact: true }).waitFor()
        assert({
          given: 'one checked duplicate',
          should: 'keep both other copies open',
          actual: await page.getByRole('button', { name: 'Mark not done', exact: true }).count(),
          expected: 1,
        })
        await page.getByRole('button', { name: 'Undo', exact: true }).click()
        await page.getByRole('button', { name: 'Mark not done', exact: true }).waitFor({ state: 'detached' })

        await copies.nth(2).getByRole('button', { name: 'Item details', exact: true }).click()
        const details = page.getByRole('dialog')
        await details.getByRole('textbox', { name: 'Item text', exact: true }).fill('Review the revised budget')
        const edit = page.waitForResponse((response) => response.url().endsWith('/item/edit'))
        await details.getByRole('button', { name: 'Save changes', exact: true }).click()
        assert({
          given: 'editing a moved duplicate',
          should: 'save that row independently',
          actual: (await edit).status(),
          expected: 200,
        })
        await details.waitFor({ state: 'detached' })
        await page.locator('.sky-item-edit-undo').getByRole('button', { name: 'Undo', exact: true }).click()
        await copies.nth(2).waitFor()

        await copies.nth(2).getByRole('button', { name: 'Item details', exact: true }).click()
        const deletion = page.waitForResponse((response) => response.url().endsWith('/item/delete'))
        await details.getByRole('button', { name: 'Delete', exact: true }).click()
        assert({
          given: 'deleting one duplicate',
          should: 'remove that row independently',
          actual: (await deletion).status(),
          expected: 200,
        })
        await page.waitForFunction(() => document.querySelectorAll('.sky-prow').length === 3)
        await page.getByRole('button', { name: 'Undo', exact: true }).click()
        await copies.nth(2).waitFor()
        assert({
          given: 'Undo after editing, checking and deleting individual duplicates',
          should: 'restore all destination bytes with no browser errors',
          actual: { destination: await readFile(targetFile, 'utf8'), errors },
          expected: { destination: moved, errors: [] },
        })

        await page.getByRole('button', { name: 'Organize', exact: true }).click()
        await page.getByRole('button', { name: 'Select all', exact: true }).click()
        await page.getByRole('button', { name: 'Choose date…', exact: true }).click()
        await calendar.getByRole('button', { name: 'Next month', exact: true }).click()
        await calendar.locator(`[data-date="${DUP_LATER.ymd}"]`).click()
        const schedule = page.waitForResponse((response) => response.url().endsWith('/item/organize/move'))
        await calendar.getByRole('button', { name: 'Move 4 items', exact: true }).click()
        assert({
          given: 'a move past the next seven days with matching scheduled rows',
          should: 'keep every selected copy',
          actual: (await schedule).status(),
          expected: 200,
        })
        await page.locator('.sky-organize-toast').getByRole('button', { name: 'Open date', exact: true }).click()
        await page.waitForURL(`${origin}/week/${Week.of(DUP_LATER)}`)
        const scheduledCopies = page.locator('.sky-qrow').filter({ hasText: 'Review the budget' })
        await scheduledCopies.nth(3).waitFor()
        await page.waitForFunction(() => document.title.includes('Week 2026-W06'))
        const remove = page.waitForResponse((response) => response.url().endsWith('/queue/remove'))
        await scheduledCopies.nth(3).getByRole('button', { name: 'Remove', exact: true }).click()
        assert({
          given: 'removing one scheduled duplicate',
          should: 'remove that copy independently',
          actual: (await remove).status(),
          expected: 200,
        })
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll('.sky-qrow')].filter((row) => row.textContent?.includes('Review the budget'))
              .length === 3,
        )
        assert({
          given: 'duplicate rows displayed and changed on a future week',
          should: 'preserve the existing scheduled copy and raise no browser errors',
          actual: { existing: (await readFile(scheduleFile, 'utf8')).includes('Keep the scheduled notes.'), errors },
          expected: { existing: true, errors: [] },
        })
      },
    )
  },
)
