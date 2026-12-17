import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { planSection } from '#lib/nbfs/listBlocks.ts'
import { dayFile } from '#lib/nbfs/mod.ts'
import { dayStateDir, expandTaskNotes } from '#lib/nbfs/taskNotes.ts'
import { withLock } from '#lib/outbox/files.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { outputFile, readTextFile } from '#shared/fs/mod.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import DayScheduleUpdateTask from '../schedule/update.ts'
import DayTodoAddTask from '../todo/add.ts'
import DayItemsAddTask from './add.ts'
import DayItemsDoneTask from './done.ts'
import DayItemsTask from './mod.ts'

const DAY = new PlainDate('2031-03-16')
// The first date past the rolling seven days filed straight to day files.
const LATER = DAY.addDays(8)
const TASKS = ['Draft the Q2 roadmap', 'Review the Atlas deck', 'Book the offsite room', 'Send Jane the agenda']

/** A temp notebook whose locks and schedule files stay inside it. */
async function notebook(run: (n: { context: CommandContext; file: string; schedule: string }) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-day-items-test-'))
  const timeDir = path.join(root, 'time')
  const schedule = path.join(timeDir, 'schedule-professional.md')
  const context = CommandContext.test(
    {
      ...config,
      DIR_BASE: root,
      DIR_STATE: path.join(root, 'state'),
      DIR_TIME: timeDir,
      FILE_SCHEDULE_PROFESSIONAL: schedule,
      FILE_SCHEDULE_PERSONAL: path.join(timeDir, 'schedule-personal.md'),
    },
    { notebookNow: new ZonedDateTime('2031-03-13T08:00:00', 'UTC') },
  )
  try {
    await run({ context, file: path.join(timeDir, dayFile(DAY)), schedule })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const call = (context: CommandContext) => ({ context, tasks: new CommandService(context), rawArgs: { _: [] } })

test('day:items:add - context stays with its task on days and schedules', async () => {
  await notebook(async ({ context, file, schedule }) => {
    const task = 'Confirm the Atlas launch owner with Jane'
    const notes =
      'The launch checklist has no owner. Agree who will sign off before the demo.\n\n' +
      '- Keep the existing launch window.\n  - Confirm the date.'
    const sourceChat = '/chat/source/atlas-planning'
    for (const when of [DAY, LATER]) {
      const result = await new DayItemsAddTask().run({
        args: { task, notes, sourceChat, list: 'todos', category: 'Professional', time: undefined, when },
        ...call(context),
      })
      assert({
        given: 'an add with private context',
        should: 'return the title alone',
        actual: result.data?.item,
        expected: task,
      })
    }
    const refs: string[] = []
    for (const [destination, heading] of [
      [file, 'Professional Todos'],
      [schedule, LATER.ymd],
    ]) {
      const content = await readTextFile(destination)
      const rows = planSection(content, heading)?.rows ?? []
      const ref = /<!-- sky-item: ([\w-]+) -->/.exec(rows[0].block)?.[1] ?? ''
      refs.push(ref)
      const dir = path.join(dayStateDir(context.config), 'items', ref)
      const record = JSON.parse(await readTextFile(path.join(dir, 'item.json')))
      assert({
        given: `a task with paragraphs, a nested list and a source link in ${heading}`,
        should: 'keep a reference in the list and separate the note body and sources in day state',
        actual: {
          count: rows.length,
          block: rows[0]?.block,
          body: await readTextFile(path.join(dir, 'notes.md')),
          sources: record.sources,
        },
        expected: {
          count: 1,
          block: `- ${task}\n  <!-- sky-item: ${ref} -->`,
          body: notes,
          sources: [{ kind: 'chat', href: sourceChat }],
        },
      })
    }
    await new DayItemsDoneTask().run({
      args: { item: 'Confirm the Atlas launch owner', list: 'todos', when: DAY },
      ...call(context),
    })
    const read = await new DayItemsTask().run({ ...call(context), args: { when: DAY } })
    const item = read.data?.lists.find((list) => list.title === 'Professional Todos')?.items[0]
    assert({
      given: 'the contextual task is completed',
      should: 'keep the same reference and read context back through day:items',
      actual: [
        planSection(await readTextFile(file), 'Professional Todos')?.rows[0]?.block,
        item?.done,
        item?.text.includes('Confirm the date.'),
        item?.text.includes('sky-item:'),
      ],
      expected: [`- ~~${task}~~\n  <!-- sky-item: ${refs[0]} -->`, true, true, false],
    })
    await new DayScheduleUpdateTask().run({ ...call(context), args: { day: LATER } })
    const laterFile = path.join(context.config.DIR_TIME, dayFile(LATER))
    const later = await readTextFile(laterFile)
    assert({
      given: 'the schedule imports another task with the same title',
      should: 'preserve its own reference and resolve the source on the new day',
      actual: [
        refs[0] !== refs[1],
        later.includes(refs[1]),
        later.includes(sourceChat),
        (await expandTaskNotes(context.config, laterFile, later)).includes(sourceChat),
      ],
      expected: [true, true, false, true],
    })
  })
})

test('day:items:add - adds sent at once all land', async () => {
  await notebook(async ({ context, file }) => {
    await outputFile(file, DayDocument.createFutureDay(DAY).toMarkdown())

    // A chat model asked for four todos sends four tool calls in one step.
    const results = await Promise.all(
      TASKS.map((task) =>
        new DayItemsAddTask().run({
          args: { task, notes: undefined, list: 'todos', category: 'Professional', time: undefined, when: DAY },
          ...call(context),
        }),
      ),
    )
    const todos = DayDocument.fromMarkdown(await readTextFile(file)).lists.find(
      (list) => list.title === 'Professional Todos',
    )

    assert({
      given: 'four adds to the same day, started together',
      should: 'report four successes and keep all four items',
      actual: { statuses: results.map((r) => r.status), items: [...(todos?.items ?? [])].sort() },
      expected: { statuses: ['success', 'success', 'success', 'success'], items: [...TASKS].sort() },
    })
  })
})

test('day:items:add - waits while the day page writes the same day', async () => {
  await notebook(async ({ context, file }) => {
    await outputFile(file, DayDocument.createFutureDay(DAY).toMarkdown())
    // The lock as service/handler/day/item.ts spells it. A rename on either side fails here.
    const pageLock = path.join(workstreamStoragePaths(context.config).stateDir, `day-${DAY.ymd}.lock`)

    let landedWhileHeld = true
    let adding: Promise<unknown> = Promise.resolve()
    await withLock(pageLock, async () => {
      adding = new DayItemsAddTask().run({
        args: { task: TASKS[0], notes: undefined, list: 'todos', category: 'Professional', time: undefined, when: DAY },
        ...call(context),
      })
      await delay(40)
      landedWhileHeld = (await readTextFile(file)).includes(TASKS[0])
    })
    await adding

    assert({
      given: 'an add started while the day page holds the lock for that day',
      should: 'write only after the page lets go',
      actual: { landedWhileHeld, landedAfter: (await readTextFile(file)).includes(TASKS[0]) },
      expected: { landedWhileHeld: false, landedAfter: true },
    })
  })
})

test('day:items:done - strikes sent at once all stay struck', async () => {
  await notebook(async ({ context, file }) => {
    let day = DayDocument.createFutureDay(DAY)
    for (const task of TASKS) day = day.addTodoItem(task, { category: 'Professional' })
    await outputFile(file, day.toMarkdown())

    await Promise.all(
      ['roadmap', 'offsite'].map((item) =>
        new DayItemsDoneTask().run({ args: { item, list: undefined, when: DAY }, ...call(context) }),
      ),
    )
    const after = await readTextFile(file)

    assert({
      given: 'two strikes on the same day, started together',
      should: 'keep both strikes',
      actual: [after.includes('~~Draft the Q2 roadmap~~'), after.includes('~~Book the offsite room~~')],
      expected: [true, true],
    })
  })
})

test('day:todo:add - adds sent at once for a later date all reach the schedule', async () => {
  await notebook(async ({ context, schedule }) => {
    await outputFile(schedule, '# Schedule\n')

    await Promise.all(
      TASKS.map((task) =>
        new DayTodoAddTask().run({
          args: { task, category: 'Professional', link: undefined, when: LATER },
          ...call(context),
        }),
      ),
    )
    const after = await readTextFile(schedule)

    assert({
      given: 'four todos for one future date, started together',
      should: 'file all four under that date',
      actual: TASKS.filter((task) => after.includes(`- ${task}`)).length,
      expected: 4,
    })
  })
})
