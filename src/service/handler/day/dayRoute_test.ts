import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { copyFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import { setUserSpeakerLabel } from '#shared/models/Chat/document/mod.ts'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { buildDayView, createDayRoutes, type DayView } from './mod.ts'

setUserSpeakerLabel('Jane')

const TODAY = new PlainDate('2026-01-27')
const FIXTURE_CHAT = path.join(
  import.meta.dirname!,
  '..',
  '..',
  '..',
  '_shared-ts',
  'models',
  'Chat',
  'ChatStore',
  'fixtures',
  'ai-chats',
  '09-30_Atlas-Launch-Planning.md',
)

/** A notebook root holding one chat filed under the fixed today. */
async function notebookWithOneChat(): Promise<string> {
  const base = await makeTempDir({ prefix: 'sky-day-route-' })
  const chatsDir = path.join(base, 'time', dayDir(TODAY), 'actions', 'ai-chats')
  await mkdir(chatsDir, { recursive: true })
  await copyFile(FIXTURE_CHAT, path.join(chatsDir, '09-30_Atlas-Launch-Planning.md'))
  return base
}

test({ name: 'day view - the week walks back from today, labelled the way people say it' }, async () => {
  const base = await notebookWithOneChat()
  const view: DayView = await buildDayView({
    markdownBaseDir: base,
    timeDir: path.join(base, 'time'),
    today: () => TODAY,
  })

  assert({
    given: 'a fixed Tuesday as today',
    should: 'list today and the six days before it, newest first, with weekday stamps',
    actual: view.days.map((d) => `${d.label} · ${d.meta}`),
    expected: [
      'Today · Tue 01-27',
      'Yesterday · Mon 01-26',
      'Sunday · Sun 01-25',
      'Saturday · Sat 01-24',
      'Friday · Fri 01-23',
      'Thursday · Thu 01-22',
      'Wednesday · Wed 01-21',
    ],
  })
})

test({ name: "day view - today's saved chats come along, relative to the notebook" }, async () => {
  const base = await notebookWithOneChat()
  const view = await buildDayView({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })

  assert({
    given: "one transcript filed under today's ai-chats",
    should: 'list it with its time, title, and exchange count, path relative to the root',
    actual: view.chats,
    expected: [
      {
        path: path.join('time', dayDir(TODAY), 'actions', 'ai-chats', '09-30_Atlas-Launch-Planning.md'),
        time: '09:30',
        summary: 'Atlas Launch Planning',
        exchanges: 2,
        parent: null,
      },
    ],
  })
})

test({ name: 'day view - a past day is a page of its own, without the Today section' }, async () => {
  const base = await notebookWithOneChat()
  const view = await buildDayView(
    { markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY },
    '2026-01-26',
  )

  assert({
    given: 'yesterday asked for by date',
    should: "carry yesterday's label and long date, no Today section, and still list the week from today",
    actual: {
      label: view.day.label,
      dateLabel: view.day.dateLabel,
      section: view.section,
      chats: view.chats,
      first: view.days[0].label,
    },
    expected: { label: 'Yesterday', dateLabel: 'Monday, January 26, 2026', section: null, chats: [], first: 'Today' },
  })
})

const TOGGLE_DAY_MD = `---
date: 2026-01-27
---

# **2026-01-27 - Tue**

## Professional Commitments

- 09:30 > Send the deck to Jane

## Professional Todos

- Reply to the vendor shortlist
- File the expense report

## Reminders

- Water the plants
`

test('legacy end markers never lock a day without a summary', async () => {
  const base = await notebookWithOneChat()
  const timeDir = path.join(base, 'time')
  const file = path.join(timeDir, dayFile(TODAY))
  const app = createDayRoutes({ markdownBaseDir: base, timeDir, today: () => TODAY.addDays(1) })
  for (const marker of [
    '',
    'ended:\n',
    'ended: 0h\n',
    'ended: 13.5h\n',
    'ended: 17h\n',
    'ended: unreadable\n',
  ] as const) {
    await writeFile(file, TOGGLE_DAY_MD.replace('date: 2026-01-27\n', `started: 08:00\ntz: America/Chicago\n${marker}`))
    const response = await app.request(`/${TODAY.ymd}`)
    const view = (await response.json()) as DayView
    assert({
      given: `a past day with ${marker.trim() || 'no end marker'}`,
      should: 'keep every task editable regardless of the legacy marker',
      actual: { summarized: view.record.summarized, todos: view.record.todos.length },
      expected: { summarized: false, todos: 2 },
    })
  }
})

test('summarized day routes reject completion, reopening, deletion and restoration from stale views', async () => {
  const base = await notebookWithOneChat()
  const timeDir = path.join(base, 'time')
  const file = path.join(timeDir, dayFile(TODAY))
  await writeFile(file, TOGGLE_DAY_MD)
  const app = createDayRoutes({ markdownBaseDir: base, timeDir, today: () => TODAY })
  const open = (await (await app.request(`/${TODAY.ymd}`)).json()) as DayView
  const closed = TOGGLE_DAY_MD.replace('date: 2026-01-27', 'started: 08:00\nended: 13.5h\ntz: America/Chicago').replace(
    '- File the expense report',
    '- ~~File the expense report~~',
  )
  await writeFile(file, closed)
  await writeFile(daySummaryPath(file), '')
  for (const [route, body] of [
    ['', { list: 'Professional Todos', raw: 'Reply to the vendor shortlist', done: true }],
    ['', { list: 'Professional Todos', raw: '~~File the expense report~~', done: false }],
    ['/delete', { list: 'Reminders', raw: 'Water the plants' }],
    ['/restore', { list: 'Reminders', raw: 'A previously deleted reminder', at: 0 }],
  ] as const) {
    const response = await app.request(`/${TODAY.ymd}/item${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const result = (await response.json()) as { error: string; view: DayView }
    assert({
      given: `a stale open view posting ${route || 'a checkbox change'} after a summary is saved`,
      should: 'refuse the write, preserve the complete file, and return the summarized view',
      actual: {
        wasOpen: !open.record.summarized,
        status: response.status,
        error: result.error,
        summarized: result.view.record.summarized,
        unchanged: (await readFile(file, 'utf8')) === closed,
      },
      expected: {
        wasOpen: true,
        status: 409,
        error: 'This day has a saved summary. Remove its summary to edit tasks again.',
        summarized: true,
        unchanged: true,
      },
    })
  }
  await rm(daySummaryPath(file))
  const reopened = await toggleRequest(app, {
    list: 'Professional Todos',
    raw: 'Reply to the vendor shortlist',
    done: true,
  })
  assert({
    given: 'the summary is removed while a legacy ended marker remains',
    should: 'reopen the task list without changing notebook time',
    actual: [reopened.status, reopened.view?.record.summarized, reopened.view?.record.started],
    expected: [200, false, '08:00'],
  })
})

test('summarized days refuse row-addressed completions, deletions, and active row Undo with the summarized view', async () => {
  const base = await notebookWithOneChat()
  const timeDir = path.join(base, 'time')
  const file = path.join(timeDir, dayFile(TODAY))
  await writeFile(file, TOGGLE_DAY_MD)
  const app = createDayRoutes({ markdownBaseDir: base, timeDir, today: () => TODAY })
  const open = (await (await app.request(`/${TODAY.ymd}`)).json()) as DayView
  const todo = open.record.todos[0]!
  const reminder = open.record.reminders[0]!
  const completedRes = await app.request(`/${TODAY.ymd}/item`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      list: todo.list,
      raw: todo.raw,
      occurrence: todo.occurrence,
      revision: todo.revision,
      done: true,
    }),
  })
  const completed = (await completedRes.json()) as DayView & { itemUndo: string }
  const afterCompletion = await readFile(file, 'utf8')
  await writeFile(daySummaryPath(file), '# Summary\n')

  const undoRes = await app.request(`/${TODAY.ymd}/item/row/undo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: completed.itemUndo }),
  })
  const undoBody = (await undoRes.json()) as { error: string; view: DayView }

  const nextTodo = completed.record.todos.find((item) => !item.done)!
  const rowToggleRes = await app.request(`/${TODAY.ymd}/item`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      list: nextTodo.list,
      raw: nextTodo.raw,
      occurrence: nextTodo.occurrence,
      revision: nextTodo.revision,
      done: true,
    }),
  })
  const rowToggleBody = (await rowToggleRes.json()) as { error: string; view: DayView }

  const rowDeleteRes = await app.request(`/${TODAY.ymd}/item/delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      list: reminder.list,
      raw: reminder.raw,
      occurrence: reminder.occurrence,
      revision: reminder.revision,
    }),
  })
  const rowDeleteBody = (await rowDeleteRes.json()) as { error: string; view: DayView }

  assert({
    given: 'a day summarized while a stale tab holds an active row Undo and open row addresses',
    should:
      'refuse row Undo, row toggle, and row delete with 409, return the summarized view, and leave the file intact',
    actual: {
      statuses: [undoRes.status, rowToggleRes.status, rowDeleteRes.status],
      summarized: [
        undoBody.view.record.summarized,
        rowToggleBody.view.record.summarized,
        rowDeleteBody.view.record.summarized,
      ],
      unchanged: (await readFile(file, 'utf8')) === afterCompletion,
    },
    expected: {
      statuses: [409, 409, 409],
      summarized: [true, true, true],
      unchanged: true,
    },
  })
})

/** POST a checkbox toggle and hand back status plus the served view. */
async function toggleRequest(
  app: ReturnType<typeof createDayRoutes>,
  body: unknown,
): Promise<{ status: number; view: DayView | null }> {
  const response = await app.request('/2026-01-27/item', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, view: response.status === 200 ? ((await response.json()) as DayView) : null }
}

test(
  { name: 'day route - checking groups completed tasks first, and unchecking returns a task to the open group' },
  async () => {
    const base = await notebookWithOneChat()
    const file = path.join(base, 'time', dayFile(TODAY))
    await writeFile(file, TOGGLE_DAY_MD)
    const app = createDayRoutes({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })

    const struck = await toggleRequest(app, { list: 'Professional Todos', raw: 'File the expense report', done: true })
    const afterStrike = await readFile(file, 'utf8')
    const undone = await toggleRequest(app, {
      list: 'Professional Todos',
      raw: '~~File the expense report~~',
      done: false,
    })

    assert({
      given: 'a todo checked and then unchecked by its exact list and text',
      should: 'save the checked group first and preserve the open group order when reopened',
      actual: {
        struckStatus: struck.status,
        struckLine: afterStrike.includes('- ~~File the expense report~~'),
        recordSaysDone: struck.view?.record.todos.find((t) => t.text === 'File the expense report')?.done,
        undoneStatus: undone.status,
        checkedOrder: struck.view?.record.todos.map((item) => item.text),
        restored:
          (await readFile(file, 'utf8')) ===
          TOGGLE_DAY_MD.replace(
            '- Reply to the vendor shortlist\n- File the expense report',
            '- File the expense report\n- Reply to the vendor shortlist',
          ),
      },
      expected: {
        struckStatus: 200,
        struckLine: true,
        recordSaysDone: true,
        undoneStatus: 200,
        checkedOrder: ['File the expense report', 'Reply to the vendor shortlist'],
        restored: true,
      },
    })
  },
)

test(
  {
    name: 'day route - checking off a decision’s first step marks the decision actioned, and unchecking takes it back',
  },
  async () => {
    const base = await notebookWithOneChat()
    const file = path.join(base, 'time', dayFile(TODAY))
    const step = '[Tell the team](/future/decisions/Ship-Widget)'
    await writeFile(file, TOGGLE_DAY_MD.replace('- File the expense report', `- ${step}`))
    const decision = path.join(base, 'decisions', '2026', 'decided', '01', 'Ship-Widget.md')
    await mkdir(path.dirname(decision), { recursive: true })
    await writeFile(
      decision,
      '---\nname: Ship-Widget\nsummary: Ship the widget\nidentified: 2026-01-20 09:00-06:00[America/Chicago]\n' +
        'decided: 2026-01-26 09:00-06:00[America/Chicago]\nfirstStep: Tell the team\ncreated: 2026-01-20\n' +
        'updated: 2026-01-26\n---\n\n# Ship the widget\n',
    )
    const app = createDayRoutes({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })

    const done = await toggleRequest(app, { list: 'Professional Todos', raw: step, done: true })
    const actioned = await readFile(decision, 'utf8')
    const dayAfter = await readFile(file, 'utf8')
    const undone = await toggleRequest(app, { list: 'Professional Todos', raw: `~~${step}~~`, done: false })

    assert({
      given: 'a to-do that is a decision’s first step, checked off and then unchecked',
      should: 'mark the decision actioned on that day with a line in the day file, and take both back when unchecked',
      actual: {
        statuses: [done.status, undone.status],
        actioned: /\nfirstStep: Tell the team\nactioned: 2026-01-27 /.test(actioned),
        logged: /- \d{1,2}:\d{2} > decisions\/Ship-Widget -> Actioned \| Ship the widget/.test(dayAfter),
        reopened: (await readFile(decision, 'utf8')).includes('actioned:'),
        unlogged: (await readFile(file, 'utf8')).includes('-> Actioned'),
      },
      expected: { statuses: [200, 200], actioned: true, logged: true, reopened: false, unlogged: false },
    })
    const item = undone.view!.record.todos.find((row) => row.raw === step)!
    const checked = await toggleRequest(app, {
      list: 'Professional Todos',
      raw: step,
      done: true,
      occurrence: item.occurrence,
      revision: item.revision,
    })
    const afterToggle = await readFile(decision, 'utf8')
    const undo = await app.request('/2026-01-27/item/row/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: (checked.view as DayView & { itemUndo: string }).itemUndo }),
    })
    assert({
      given: 'the web checkbox addresses a specific row and the user clicks Undo',
      should: 'mark the decision actioned and then restore its status and remove the day line',
      actual: [
        checked.status,
        afterToggle.includes('actioned:'),
        undo.status,
        (await readFile(decision, 'utf8')).includes('actioned:'),
        (await readFile(file, 'utf8')).includes('-> Actioned'),
      ],
      expected: [200, true, 200, false, false],
    })
  },
)

test({ name: 'day route - a timed commitment strikes with its time outside the marks' }, async () => {
  const base = await notebookWithOneChat()
  const file = path.join(base, 'time', dayFile(TODAY))
  await writeFile(file, TOGGLE_DAY_MD)
  const app = createDayRoutes({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })

  const struck = await toggleRequest(app, {
    list: 'Professional Commitments',
    raw: '09:30 > Send the deck to Jane',
    done: true,
  })
  const afterStrike = await readFile(file, 'utf8')
  // Undo addresses the line by its text alone — the client never reconstructs the struck form.
  const undone = await toggleRequest(app, {
    list: 'Professional Commitments',
    raw: '09:30 > Send the deck to Jane',
    done: false,
  })

  assert({
    given: 'a timed commitment checked and then unchecked by its original text',
    should: "strike it in Day.isItemDone's timed form — the time stays readable — and restore the line on undo",
    actual: {
      struckStatus: struck.status,
      struckLine: afterStrike.includes('- 09:30 > ~~Send the deck to Jane~~'),
      wholeWrapAbsent: !afterStrike.includes('- ~~09:30'),
      recordSaysDone: struck.view?.record.commitments.find((c) => c.text === 'Send the deck to Jane')?.done,
      timeSurvives: struck.view?.record.commitments.find((c) => c.text === 'Send the deck to Jane')?.time,
      undoneStatus: undone.status,
      restored: (await readFile(file, 'utf8')) === TOGGLE_DAY_MD,
    },
    expected: {
      struckStatus: 200,
      struckLine: true,
      wholeWrapAbsent: true,
      recordSaysDone: true,
      timeSurvives: '09:30',
      undoneStatus: 200,
      restored: true,
    },
  })
})

test({ name: 'day route - a checkbox miss is a 404, and a malformed body a 400' }, async () => {
  const base = await notebookWithOneChat()
  await writeFile(path.join(base, 'time', dayFile(TODAY)), TOGGLE_DAY_MD)
  const app = createDayRoutes({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })

  const staleText = await toggleRequest(app, {
    list: 'Professional Todos',
    raw: 'A line that is not there',
    done: true,
  })
  const wrongList = await toggleRequest(app, { list: 'Personal Todos', raw: 'Water the plants', done: true })
  const badBody = await toggleRequest(app, { list: 'Professional Todos' })
  const noFile = await app.request('/2026-01-20/item', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ list: 'Reminders', raw: 'Water the plants', done: true }),
  })

  assert({
    given: 'a stale item text, a wrong list, a body without done, and a day with no file',
    should: 'refuse each without writing — 404 for misses, 400 for the malformed body',
    actual: [staleText.status, wrongList.status, badBody.status, noFile.status],
    expected: [404, 404, 400, 404],
  })
})

/** POST to one of the item routes and hand back status plus the parsed body. */
async function itemRequest(
  app: ReturnType<typeof createDayRoutes>,
  route: '/delete' | '/restore',
  body: unknown,
  ymd = '2026-01-27',
): Promise<{ status: number; body: unknown }> {
  const response = await app.request(`/${ymd}/item${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

test({ name: 'day route - the × takes an item out of the file, and Undo puts it back byte for byte' }, async () => {
  const base = await notebookWithOneChat()
  const file = path.join(base, 'time', dayFile(TODAY))
  await writeFile(file, TOGGLE_DAY_MD)
  const app = createDayRoutes({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })

  const deleted = await itemRequest(app, '/delete', {
    list: 'Professional Todos',
    raw: 'Reply to the vendor shortlist',
  })
  const afterDelete = await readFile(file, 'utf8')
  const answer = deleted.body as { at: number; view: DayView }
  const restored = await itemRequest(app, '/restore', {
    list: 'Professional Todos',
    raw: 'Reply to the vendor shortlist',
    at: answer.at,
  })

  assert({
    given: 'the first todo deleted by its list and text, then restored at the place the delete reported',
    should: 'drop the line, say it was first, serve a record without it, and give the original file back on restore',
    actual: {
      deletedStatus: deleted.status,
      at: answer.at,
      lineGone: !afterDelete.includes('Reply to the vendor shortlist'),
      restOfFile: afterDelete === TOGGLE_DAY_MD.replace('- Reply to the vendor shortlist\n', ''),
      recordTodos: answer.view.record.todos.map((t) => t.text),
      restoredStatus: restored.status,
      restoredFile: (await readFile(file, 'utf8')) === TOGGLE_DAY_MD,
      restoredRecord: (restored.body as DayView).record.todos.map((t) => t.text),
    },
    expected: {
      deletedStatus: 200,
      at: 0,
      lineGone: true,
      restOfFile: true,
      recordTodos: ['File the expense report'],
      restoredStatus: 200,
      restoredFile: true,
      restoredRecord: ['Reply to the vendor shortlist', 'File the expense report'],
    },
  })
})

test(
  { name: "day route - deleting a list's only item leaves the list, empty, and the view shows no reminder" },
  async () => {
    const base = await notebookWithOneChat()
    const file = path.join(base, 'time', dayFile(TODAY))
    await writeFile(file, TOGGLE_DAY_MD)
    const app = createDayRoutes({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })

    const deleted = await itemRequest(app, '/delete', { list: 'Reminders', raw: 'Water the plants' })
    const afterDelete = await readFile(file, 'utf8')
    const restored = await itemRequest(app, '/restore', { list: 'Reminders', raw: 'Water the plants', at: 0 })

    assert({
      given: 'the only reminder deleted, then restored',
      should: 'keep the Reminders heading over a bare slot, serve no reminders, and restore the original file',
      actual: {
        slot: afterDelete.includes('## Reminders\n\n-\n'),
        reminders: (deleted.body as { view: DayView }).view.record.reminders,
        restoredFile: (await readFile(file, 'utf8')) === TOGGLE_DAY_MD,
        restoredStatus: restored.status,
      },
      expected: { slot: true, reminders: [], restoredFile: true, restoredStatus: 200 },
    })
  },
)

test(
  { name: 'day route - a delete miss is a 404, a malformed body a 400, and a stale restore is unchanged' },
  async () => {
    const base = await notebookWithOneChat()
    const file = path.join(base, 'time', dayFile(TODAY))
    await writeFile(file, TOGGLE_DAY_MD)
    const app = createDayRoutes({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })

    const stale = await itemRequest(app, '/delete', { list: 'Professional Todos', raw: 'A line that is not there' })
    const wrongList = await itemRequest(app, '/delete', { list: 'Personal Todos', raw: 'Water the plants' })
    const badDelete = await itemRequest(app, '/delete', { list: 'Professional Todos' })
    const badRestore = await itemRequest(app, '/restore', { list: 'Professional Todos', raw: 'x', at: -1 })
    const noFile = await itemRequest(app, '/delete', { list: 'Reminders', raw: 'Water the plants' }, '2026-01-20')
    const noList = await itemRequest(app, '/restore', { list: 'Personal Todos', raw: 'Water the plants', at: 0 })
    // Undo pressed twice: the item is already back — nothing written, the view served.
    const twice = await itemRequest(app, '/restore', { list: 'Reminders', raw: 'Water the plants', at: 0 })

    assert({
      given:
        'a stale text, a wrong list, two malformed bodies, a day with no file, a restore into no list, and a restore of an item still there',
      should:
        'refuse the misses with 404 and the malformed bodies with 400, serve the double restore, and leave the file as it was',
      actual: {
        statuses: [
          stale.status,
          wrongList.status,
          badDelete.status,
          badRestore.status,
          noFile.status,
          noList.status,
          twice.status,
        ],
        untouched: (await readFile(file, 'utf8')) === TOGGLE_DAY_MD,
      },
      expected: { statuses: [404, 404, 400, 400, 404, 404, 200], untouched: true },
    })
  },
)

test({ name: 'day route - a date that is not a day is not found' }, async () => {
  const base = await notebookWithOneChat()
  const app = createDayRoutes({ markdownBaseDir: base, timeDir: path.join(base, 'time'), today: () => TODAY })
  const statuses = await Promise.all(
    ['/2026-13-45', '/yesterday', '/2026-01-26'].map(async (p) => (await Promise.resolve(app.request(p))).status),
  )

  assert({
    given: 'a month that does not exist, a word, and a real day',
    should: 'refuse the first two and serve the third',
    actual: statuses,
    expected: [404, 404, 200],
  })
})

test('the view names yesterday for review and whether its summary closed it', async () => {
  const base = await notebookWithOneChat()
  const timeDir = path.join(base, 'time')
  const options = { markdownBaseDir: base, timeDir, today: () => TODAY }
  const without = await buildDayView(options)
  const yesterday = path.join(timeDir, dayFile(TODAY.addDays(-1)))
  await mkdir(path.dirname(yesterday), { recursive: true })
  await writeFile(yesterday, TOGGLE_DAY_MD.replaceAll('2026-01-27', '2026-01-26'))
  const open = await buildDayView(options)
  await writeFile(daySummaryPath(yesterday), '---\nday: 2026-01-26\n---\n\n## Day at a Glance\n\nA quiet day.\n')
  const closed = await buildDayView(options)
  assert({
    given: 'yesterday missing, then written, then summarized',
    should: 'offer nothing, then an open review, then a closed one',
    actual: [without.yesterday, open.yesterday, closed.yesterday],
    expected: [null, { ymd: '2026-01-26', reviewed: false }, { ymd: '2026-01-26', reviewed: true }],
  })
})
