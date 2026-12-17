import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Document } from '#shared/models/Markdown/mod.ts'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { assert, test } from '#test'
import { buildDayView } from '../mod.ts'
import { reviewFixture, REVIEW_DAY, REVIEW_TODAY } from './testFixture.ts'

test('review copies a linked Most Important once, with its own ordinal, brief and completion', async () => {
  const f = await reviewFixture()
  try {
    const sourceDir = path.join(path.dirname(f.file(REVIEW_DAY)), 'most-important')
    const targetDir = path.join(path.dirname(f.file(REVIEW_TODAY)), 'most-important')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(targetDir, { recursive: true })
    const sourceFile = path.join(sourceDir, 'MI1_Atlas plan.md')
    const original =
      '---\nsummary: Draft Atlas brief\ncomplete:\ndateStarted: 08:30\ntags: atlas\n---\n\n# Draft Atlas brief\n\nRead [the outline](../notes/outline.md).\n'
    await writeFile(sourceFile, original)
    await writeFile(path.join(targetDir, 'MI1.md'), '---\nsummary: Another priority\n---\n')
    const yesterday =
      '## Most Important\n\n- MI/1 -> [Draft Atlas brief][plan]\n  Keep the scope small.\n\n[plan]: most-important/MI1_Atlas%20plan.md\n'
    await writeFile(f.file(REVIEW_DAY), yesterday)
    await f.post(`${REVIEW_DAY}/open`)
    const view = await f.view()
    const item = view.items.find((entry) => entry.kind === 'important')!
    assert({
      given: 'a reference-linked priority on a previous day',
      should: 'open the Most Important step with a readable title and its original note',
      actual: [view.step, view.steps[0], item.title, item.href?.endsWith('/most-important/MI1_Atlas%20plan.md')],
      expected: ['important', 'important', 'Draft Atlas brief', true],
    })
    const move = await f.post(`${REVIEW_DAY}/move`, { ids: [item.id] })
    const copies = await Promise.all([1, 2].map(() => f.post(`${REVIEW_DAY}/copy`, { ids: [item.id] })))
    const current = await buildDayView(f.dayOptions, REVIEW_TODAY)
    const copy = current.record.mostImportant[0]!
    const newFile = path.resolve(path.dirname(f.file(REVIEW_TODAY)), copy.link!.path)
    const newNote = Document.fromMarkdown(await readFile(newFile, 'utf8'))
    const relativeOutline = path.relative(targetDir, path.join(sourceDir, '../notes/outline.md'))
    assert({
      given: 'two copy requests to a day with an existing MI file',
      should: 'create one independent open priority, preserving its brief, working notes and links',
      actual: [
        move.status,
        copies.map((response) => response.status),
        copy.text,
        copy.done,
        path.basename(newFile),
        newNote.yaml.complete,
        newNote.yaml.dateStarted,
        newNote.yaml.tags,
        newNote.markdown.includes(`[the outline](${relativeOutline})`),
        newNote.markdown.includes('Keep the scope small.'),
        (await readdir(targetDir)).length,
        (await f.view()).answers[item.id].target,
        await f.readDay(REVIEW_DAY),
        await readFile(sourceFile, 'utf8'),
      ],
      expected: [
        409,
        [200, 200],
        item.title,
        false,
        'MI2_Draft-Atlas-brief.md',
        null,
        null,
        'atlas',
        true,
        true,
        2,
        REVIEW_TODAY,
        yesterday,
        original,
      ],
    })
    const done = await f.dayRoutes.request(`/${REVIEW_TODAY}/item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...copy, done: true }),
    })
    assert({
      given: 'the copy completed on today’s day page',
      should: 'complete only today’s note and keep the review choice after a restart',
      actual: [
        done.status,
        Document.fromMarkdown(await readFile(newFile, 'utf8')).yaml.complete,
        await f.readDay(REVIEW_DAY),
        await readFile(sourceFile, 'utf8'),
        (await (await f.makeRoutes().request(`/${REVIEW_DAY}`)).json()).answers[item.id].result,
      ],
      expected: [200, true, yesterday, original, 'copied'],
    })
  } finally {
    await f.dispose()
  }
})

test('Most Important outcomes stay with the original task, and the review respects closed days and stale selections', async () => {
  const f = await reviewFixture()
  try {
    await writeFile(
      f.file(REVIEW_DAY),
      '## Most Important\n\n- Review Atlas\n  Original context.\n- ~~Send the outline~~\n',
    )
    const initial = await f.view()
    const item = initial.items.find((entry) => entry.kind === 'important')!
    const noted = await f.post(`${REVIEW_DAY}/outcome`, { id: item.id, outcome: 'Jane reviewed the draft.' })
    const staleCopy = await f.post(`${REVIEW_DAY}/copy`, { ids: [item.id] })
    const edited = (await f.view()).items.find((entry) => entry.kind === 'important')!
    const done = await f.post(`${REVIEW_DAY}/answer`, { id: edited.id, action: 'apply' })
    const finished = (await f.view()).completedMostImportant!
    const finishedNote = await f.post(`${REVIEW_DAY}/outcome`, {
      id: finished.find((entry) => entry.title === 'Send the outline')!.id,
      outcome: 'Delivered to Jane.',
    })
    const saved = await f.readDay(REVIEW_DAY)
    const priorities = (await buildDayView(f.dayOptions, REVIEW_DAY)).record.mostImportant
    assert({
      given: 'an open priority with a note, and an already completed priority',
      should: 'record outcomes under their own rows, reject the stale copy and mark the open priority done',
      actual: [
        noted.status,
        staleCopy.status,
        done.status,
        finishedNote.status,
        finished.map((row) => row.canCopy),
        saved.match(/<!-- sky-item: /g)?.length,
        saved.includes('Outcome:') || saved.includes('Original context.'),
        priorities.map((row) => row.raw),
      ],
      expected: [
        200,
        409,
        200,
        200,
        [false, false],
        2,
        false,
        [
          '~~Review Atlas~~\n\nOriginal context.\n\nOutcome: Jane reviewed the draft.',
          '~~Send the outline~~\n\nOutcome: Delivered to Jane.',
        ],
      ],
    })
    const closed = '## Most Important\n\n- Finish the Widget outline\n  Keep this note.\n'
    await writeFile(f.file(REVIEW_DAY), closed)
    await writeFile(daySummaryPath(f.file(REVIEW_DAY)), '# Summary\n')
    const locked = (await f.view()).items.find((row) => row.kind === 'important')!
    const blocked = await f.post(`${REVIEW_DAY}/answer`, { id: locked.id, action: 'apply' })
    const copied = await f.post(`${REVIEW_DAY}/copy`, { ids: [locked.id] })
    const copy = (await buildDayView(f.dayOptions, REVIEW_TODAY)).record.mostImportant[0]!
    const note = await readFile(path.resolve(path.dirname(f.file(REVIEW_TODAY)), copy.link!.path), 'utf8')
    assert({
      given: 'a plain-text Most Important on a read-only day',
      should: 'copy it with its notes to today while keeping the source intact',
      actual: [blocked.status, copied.status, copy.text, note.includes('Keep this note.'), await f.readDay(REVIEW_DAY)],
      expected: [409, 200, locked.title, true, closed],
    })
  } finally {
    await f.dispose()
  }
})
