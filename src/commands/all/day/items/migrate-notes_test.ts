import { randomUUID } from 'node:crypto'
import { readdir, rename, symlink } from 'node:fs/promises'
import * as path from 'node:path'
import gatherDayDocs from '#commands/all/summary/lib/gatherDayDocs.ts'
import { planSection } from '#lib/nbfs/listBlocks.ts'
import { dayStateDir, expandTaskNotes } from '#lib/nbfs/taskNotes.ts'
import { hash } from '#lib/outbox/files.ts'
import { createDayRoutes, type DayView } from '#service/handler/day/mod.ts'
import { exists, outputFile, readTextFile } from '#shared/fs/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { withDayNotebook } from '../_testNotebook.ts'
import MigrateTaskNotes from './migrate-notes.ts'

const day = new PlainDate('2031-03-16')
const list = 'Professional Todos'
const original = `## Professional Todos

- Review Atlas

  Read the [brief][atlas].

  - Ask Jane Doe
    - Confirm the plan

  [Source chat](/chat/source/atlas)
- Review Atlas

  [Source chat](/chat/source/another)
- Book the room

## Professional Complete

- Logged event
  Leave these details alone.

## Journal

\`\`\`
## Reminders
- Example
  Unrelated
\`\`\`

[atlas]: brief.md#owner
`.replaceAll('\n', '\r\n')

test('task migration previews and backs up actual day and schedule blocks, retaining nested lists and source-only links', async () => {
  await withDayNotebook(async (notebook) => {
    const config = notebook.context.config
    const root = dayStateDir(config)
    const file = path.join(config.DIR_TIME, dayFile(day))
    const schedule = config.FILE_SCHEDULE_PERSONAL
    const planned = '## 2031-04-01\n* Send the plan <!-- sky-list: Reminders -->\n  Read [this](plan.md).\n'
    await outputFile(file, original)
    await outputFile(schedule, planned)
    const run = (execute: boolean) => new MigrateTaskNotes().run({ ...notebook, args: { execute } })
    const preview = await run(false)
    assert({
      given: 'two matching titles, a schedule entry, an event and a fenced example',
      should: 'count only three tasks without writing any file',
      actual: [preview.data, await exists(config.DIR_STATE), await readTextFile(file), await readTextFile(schedule)],
      expected: [{ files: 2, items: 3, sources: 2, skipped: 0, executed: false }, false, original, planned],
    })
    const result = await run(true)
    const saved = await readTextFile(file)
    const scheduleAfter = await readTextFile(schedule)
    const rows = planSection(saved, list)!.rows
    const backup = path.join(root, 'backups', hash(original), path.relative(config.DIR_BASE, file))
    const second = await run(true)
    assert({
      given: 'execution followed by a retry',
      should: 'make a byte-exact backup and preserve every other section and the original line endings',
      actual: [
        result.data?.items,
        second.data?.items,
        await readTextFile(backup),
        (await readTextFile(file)) === saved,
        rows[0].block !== rows[1].block,
        rows[2].block,
        saved.includes('Source chat'),
        saved.includes('Ask Jane'),
        saved.includes('\r\n  <!-- sky-item:'),
        saved.slice(saved.indexOf('## Professional Complete')),
        scheduleAfter.includes('<!-- sky-list: Reminders -->\n  <!-- sky-item:'),
        scheduleAfter.includes('plan.md'),
        (await readdir(path.join(root, 'items'))).length,
      ],
      expected: [
        3,
        0,
        original,
        true,
        true,
        '- Book the room',
        false,
        false,
        true,
        original.slice(original.indexOf('## Professional Complete')),
        true,
        false,
        3,
      ],
    })
    const summary = (await gatherDayDocs(path.dirname(file), config)).docs
      .find((entry) => entry.kind === 'day')!
      .doc.toMarkdown()
    assert({
      given: 'the daily summary gathers a migrated day',
      should: 'recover the note and source before removing comments',
      actual: [
        summary.includes('Ask Jane Doe'),
        summary.includes('/chat/source/another'),
        summary.includes('sky-item:'),
      ],
      expected: [true, true, false],
    })
  })
})

test('day page reads, edits, moves and undoes one migrated duplicate without copying the notes back into a file', async () => {
  await withDayNotebook(async (notebook) => {
    const config = notebook.context.config
    const file = path.join(config.DIR_TIME, dayFile(day))
    const target = day.addDays(1)
    const targetFile = path.join(config.DIR_TIME, dayFile(target))
    await outputFile(file, original)
    await new MigrateTaskNotes().run({ ...notebook, args: { execute: true } })
    const app = createDayRoutes({
      markdownBaseDir: config.DIR_BASE,
      timeDir: config.DIR_TIME,
      today: () => day,
      ownerNames: [],
      files: { userDataDir: path.dirname(config.DIR_STATE) },
    })
    const view = async (date = day) => (await (await app.request('/' + date.ymd)).json()) as DayView
    const post = async (route: string, body: object) => {
      const response = await app.request(`/${day.ymd}/item/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) throw new Error(await response.text())
      return (await response.json()) as { view: DayView; undo: string }
    }
    const [one, two] = (await view()).record.todos
    assert({
      given: 'matching titles with different context',
      should: 'render the right notes and sources for each occurrence',
      actual: [
        one.occurrence,
        one.raw.includes('- Ask Jane Doe\n  - Confirm the plan'),
        one.raw.includes('[brief](brief.md#owner)'),
        two.occurrence,
        two.raw,
      ],
      expected: [0, true, true, 1, 'Review Atlas\n\n[Source chat](/chat/source/another)'],
    })
    const edited = await post('edit', {
      ...one,
      text: 'Review the plan',
      kind: 'todos',
      category: 'Professional',
      time: '',
      requestId: randomUUID(),
    })
    const item = edited.view.record.todos.find((candidate) => candidate.text === 'Review the plan')!
    const moved = await post('organize/move', { items: [item], date: target.ymd, requestId: randomUUID() })
    const onTarget = (await view(target)).record.todos[0]
    const targetText = await readTextFile(targetFile)
    await post('organize/undo', { id: moved.undo })
    const restored = (await view()).record.todos.find((candidate) => candidate.text === item.text)
    assert({
      given: 'a rename, a move to tomorrow and Undo',
      should: 'follow the reference, rebase the linked brief on read and write only the reference',
      actual: [
        onTarget.raw.includes(
          path.relative(path.dirname(targetFile), path.join(path.dirname(file), 'brief.md')) + '#owner',
        ),
        onTarget.raw.includes('/chat/source/atlas'),
        targetText.includes('sky-item:'),
        targetText.includes('Ask Jane'),
        restored?.raw === item.raw,
        (await readTextFile(file)).includes('Ask Jane'),
      ],
      expected: [true, true, true, false, true, false],
    })
  })
})

test('ambiguous continuations and unavailable state never erase task content', async () => {
  await withDayNotebook(async (notebook) => {
    const config = notebook.context.config
    const file = path.join(config.DIR_TIME, dayFile(day))
    const content = '## Reminders\n- Check Atlas\nAn unindented sentence\n- Buy supplies\n  Keep the receipt.\n'
    await outputFile(file, content)
    const migration = await new MigrateTaskNotes().run({ ...notebook, args: { execute: true } })
    const saved = await readTextFile(file)
    const dir = path.join(dayStateDir(config), 'items', (await readdir(path.join(dayStateDir(config), 'items')))[0])
    const body = path.join(dir, 'notes.md')
    await rename(body, body + '.saved')
    const missing = await expandTaskNotes(config, file, saved)
    await symlink(file, body)
    const linked = await expandTaskNotes(config, file, saved)
    assert({
      given: 'unindented prose, then missing or symlinked task state',
      should: 'skip the uncertain entry, explain the missing note and never follow a link out of state',
      actual: [
        migration.data?.skipped,
        saved.includes('An unindented sentence'),
        missing.includes('Buy supplies\n\n  Task notes unavailable.'),
        linked === missing,
        saved === (await readTextFile(file)),
      ],
      expected: [1, true, true, true, true],
    })
  })
})
