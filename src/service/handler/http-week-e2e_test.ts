import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { composeBody } from '#lib/weekPlan/ai.ts'
import type { ComposeInput, ProposeInput, WeekPlanning } from '#lib/weekPlan/types.ts'
import { exists } from '#shared/fs/mod.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import { dayDir, dayFile, weekDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime, Week, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const WEEK = Week.parse('2031-W11')
/** Tuesday morning of the week being planned. */
const PLAN_NOW = new ZonedDateTime(new PlainDateTime('08:00', '2031-03-11'), 'America/Chicago')
/** Monday morning of the following week (for day selection and weekly summary). */
const FOLLOWUP_NOW = new ZonedDateTime(new PlainDateTime('08:00', '2031-03-17'), 'America/Chicago')
const planPath = path.join('time', weekDir(WEEK.startInYear), 'week.md')
const summaryPath = path.join('time', weekDir(WEEK.startInYear), 'summary.md')

const SUMMARY =
  [
    '---\ntitle: Weekly Summary\n---',
    '# Weekly Summary',
    '## Big Accomplishments',
    '### The first team ran Atlas',
    'Jane completed a pilot without a walkthrough.',
    'The team can now run its own intake.',
    '**Days:** 2031-03-10',
    '## Against the Plan',
    '| Goal | Result | Actual | Target | Revised target | Unit | Evidence | Days |\n|---|---|---|---|---|---|---|---|\n| Pilot intake | Met revised target | 3 | 5 | 3 | requests | Three requests landed. | 2031-03-10 |',
    '## What Changed',
    '| Change | Before | After | Reason | Days |\n|---|---|---|---|---|\n| Intake | Guided | Independent | The guide was ready. | 2031-03-10 |',
    '## Daily Highlights',
    '### 2031-03-10 — Testing independent intake',
    '- **Intake.** Jane tried the new guide.',
    '## Open Loops',
    '**Owed by Jane**\n\n- Send the draft guide.',
    '**Owed to Jane**\n\n- A response on pilot timing.',
  ].join('\n\n') + '\n'
const DAILY = '# Daily summary\n\nThe Atlas checklist was reviewed and the next steps were written down.\n'

interface Calls {
  propose: ProposeInput[]
  compose: ComposeInput[]
  revise: string[]
}

/** Sky's part, scripted: a fixed proposal, the real assembly of the chosen lines, and a one-word change. */
function planner(calls: Calls, fail: { propose?: boolean; compose?: boolean } = {}): WeekPlanning {
  return {
    async propose(_week, _today, input, progress) {
      calls.propose.push(input)
      progress?.({ stage: 'context' })
      progress?.({ stage: 'thinking', documents: 12 })
      if (fail.propose) throw new Error('The model is unavailable.')
      return {
        proposal: {
          priorities: input.priorities?.length
            ? input.priorities.map((priority) => ({ ...priority, origin: 'kept' as const }))
            : [
                { text: 'Atlas launch readiness', why: 'The launch date is fixed.', origin: 'kept' },
                { text: 'Hire the ops lead', why: 'The team is stretched.', origin: 'new' },
              ],
          dropped: input.priorities?.length ? [] : [{ text: 'Close the Q4 books', why: 'The quarter closed.' }],
          goals: input.direction
            ? [
                {
                  category: 'Professional',
                  text: 'Pack the Atlas demo kit',
                  stamp: 'Your direction',
                  why: 'You travel Thursday.',
                  pick: true,
                },
              ]
            : [
                {
                  category: 'Professional',
                  text: 'Sign off the Atlas checklist',
                  stamp: 'Due Thursday',
                  why: 'The launch depends on it.',
                  pick: true,
                },
                {
                  category: 'Professional',
                  text: 'Decide whether to renew the vendor contract',
                  stamp: 'Open decision',
                  why: 'It lapses Friday.',
                  pick: true,
                },
                {
                  category: 'Professional',
                  text: 'Ensure Jane Doe’s board update goes out',
                  stamp: 'Carried a week',
                  why: 'It could wait.',
                  pick: false,
                },
                {
                  category: 'Personal',
                  text: 'Walk on five mornings',
                  stamp: 'Streak',
                  why: 'Four mornings last week.',
                  pick: true,
                },
              ],
        },
        read: ['Last week’s summary', 'Your 2 goals'],
        stackFrom: '2031-W06',
      }
    },
    async compose(_week, _today, input, progress) {
      calls.compose.push(input)
      progress?.({ stage: 'thinking' })
      if (fail.compose) throw new Error('The model is unavailable.')
      return composeBody(input, {
        summaryLine: 'Atlas ships, and the vendor question gets an answer',
        summary: 'Atlas ships this week. The vendor contract gets its decision before it lapses.',
        tidied: [{ number: 1, text: 'Call the auditors about Q1', why: '' }],
      })
    },
    async revise(_week, _today, input) {
      calls.revise.push(input.feedback)
      return {
        summaryLine: input.plan.summaryLine,
        body: input.plan.body.replace('Atlas ships this week.', 'Atlas ships.'),
      }
    },
  }
}

test({ name: 'week days open without files and first edits prepare unstarted days', timeout: 45000 }, async (t) => {
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: '# Example\n',
      tempPrefix: 'week-day-selection-',
      day: true,
      now: FOLLOWUP_NOW,
    },
    async ({ page, origin, file, errors }) => {
      const root = path.dirname(path.dirname(file))
      const tuesday = new PlainDate('2031-03-18')
      const tuesdayFile = path.join(root, 'time', dayFile(tuesday))
      await page.goto(`${origin}/week`)
      await page.getByRole('button', { name: /Tuesday Mar 18/ }).click()
      await page.getByRole('button', { name: 'Add a reminder', exact: true }).waitFor()
      const untouched = !(await exists(tuesdayFile))
      await page.getByRole('button', { name: 'Add a reminder', exact: true }).click()
      const text = page.getByRole('textbox', { name: 'Item text', exact: true })
      await text.fill('Water the plants')
      await text.press('Enter')
      await page.locator('.sky-ptext').filter({ hasText: 'Water the plants' }).waitFor()
      const tuesdayDay = DayDocument.fromMarkdown(await readFile(tuesdayFile, 'utf8'))

      const nextMonday = new PlainDate('2031-03-24')
      const nextMondayFile = path.join(root, 'time', dayFile(nextMonday))
      await page.goto(`${origin}/week/2031-W13`)
      await page.getByRole('button', { name: /Monday Mar 24/ }).click()
      await page.getByRole('button', { name: 'Add a to-do', exact: true }).waitFor()
      const futureUntouched = !(await exists(nextMondayFile))
      await page.getByRole('button', { name: 'Add a to-do', exact: true }).click()
      await text.fill('Review the Atlas outline')
      await text.press('Enter')
      await page.locator('.sky-ptext').filter({ hasText: 'Review the Atlas outline' }).waitFor()
      const mondayDay = DayDocument.fromMarkdown(await readFile(nextMondayFile, 'utf8'))

      assert({
        given: 'an upcoming day in this week and a day in an uncreated future week',
        should: 'navigate without writing, then save each item to an unstarted day file',
        actual: {
          untouched,
          futureUntouched,
          tuesdayStarted: tuesdayDay.started,
          tuesdayReminders: tuesdayDay.lists.find((list) => list.title === 'Reminders')?.items,
          mondayStarted: mondayDay.started,
          mondayTodos: mondayDay.lists.find((list) => list.title === 'Professional Todos')?.items,
          errors,
        },
        expected: {
          untouched: true,
          futureUntouched: true,
          tuesdayStarted: undefined,
          tuesdayReminders: ['Water the plants'],
          mondayStarted: undefined,
          mondayTodos: ['Review the Atlas outline'],
          errors: [],
        },
      })
    },
  )
})

test(
  { name: 'a week is planned from its page: Sky proposes, the person chooses, and the plan is saved', timeout: 90000 },
  async (t) => {
    const calls: Calls = { propose: [], compose: [], revise: [] }
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Example\n',
        tempPrefix: 'week-plan-browser-',
        day: true,
        now: PLAN_NOW,
        week: () => ({ startDay: async () => {}, planning: planner(calls) }),
      },
      async ({ page, origin, file, errors }) => {
        const dialog = page.getByRole('dialog', { name: 'Plan this week' })
        const button = (name: string) => dialog.getByRole('button', { name, exact: true })

        await page.goto(`${origin}/week/${WEEK}`)
        await page.getByText('No plan for this week yet.', { exact: false }).waitFor()
        await maybeScreenshot(page, 'week-plan-1-page.png')
        await page.getByRole('button', { name: 'Plan this week', exact: true }).click()

        // Step one: the order, as Sky brought it up to date.
        await dialog.getByRole('heading', { name: 'What comes first right now?' }).waitFor()
        await page.waitForFunction(() => document.title === 'sky · Week 2031-W11 · Plan · Priorities')
        const stamps = await dialog.locator('.sky-wplan-priorities .sky-wplan-why b').allTextContents()
        await maybeScreenshot(page, 'week-plan-2-priorities.png')
        await dialog.getByText('Sky left out 1 from week 6').click()
        await button('Put “Close the Q4 books” back').click()
        await button('Remove “Hire the ops lead”').click()
        await dialog.getByRole('textbox', { name: 'Add a priority' }).fill('Rest on Sunday')
        await page.keyboard.press('Enter')
        // The order is sorted by dragging a row's grip, and stepped with the arrow keys while the grip has them.
        const grip = button('Reorder “Rest on Sunday”')
        const second = (await dialog.locator('.sky-wplan-priorities li').nth(1).boundingBox())!
        await grip.hover()
        await page.mouse.down()
        await page.mouse.move(second.x + 20, second.y + 6, { steps: 8 })
        await maybeScreenshot(page, 'week-plan-2-dragging.png')
        await page.mouse.up()
        const order = () => dialog.locator('.sky-wplan-priorities .sky-wplan-text').allTextContents()
        await page.waitForFunction(
          () => document.querySelectorAll('.sky-wplan-priorities .sky-wplan-text')[1]?.textContent === 'Rest on Sunday',
        )
        const dragged = await order()
        await button('Reorder “Close the Q4 books”').focus()
        await page.keyboard.press('ArrowUp')
        const stepped = await order()
        await page.keyboard.press('ArrowDown')
        // With a mouse, the row's own words lift it too, and Escape puts it back.
        const reason = dialog.getByText('The quarter closed.')
        const first = (await dialog.locator('.sky-wplan-priorities li').first().boundingBox())!
        const words = (await reason.boundingBox())!
        await page.mouse.move(words.x + 30, words.y + words.height / 2)
        await page.mouse.down()
        await page.mouse.move(words.x + 30, first.y + 4, { steps: 8 })
        await dialog.locator('.sky-wplan-priorities[data-sorting]').waitFor()
        await page.keyboard.press('Escape')
        await page.mouse.up()
        await dialog.locator('.sky-wplan-priorities:not([data-sorting])').waitFor()
        const stillOpen = await dialog.getByRole('heading', { name: 'What comes first right now?' }).isVisible()
        await button('Continue').click()

        // Step two: Sky's picks arrive ticked; untick one, edit an unpicked goal (auto-ticking it),
        // cancel an edit with Escape, add and edit a typed goal, then sort.
        await dialog.getByRole('heading', { name: 'What do you want done by Sunday?' }).waitFor()
        await page.waitForFunction(() => document.title === 'sky · Week 2031-W11 · Plan · Goals')
        const ticked = await dialog.getByRole('checkbox', { checked: true }).count()
        await maybeScreenshot(page, 'week-plan-3-goals.png')
        await dialog.getByRole('checkbox', { name: 'Walk on five mornings' }).click()
        const professional = dialog.getByRole('region', { name: 'Professional goals' })
        // Clicking an unpicked proposed goal's text edits it in place and ticks it on commit.
        const boardGoal = professional.getByRole('textbox', { name: 'Professional goal 3' })
        await boardGoal.click()
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.type('Ensure Jane Doe’s board deck goes out')
        await page.keyboard.press('Enter')
        const editedUnpickedNowChecked = await dialog
          .getByRole('checkbox', { name: 'Ensure Jane Doe’s board deck goes out' })
          .isChecked()
        // Pressing Escape while editing reverts the wording and keeps the dialog open.
        const checklistGoal = professional.getByRole('textbox', { name: 'Professional goal 1' })
        await checklistGoal.click()
        await page.keyboard.type(' (draft)')
        await page.keyboard.press('Escape')
        const editEscapeKeptOpen = await dialog
          .getByRole('heading', { name: 'What do you want done by Sunday?' })
          .isVisible()
        const checklistAfterEditEscape = await checklistGoal.textContent()
        await dialog.getByRole('textbox', { name: 'Add your own professional goal' }).fill('call auditors re q1')
        await page.keyboard.press('Enter')
        const typedGoal = professional.getByRole('textbox', { name: 'Professional goal 4' })
        await typedGoal.click()
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.type('call auditors about q1')
        await page.keyboard.press('Enter')
        const goalOrder = () => professional.locator('.sky-wplan-text').allTextContents()
        const lonePersonalGrip = await button('Reorder “Walk on five mornings”').count()
        // Goals are sorted within their category by dragging the grip, without toggling their checkbox.
        const goalGrip = button('Reorder “call auditors about q1”')
        await goalGrip.hover()
        const firstGoal = (await professional.locator('li').first().boundingBox())!
        await page.mouse.down()
        await page.mouse.move(firstGoal.x + 20, firstGoal.y + 6, { steps: 8 })
        await maybeScreenshot(page, 'week-plan-3-goals-dragging.png')
        await page.mouse.up()
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[aria-label="Professional goals"] .sky-wplan-text')[0]?.textContent ===
            'call auditors about q1',
        )
        const goalsDragged = await goalOrder()
        const draggedStillChecked = await dialog.getByRole('checkbox', { name: 'call auditors about q1' }).isChecked()
        // Arrow keys on a goal grip step it up or down and keep focus on the grip.
        const boardGrip = button('Reorder “Ensure Jane Doe’s board deck goes out”')
        await boardGrip.focus()
        await page.keyboard.press('ArrowUp')
        const goalsStepped = await goalOrder()
        const gripKeptFocus = await boardGrip.evaluate((el) => el === document.activeElement)
        // With a mouse, a goal's words lift it too; dropping reorders without toggling, and Escape puts it back.
        const checklistTitle = professional.getByText('Sign off the Atlas checklist')
        const checklistTitleBox = (await checklistTitle.boundingBox())!
        const thirdGoalBox = (await professional.locator('li').nth(2).boundingBox())!
        await page.mouse.move(checklistTitleBox.x + 30, checklistTitleBox.y + checklistTitleBox.height / 2)
        await page.mouse.down()
        await page.mouse.move(checklistTitleBox.x + 30, thirdGoalBox.y + thirdGoalBox.height - 6, { steps: 8 })
        await page.mouse.up()
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[aria-label="Professional goals"] .sky-wplan-text')[2]?.textContent ===
            'Sign off the Atlas checklist',
        )
        const goalsBodyDragged = await goalOrder()
        const bodyDraggedStillChecked = await dialog
          .getByRole('checkbox', { name: 'Sign off the Atlas checklist' })
          .isChecked()
        const checklistWhy = professional.getByText('The launch depends on it.')
        const checklistBox = (await checklistWhy.boundingBox())!
        const topGoalBox = (await professional.locator('li').first().boundingBox())!
        await page.mouse.move(checklistBox.x + 30, checklistBox.y + checklistBox.height / 2)
        await page.mouse.down()
        await page.mouse.move(checklistBox.x + 30, topGoalBox.y + 4, { steps: 8 })
        await professional.locator('.sky-wplan-goals[data-sorting]').waitFor()
        await page.keyboard.press('Escape')
        await page.mouse.up()
        await professional.locator('.sky-wplan-goals:not([data-sorting])').waitFor()
        const goalsStillOpen = await dialog
          .getByRole('heading', { name: 'What do you want done by Sunday?' })
          .isVisible()
        const escapedStillChecked = await dialog
          .getByRole('checkbox', { name: 'Sign off the Atlas checklist' })
          .isChecked()
        const goalsAfterEscape = await goalOrder()
        await button('Reorder “Sign off the Atlas checklist”').focus()
        await page.keyboard.press('ArrowUp')
        const tally = await dialog.locator('.sky-wplan-tally').textContent()

        // The draft is the browser's: it outlives the dialog and a reload.
        await page.setViewportSize({ width: 390, height: 844 })
        await page.reload()
        await page.getByRole('button', { name: 'Continue planning', exact: true }).click()
        await dialog.getByRole('heading', { name: 'What do you want done by Sunday?' }).waitFor()
        const restored = await dialog.locator('.sky-wplan-tally').textContent()
        const restoredGoals = await goalOrder()
        const fits = await dialog.evaluate((element) => {
          const bounds = element.getBoundingClientRect()
          return (
            bounds.left >= 0 &&
            bounds.right <= window.innerWidth &&
            [...element.querySelectorAll('.sky-wplan-row, .sky-wplan-add, footer button')].every((child) => {
              const box = child.getBoundingClientRect()
              return box.left >= bounds.left - 1 && box.right <= bounds.right + 1
            })
          )
        })
        await maybeScreenshot(page, 'week-plan-4-goals-phone.png')
        await page.setViewportSize({ width: 1280, height: 900 })
        await button('Continue').click()

        // Step three: the plan as a document; Sky changes it when asked, and it is typed in directly.
        await dialog.getByRole('heading', { name: 'Your week, as it will be saved' }).waitFor()
        await page.waitForFunction(() => document.title === 'sky · Week 2031-W11 · Plan · Review')
        const writing = dialog.getByRole('textbox', { name: 'The week’s plan' })
        await writing.getByText('Call the auditors about Q1').waitFor()
        await maybeScreenshot(page, 'week-plan-5-review.png')
        await button('Refine with Sky').click()
        await dialog.getByRole('textbox', { name: 'Refine with Sky' }).fill('Shorten the summary.')
        await button('Refine plan').click()
        await writing.getByText('Atlas ships. The vendor contract gets its decision before it lapses.').waitFor()
        // A click past a line's last word puts the caret at its end, on every platform.
        const line = writing.getByText('Rest on Sunday')
        const box = (await line.boundingBox())!
        await line.click({ position: { x: box.width - 4, y: box.height / 2 } })
        await page.keyboard.type(', phone off')
        await button('Back').click()
        await button('Continue').click()
        await writing.getByText('Rest on Sunday, phone off').waitFor()
        await button('Save plan').click()

        // The page shows the plan, and the way to plan is gone.
        const plan = page.locator('.sky-block', { hasText: 'goals done' })
        await plan.getByText('Rest on Sunday, phone off').waitFor()
        await page.waitForFunction(() => document.title === 'sky · Week 2031-W11')
        await maybeScreenshot(page, 'week-plan-6-saved.png')
        const root = path.dirname(path.dirname(file))
        assert({
          given: 'a week planned from its page, with the dialog closed and the page reloaded midway',
          should:
            'ask Sky once, write the plan from exactly what was chosen, keep the draft across the reload, and save one file',
          actual: {
            stamps,
            sorted: { dragged, stepped, afterEscape: stillOpen },
            goalsEdited: {
              editedUnpickedNowChecked,
              editEscapeKeptOpen,
              checklistAfterEditEscape,
            },
            goalsSorted: {
              lonePersonalGrip,
              dragged: goalsDragged,
              draggedStillChecked,
              stepped: goalsStepped,
              gripKeptFocus,
              bodyDragged: goalsBodyDragged,
              bodyDraggedStillChecked,
              afterEscape: goalsAfterEscape,
              stillOpen: goalsStillOpen,
              escapedStillChecked,
              restored: restoredGoals,
            },
            ticked,
            tally,
            restored,
            fits,
            calls: { propose: calls.propose, composed: calls.compose.length, revise: calls.revise },
            chosen: calls.compose[0],
            planning: await page.getByRole('button', { name: /^(Plan this week|Continue planning)$/ }).count(),
            link: await page.getByRole('link', { name: 'Plan', exact: true }).getAttribute('href'),
            saved: await readFile(path.join(root, planPath), 'utf8'),
            errors,
          },
          expected: {
            stamps: ['Kept from week 6.', 'New.'],
            sorted: {
              dragged: ['Atlas launch readiness', 'Rest on Sunday', 'Close the Q4 books'],
              stepped: ['Atlas launch readiness', 'Close the Q4 books', 'Rest on Sunday'],
              afterEscape: true,
            },
            goalsEdited: {
              editedUnpickedNowChecked: true,
              editEscapeKeptOpen: true,
              checklistAfterEditEscape: 'Sign off the Atlas checklist',
            },
            goalsSorted: {
              lonePersonalGrip: 0,
              dragged: [
                'call auditors about q1',
                'Sign off the Atlas checklist',
                'Decide whether to renew the vendor contract',
                'Ensure Jane Doe’s board deck goes out',
              ],
              draggedStillChecked: true,
              stepped: [
                'call auditors about q1',
                'Sign off the Atlas checklist',
                'Ensure Jane Doe’s board deck goes out',
                'Decide whether to renew the vendor contract',
              ],
              gripKeptFocus: true,
              bodyDragged: [
                'call auditors about q1',
                'Ensure Jane Doe’s board deck goes out',
                'Sign off the Atlas checklist',
                'Decide whether to renew the vendor contract',
              ],
              bodyDraggedStillChecked: true,
              afterEscape: [
                'call auditors about q1',
                'Ensure Jane Doe’s board deck goes out',
                'Sign off the Atlas checklist',
                'Decide whether to renew the vendor contract',
              ],
              stillOpen: true,
              escapedStillChecked: true,
              restored: [
                'call auditors about q1',
                'Sign off the Atlas checklist',
                'Ensure Jane Doe’s board deck goes out',
                'Decide whether to renew the vendor contract',
              ],
            },
            ticked: 3,
            tally: '4 of 5 picked',
            restored: '4 of 5 picked',
            fits: true,
            calls: { propose: [{}], composed: 1, revise: ['Shorten the summary.'] },
            chosen: {
              priorities: [
                { text: 'Atlas launch readiness', why: 'The launch date is fixed.' },
                { text: 'Rest on Sunday', why: '' },
                { text: 'Close the Q4 books', why: 'The quarter closed.' },
              ],
              goals: [
                { category: 'Professional', text: 'call auditors about q1', why: '', own: true },
                {
                  category: 'Professional',
                  text: 'Sign off the Atlas checklist',
                  why: 'The launch depends on it.',
                  own: false,
                },
                {
                  category: 'Professional',
                  text: 'Ensure Jane Doe’s board deck goes out',
                  why: 'It could wait.',
                  own: false,
                },
                {
                  category: 'Professional',
                  text: 'Decide whether to renew the vendor contract',
                  why: 'It lapses Friday.',
                  own: false,
                },
              ],
            },
            planning: 0,
            link: `/explorer/${planPath}`,
            saved: [
              '---',
              'created: 2031-03-11',
              'updated: 2031-03-11',
              'summary: Atlas ships, and the vendor question gets an answer',
              '---',
              '',
              '# 2031-W11: Week Plan',
              '',
              '## Summary',
              '',
              'Atlas ships. The vendor contract gets its decision before it lapses.',
              '',
              '## Priorities',
              '',
              '1. Atlas launch readiness',
              '   - WHY: The launch date is fixed.',
              '2. Rest on Sunday, phone off',
              '3. Close the Q4 books',
              '   - WHY: The quarter closed.',
              '',
              '## Goals',
              '',
              '### Professional',
              '',
              '- Call the auditors about Q1',
              '- Sign off the Atlas checklist',
              '  - WHY: The launch depends on it.',
              '- Ensure Jane Doe’s board deck goes out',
              '  - WHY: It could wait.',
              '- Decide whether to renew the vendor contract',
              '  - WHY: It lapses Friday.',
              '',
              '### Personal',
              '',
            ].join('\n'),
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'a week is still planned when Sky cannot be reached, and a direction rethinks only the goals',
    timeout: 90000,
  },
  async (t) => {
    const calls: Calls = { propose: [], compose: [], revise: [] }
    const fail = { propose: true, compose: true }
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Example\n',
        tempPrefix: 'week-plan-offline-',
        day: true,
        now: PLAN_NOW,
        week: () => ({ startDay: async () => {}, planning: planner(calls, fail) }),
      },
      async ({ page, origin, file, errors }) => {
        const dialog = page.getByRole('dialog', { name: 'Plan this week' })
        const button = (name: string) => dialog.getByRole('button', { name, exact: true })
        await page.goto(`${origin}/week/${WEEK}`)
        await page.getByRole('button', { name: 'Plan this week', exact: true }).click()
        await dialog.getByRole('alert').waitFor()
        const message = await dialog.getByRole('alert').textContent()

        // By hand: the lists start empty and take typing.
        await button('Plan without Sky').click()
        await dialog.getByRole('textbox', { name: 'Add a priority' }).fill('Atlas launch readiness')
        await page.keyboard.press('Enter')
        await button('Continue').click()
        await dialog.getByRole('textbox', { name: 'Add your own personal goal' }).fill('Walk on five mornings')
        await page.keyboard.press('Enter')

        // Sky comes back for a rethink: the typed goal and the order stay, its goals arrive.
        fail.propose = false
        await dialog.getByText('Give Sky some direction').click()
        await dialog.getByRole('textbox', { name: 'Direction for the week' }).fill('Travel Thursday.')
        await button('Rethink the week').click()
        await dialog.getByText('Pack the Atlas demo kit').waitFor()
        const rethought = await dialog.locator('.sky-wplan-rethought').textContent()
        const goals = await dialog.locator('.sky-wplan-goal .sky-wplan-text').allTextContents()

        // The summary cannot be written: the chosen lines are saved as they are.
        await button('Continue').click()
        await dialog.getByRole('alert').waitFor()
        await button('Continue without Sky').click()
        await dialog.getByRole('heading', { name: 'Your week, as it will be saved' }).waitFor()
        await button('Save plan').click()
        await page.locator('.sky-block', { hasText: 'goals done' }).getByText('Pack the Atlas demo kit').waitFor()
        const root = path.dirname(path.dirname(file))
        assert({
          given: 'a model that fails the first read and the writing, and answers the rethink in between',
          should: 'name the week in the failure, keep planning by hand, and save the chosen lines without a summary',
          actual: {
            message: message?.startsWith('Sky could not propose Week 11: The model is unavailable.'),
            rethought,
            goals,
            rethink: calls.propose[1],
            saved: (await readFile(path.join(root, planPath), 'utf8')).split('\n').slice(3),
            errors,
          },
          expected: {
            message: true,
            rethought: 'Sky reread the week with your direction: “Travel Thursday.”',
            goals: ['Pack the Atlas demo kit', 'Walk on five mornings'],
            rethink: { direction: 'Travel Thursday.', priorities: [{ text: 'Atlas launch readiness', why: '' }] },
            saved: [
              'summary: Week plan for 2031-W11',
              '---',
              '',
              '# 2031-W11: Week Plan',
              '',
              '## Summary',
              '',
              '## Priorities',
              '',
              '1. Atlas launch readiness',
              '',
              '## Goals',
              '',
              '### Professional',
              '',
              '- Pack the Atlas demo kit',
              '  - WHY: You travel Thursday.',
              '',
              '### Personal',
              '',
              '- Walk on five mornings',
              '',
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
    name: 'weekly summary starts from the page, survives navigation and reload, and opens the saved file',
    timeout: 60000,
  },
  async (t) => {
    let finish!: () => void
    const wait = new Promise<void>((resolve) => {
      finish = resolve
    })
    const calls: unknown[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Example\n',
        tempPrefix: 'week-summary-browser-',
        day: true,
        now: FOLLOWUP_NOW,
        files: { [path.join('time', dayDir(WEEK.days[0]), 'summary.md')]: DAILY },
        week: (base) => ({
          startDay: async () => {},
          summarizeWeek: async (week, input) => {
            calls.push([week.toString(), input])
            await wait
            await writeFile(path.join(base, summaryPath), SUMMARY)
          },
        }),
      },
      async ({ page, origin, file, errors }) => {
        const block = page.getByRole('region', { name: 'Weekly summary', exact: true })
        const generate = block.getByRole('button', { name: 'Generate weekly summary', exact: true })
        try {
          await page.goto(`${origin}/week/${WEEK}`)
          await generate.waitFor()
          await page.waitForFunction(() => document.title === 'sky · Week 2031-W11')
          const needsChoice = await generate.isDisabled()
          await block.locator('summary').click()
          await block.getByRole('button', { name: 'Review Tuesday', exact: true }).waitFor()
          await block.getByRole('checkbox', { name: 'Generate with the available daily summaries' }).check()
          await generate.click()
          await block.getByRole('status').filter({ hasText: 'Generating the weekly summary' }).waitFor()
          await page.reload()
          await block.getByRole('status').filter({ hasText: 'Generating the weekly summary' }).waitFor()

          await page.getByRole('button', { name: '‹ This week', exact: true }).click()
          await page.waitForFunction(() => document.title === 'sky · Week 2031-W12')
          await page.getByText('Days', { exact: true }).first().waitFor()
          const currentHasNoTrigger = (await generate.count()) === 0
          await page.goBack()
          await page.waitForFunction(() => document.title === 'sky · Week 2031-W11')
          await block.getByRole('status').filter({ hasText: 'Generating the weekly summary' }).waitFor()
          await page.goForward()
          await page.waitForFunction(() => document.title === 'sky · Week 2031-W12')
          await page.goBack()
          await page.waitForFunction(() => document.title === 'sky · Week 2031-W11')
          finish()

          const saved = block.getByRole('link', { name: 'Read full summary', exact: true })
          await saved.waitFor()
          await block.getByRole('heading', { name: 'The first team ran Atlas' }).waitFor()
          await block.getByRole('progressbar', { name: 'Pilot intake' }).waitFor()
          await block.getByRole('heading', { name: 'What changed', exact: true }).waitFor()
          await block.getByRole('heading', { name: 'Testing independent intake' }).waitFor()
          const visibleCommitmentLists = await block.getByText(/^Owed (by|to) Jane$/).count()
          await page.waitForFunction(() => document.title === 'sky · Week 2031-W11 · Summary')
          const root = path.dirname(path.dirname(file))
          const selected = await block.locator('.wr-lead .wr-prose').evaluate((prose) => {
            const range = document.createRange()
            range.selectNodeContents(prose)
            const selection = document.getSelection()!
            selection.removeAllRanges()
            selection.addRange(range)
            return selection.toString()
          })
          const edited = SUMMARY.replace('The guide was ready.', 'The guide reached the team.')
          await writeFile(path.join(root, summaryPath), edited)
          await block.getByText('The guide reached the team.', { exact: true }).waitFor()
          const selectionSurvived =
            selected.length > 0 && selected === (await page.evaluate(() => document.getSelection()?.toString()))
          await page.getByText('Week record', { exact: true }).click()
          await page.waitForURL((url) => url.searchParams.get('view') === 'record')
          await page.reload()
          await page.waitForFunction(() => document.title === 'sky · Week 2031-W11 · Week record')
          await block.getByRole('button', { name: 'Read weekly summary' }).waitFor()
          await page.goBack()
          await saved.waitFor()
          await block.getByRole('link', { name: 'Testing independent intake' }).click()
          await page.waitForURL('**/2031-03-10?view=summary')
          await page.goBack()
          await saved.waitFor()
          const savedHref = await saved.getAttribute('href')
          await page.setViewportSize({ width: 390, height: 844 })
          await page.reload()
          await saved.waitFor()
          const fits = await block.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            return (
              bounds.left >= 0 &&
              bounds.right <= window.innerWidth &&
              [...element.querySelectorAll('p, a, button')].every((child) => {
                const box = child.getBoundingClientRect()
                return box.left >= bounds.left && box.right <= bounds.right && child.scrollWidth <= child.clientWidth
              })
            )
          })
          await maybeScreenshot(page, 'weekly-summary-mobile.png', { fullPage: true })
          await saved.click()
          await page.waitForURL(`**/explorer/${summaryPath}`)
          await page.waitForFunction(() => document.title === 'sky · Weekly Summary')
          assert({
            given: 'partial daily coverage and a summary running through reload and browser history',
            should:
              'require the explicit choice, generate the selected week once, fit on mobile, and link the saved summary',
            actual: {
              needsChoice,
              currentHasNoTrigger,
              fits,
              selectionSurvived,
              visibleCommitmentLists,
              savedHref,
              calls,
              saved: await readFile(path.join(root, summaryPath), 'utf8'),
              errors,
            },
            expected: {
              needsChoice: true,
              currentHasNoTrigger: true,
              fits: true,
              selectionSurvived: true,
              visibleCommitmentLists: 0,
              savedHref: `/explorer/${summaryPath}`,
              calls: [['2031-W11', { allowMissing: true }]],
              saved: edited,
              errors: [],
            },
          })
        } finally {
          finish()
        }
      },
    )
  },
)

test({ name: 'weekly summary failure stays visible and retries from the page', timeout: 45000 }, async (t) => {
  let calls = 0
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: '# Example\n',
      tempPrefix: 'week-summary-retry-',
      day: true,
      now: FOLLOWUP_NOW,
      files: Object.fromEntries(WEEK.days.map((day) => [path.join('time', dayDir(day), 'summary.md'), DAILY])),
      week: (base) => ({
        startDay: async () => {},
        summarizeWeek: async () => {
          if (++calls === 1) throw new Error('The summary provider is unavailable. Try again.')
          await writeFile(path.join(base, summaryPath), SUMMARY)
        },
      }),
    },
    async ({ page, origin, errors }) => {
      await page.goto(`${origin}/week/${WEEK}`)
      const block = page.getByRole('region', { name: 'Weekly summary', exact: true })
      await block.getByRole('button', { name: 'Generate weekly summary', exact: true }).click()
      await block.getByRole('alert').waitFor()
      const message = await block.getByRole('alert').textContent()
      await page.reload()
      await block.getByRole('button', { name: 'Retry weekly summary', exact: true }).click()
      await block.getByRole('link', { name: 'Read full summary', exact: true }).waitFor()
      assert({
        given: 'a transient model failure and a reload before retrying',
        should: 'identify the affected week and keep a working retry action',
        actual: [message, calls, errors],
        expected: ['Could not summarize week 2031-W11: The summary provider is unavailable. Try again.', 2, []],
      })
    },
  )
})
