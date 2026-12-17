import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { readOptional } from '#lib/outbox/files.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import StreakDocument from '#shared/models/Streak/mod.ts'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { readInput, STREAKS_TODAY, streaksFixture } from './testHelpers.ts'

test('streak reports read existing records and share the model counting rules', async () => {
  const f = await streaksFixture()
  try {
    assert({
      given: 'a fresh notebook',
      should: 'return useful empty data without creating directories',
      actual: [await f.store.report(), await readdir(f.root)],
      expected: [{ today: STREAKS_TODAY, streaks: [], days: [], warnings: [] }, []],
    })
    const before = await f.day(STREAKS_TODAY, ['Read a chapter'])
    await f.day('2026-05-18', ['~~Read a chapter — 1d~~', '~~Read a chapter summary~~'])
    await f.day('2026-05-19', ['~~Read a chapter — 2d~~'], true)
    await f.store.create(readInput)
    const report = await f.store.report()
    assert({
      given: 'two recorded days and an unfinished current day',
      should: 'count exact titles, keep today pending, and expose day locks and definition context',
      actual: [
        report.streaks.map((s) => [s.current, s.best, s.done, s.why, s.rule]),
        report.days.map((day) => [day.date, day.summarized]),
        await f.readDay(STREAKS_TODAY),
      ],
      expected: [
        [[2, 2, ['2026-05-18', '2026-05-19'], readInput.why, readInput.rule]],
        [
          ['2026-05-18', false],
          ['2026-05-19', true],
          [STREAKS_TODAY, false],
        ],
        before,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('completion writes preserve other day bytes and safely undo only their own saved version', async () => {
  const f = await streaksFixture()
  try {
    await f.store.create(readInput)
    const before = await f.day(STREAKS_TODAY, ['Read a chapter — 2d', 'Walk outside'])
    const saved = await f.store.completion('read-a-chapter', { date: STREAKS_TODAY, done: true, expectedDone: false })
    assert({
      given: 'a check-in on an existing decorated item',
      should: 'strike exactly that line',
      actual: await f.readDay(STREAKS_TODAY),
      expected: before.replace('- Read a chapter — 2d', '- ~~Read a chapter — 2d~~'),
    })
    await f.store.undo(saved.undoId!)
    assert({
      given: 'Undo before any later changes',
      should: 'restore all original bytes',
      actual: await f.readDay(STREAKS_TODAY),
      expected: before,
    })
    const next = await f.store.completion('read-a-chapter', { date: STREAKS_TODAY, done: true, expectedDone: false })
    const changed = (await f.readDay(STREAKS_TODAY)) + '\nA later note.\n'
    await writeFile(f.file(STREAKS_TODAY), changed)
    const refused = await f.post('/undo', { id: next.undoId })
    assert({
      given: 'a later manual edit',
      should: 'reject stale Undo and preserve the new content',
      actual: [refused.status, await f.readDay(STREAKS_TODAY)],
      expected: [409, changed],
    })
    const removed = await f.store.completion('read-a-chapter', { date: STREAKS_TODAY, done: false, expectedDone: true })
    const ended = (await f.readDay(STREAKS_TODAY)).replace('started: 08:00', 'started: 08:00\nended: 21:00')
    await writeFile(f.file(STREAKS_TODAY), ended)
    await writeFile(daySummaryPath(f.file(STREAKS_TODAY)), '# Summary\n')
    assert({
      given: 'a day summarized after a completion removal',
      should: 'keep even Undo read-only',
      actual: [(await f.post('/undo', { id: removed.undoId })).status, await f.readDay(STREAKS_TODAY)],
      expected: [409, ended],
    })
  } finally {
    await f.dispose()
  }
})

test('a first check-in adds only its missing line or section to an existing open day', async () => {
  const f = await streaksFixture()
  try {
    await f.store.create(readInput)
    const empty = await f.day(STREAKS_TODAY)
    await f.store.completion('read-a-chapter', { date: STREAKS_TODAY, done: true, expectedDone: false })
    assert({
      given: 'an empty Streaks list',
      should: 'fill its existing slot and leave references untouched',
      actual: await f.readDay(STREAKS_TODAY),
      expected: empty.replace('## Streaks\n\n-', '## Streaks\n\n- ~~Read a chapter~~'),
    })
    const noSection = empty.replace('## Streaks\n\n-\n\n', '')
    await writeFile(f.file(STREAKS_TODAY), noSection)
    await f.store.completion('read-a-chapter', { date: STREAKS_TODAY, done: true, expectedDone: false })
    assert({
      given: 'a day without a Streaks section',
      should: 'insert the section before Complete without reserializing the day',
      actual: await f.readDay(STREAKS_TODAY),
      expected: noSection.replace('## Personal Complete', '## Streaks\n\n- ~~Read a chapter~~\n\n## Personal Complete'),
    })
  } finally {
    await f.dispose()
  }
})

test('archive preserves history and Undo restores the original planned end', async () => {
  const f = await streaksFixture()
  try {
    await f.store.create({ ...readInput, end: '2026-06-01' })
    await f.day('2026-05-18', ['~~Read a chapter~~'])
    await f.day('2026-05-19', ['~~Read a chapter~~'])
    const dayBefore = await f.day(STREAKS_TODAY, ['Read a chapter'])
    const original = (await f.store.report()).streaks[0]
    const content = await readFile(path.join(f.root, original.relativePath), 'utf8')
    const archived = await f.store.archive(original.name, { revision: original.revision })
    const view = (await f.store.report()).streaks[0]
    assert({
      given: 'a streak with a future planned end',
      should: 'move it to archived and bring the end forward without changing recorded completions',
      actual: [view.status, view.end, view.done, await readdir(path.join(f.root, 'streaks/active'))],
      expected: ['archived', '2026-05-19', ['2026-05-18', '2026-05-19'], []],
    })
    const retry = await f.post(`/${original.name}/archive`, { revision: original.revision })
    assert({
      given: 'an archive followed by a repeated request',
      should: 'record the archive once in Personal Complete and preserve all other day content',
      actual: [retry.status, await f.readDay(STREAKS_TODAY)],
      expected: [
        409,
        dayBefore.replace(
          '- Keep this [reference][book] unchanged.',
          '- Keep this [reference][book] unchanged.\n- 14:30 > streaks/read-a-chapter -> Archived | Read a chapter',
        ),
      ],
    })
    await f.store.completion(original.name, { date: '2026-05-19', done: false, expectedDone: true })
    await f.store.undo(archived.undoId!)
    assert({
      given: 'Undo after an independent historical completion edit',
      should: 'restore the rule and archive-day bytes while leaving the historical correction',
      actual: [
        await readFile(path.join(f.root, original.relativePath), 'utf8'),
        (await f.store.report()).streaks[0].done,
        await f.readDay(STREAKS_TODAY),
      ],
      expected: [content, ['2026-05-18'], dayBefore],
    })
    await f.store.archive(original.name, { revision: original.revision })
    assert({
      given: 'an archived title, asked for on days the archived streak covers',
      should: 'refuse it so a new streak cannot absorb that history',
      actual: (await f.post('/create', { ...readInput, title: 'READ A CHAPTER' })).status,
      expected: 409,
    })
  } finally {
    await f.dispose()
  }
})

for (const done of [true, false]) {
  test(`a streak archived ${done ? 'after' : 'without'} doing it that day keeps its run and leaves no missed day`, async () => {
    const f = await streaksFixture()
    try {
      await f.store.create(readInput)
      await f.day('2026-05-18', ['~~Read a chapter~~'])
      await f.day('2026-05-19', ['~~Read a chapter~~'])
      await f.day(STREAKS_TODAY, [done ? '~~Read a chapter~~' : 'Read a chapter'])
      const original = (await f.store.report()).streaks[0]
      await f.store.archive(original.name, { revision: original.revision })
      f.setNow(new PlainDateTime({ date: '2026-05-21', time: '08:00' }))
      const streak = (await f.store.report()).streaks[0]
      assert({
        given: `the next morning, after archiving it ${done ? 'done' : 'undone'}`,
        should: done
          ? 'count the day it was archived'
          : 'end the day before, and not ask about the day it was archived',
        actual: {
          end: streak.end,
          run: streak.current,
          asked: (await f.store.review(new PlainDate(STREAKS_TODAY))).streaks.map((item) => [item.title, item.done]),
        },
        expected: done
          ? { end: STREAKS_TODAY, run: 3, asked: [['Read a chapter', true]] }
          : { end: '2026-05-19', run: 2, asked: [] },
      })
    } finally {
      await f.dispose()
    }
  })
}

test('a streak archived the day it began frees its title for an earlier start', async () => {
  const f = await streaksFixture()
  try {
    await f.store.create({ ...readInput, start: STREAKS_TODAY })
    const mistake = (await f.store.report()).streaks[0]
    await f.store.archive(mistake.name, { revision: mistake.revision })
    const created = await f.post('/create', { ...readInput, start: '2026-05-01' })
    const { streaks, warnings } = await f.store.report()
    assert({
      given: 'the same title, started on an earlier day after the first was archived undone on its first day',
      should: 'create it, because the first one was never tracked, and raise no ambiguity warning',
      actual: [created.status, streaks.map((streak) => [streak.name, streak.status, streak.start]), warnings],
      expected: [
        201,
        [
          ['read-a-chapter', 'archived', STREAKS_TODAY],
          ['read-a-chapter-2', 'active', '2026-05-01'],
        ],
        [],
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('a title is free again after the earlier streak ended, and each streak keeps its own history', async () => {
  const f = await streaksFixture(new PlainDateTime({ date: '2026-05-22', time: '14:30' }))
  try {
    await f.store.create({ ...readInput, end: '2026-05-19' })
    await f.day('2026-05-18', ['~~Read a chapter~~'])
    await f.day('2026-05-19', ['~~Read a chapter~~'])
    await f.day('2026-05-20', ['Read a chapter'])
    await f.day('2026-05-21', ['~~Read a chapter~~'])
    await f.day('2026-05-22', ['Read a chapter'])
    const original = (await f.store.report()).streaks[0]
    await f.store.archive(original.name, { revision: original.revision })
    const refused = await f.post('/create', { ...readInput, start: '2026-05-19' })
    assert({
      given: 'the archived title, starting on the archived streak’s last day',
      should: 'refuse it and say which day the title is free from',
      actual: [refused.status, await refused.json()],
      expected: [
        409,
        {
          message: '“Read a chapter” ran through 2026-05-19. Start on 2026-05-20 or later, or choose a different name.',
        },
      ],
    })
    const created = await f.store.create({ ...readInput, rule: 'Read two chapters.', start: '2026-05-20' })
    const views = async () =>
      (await f.store.report()).streaks.map((s) => [s.name, s.status, s.rule, s.done, s.current, s.best])
    assert({
      given: 'the archived title, starting the day after the archived streak ended',
      should: 'create a separate streak with its own file, rule, and run, and raise no ambiguity warning',
      actual: [created.name, await views(), (await f.store.report()).warnings],
      expected: [
        'read-a-chapter-2',
        [
          ['read-a-chapter', 'archived', readInput.rule, ['2026-05-18', '2026-05-19'], 2, 2],
          ['read-a-chapter-2', 'active', 'Read two chapters.', ['2026-05-21'], 1, 1],
        ],
        [],
      ],
    })
    await f.store.completion('read-a-chapter-2', { date: '2026-05-22', done: true, expectedDone: false })
    await f.store.completion('read-a-chapter', { date: '2026-05-19', done: false, expectedDone: true })
    assert({
      given: 'a check-in on the new streak and a correction on the archived one',
      should: 'change each streak on its own days only',
      actual: [
        await views(),
        (await f.post('/read-a-chapter/completion', { date: '2026-05-21', done: false, expectedDone: true })).status,
      ],
      expected: [
        [
          ['read-a-chapter', 'archived', readInput.rule, ['2026-05-18'], 0, 1],
          ['read-a-chapter-2', 'active', 'Read two chapters.', ['2026-05-21', '2026-05-22'], 2, 2],
        ],
        400,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('archive files the rule under the year the streak ended, beside rules archived before year folders', async () => {
  const f = await streaksFixture(new PlainDateTime({ date: '2026-01-02', time: '09:00' }))
  try {
    await f.store.create({ ...readInput, start: '2025-12-01', end: '2025-12-31' })
    await mkdir(path.join(f.root, 'streaks/archived'), { recursive: true })
    await writeFile(
      path.join(f.root, 'streaks/archived/walk-outside.md'),
      StreakDocument.create({
        name: 'walk-outside',
        title: 'Walk outside',
        start: new PlainDate('2025-06-01'),
        end: new PlainDate('2025-06-30'),
      }).toMarkdown(),
    )
    const original = (await f.store.report()).streaks[0]
    const archived = await f.store.archive(original.name, { revision: original.revision })
    const paths = async () => (await f.store.report()).streaks.map((s) => [s.status, s.end, s.relativePath])
    assert({
      given: 'a streak whose planned end passed last year, archived this year',
      should: 'file it under the year it ended and keep reading an archived rule that has no year folder',
      actual: await paths(),
      expected: [
        ['archived', '2025-12-31', 'streaks/archived/2025/read-a-chapter.md'],
        ['archived', '2025-06-30', 'streaks/archived/walk-outside.md'],
      ],
    })
    await f.store.undo(archived.undoId!)
    assert({
      given: 'Undo of that archive',
      should: 'return the rule to the active folder',
      actual: (await paths())[0],
      expected: ['active', '2025-12-31', 'streaks/active/read-a-chapter.md'],
    })
  } finally {
    await f.dispose()
  }
})

test('archive records notebook time on a missing day and Undo removes the untouched new day', async () => {
  const f = await streaksFixture(new PlainDateTime({ date: STREAKS_TODAY, time: '25:30' }))
  try {
    await f.store.create({ ...readInput, end: '2026-05-19' })
    const original = (await f.store.report()).streaks[0]
    const archived = await f.store.archive(original.name, { revision: original.revision })
    const day = DayDocument.fromMarkdown(await f.readDay(STREAKS_TODAY))
    assert({
      given: 'an archive after midnight with an earlier planned end and no day file',
      should: 'record it on the notebook day at extended time without starting the day or extending the streak',
      actual: [
        day.YMD,
        day.started,
        day.lists.find((list) => list.title === 'Personal Complete')?.items,
        (await f.store.report()).streaks[0].end,
      ],
      expected: [
        STREAKS_TODAY,
        undefined,
        ['25:30 > streaks/read-a-chapter -> Archived | Read a chapter'],
        '2026-05-19',
      ],
    })
    await f.store.undo(archived.undoId!)
    assert({
      given: 'Undo before the newly created day changes',
      should: 'remove that day and restore the active streak',
      actual: [await readOptional(f.file(STREAKS_TODAY)), (await f.store.report()).streaks[0].status],
      expected: [undefined, 'active'],
    })
  } finally {
    await f.dispose()
  }
})

test('archive and Undo refuse to change summarized or subsequently edited day records', async () => {
  const f = await streaksFixture()
  try {
    await f.store.create(readInput)
    const original = (await f.store.report()).streaks[0]
    const activeFile = path.join(f.root, original.relativePath)
    const originalRule = await readFile(activeFile, 'utf8')
    const archivedFile = path.join(f.root, 'streaks/archived/2026/read-a-chapter.md')
    const ended = await f.day(STREAKS_TODAY, ['Read a chapter'], true)
    assert({
      given: 'a summarized notebook day',
      should: 'refuse to archive without changing either the rule or the day',
      actual: [
        (await f.post(`/${original.name}/archive`, { revision: original.revision })).status,
        await f.readDay(STREAKS_TODAY),
        await readFile(activeFile, 'utf8'),
        await readOptional(archivedFile),
      ],
      expected: [409, ended, originalRule, undefined],
    })
    await rm(daySummaryPath(f.file(STREAKS_TODAY)))
    await f.day(STREAKS_TODAY, ['Read a chapter'])
    const saved = await f.store.archive(original.name, { revision: original.revision })
    const archivedRule = await readFile(archivedFile, 'utf8')
    const changedDay = (await f.readDay(STREAKS_TODAY)) + '\nKeep this later day note.\n'
    await writeFile(f.file(STREAKS_TODAY), changedDay)
    assert({
      given: 'a day edited after the archive was recorded',
      should: 'reject Undo without partially restoring the rule or erasing the later note',
      actual: [
        (await f.post('/undo', { id: saved.undoId })).status,
        await f.readDay(STREAKS_TODAY),
        await readFile(archivedFile, 'utf8'),
        await readOptional(activeFile),
      ],
      expected: [409, changedDay, archivedRule, undefined],
    })
  } finally {
    await f.dispose()
  }
})

test('reports warn about malformed and ambiguous definitions and render narrative as safe HTML', async () => {
  const f = await streaksFixture()
  try {
    await f.store.create({
      ...readInput,
      rule: '<script>alert(1)</script>\n\n[unsafe](javascript:alert%281%29)\n\n[hidden](java\tscript:alert%281%29)\n\n[Book](https://example.com/book)',
    })
    const view = (await f.store.report()).streaks[0]
    const file = path.join(f.root, view.relativePath)
    const source = await readFile(file, 'utf8')
    const duplicate = StreakDocument.fromMarkdown(source).updateYaml({ name: 'another-reader' }).toMarkdown()
    await writeFile(path.join(f.root, 'streaks/active/another-reader.md'), duplicate)
    await writeFile(path.join(f.root, 'streaks/active/broken.md'), '---\nname: [broken]\n---\n')
    await f.day(STREAKS_TODAY, ['Read a chapter', '~~Read a chapter~~'])
    const report = await f.store.report()
    assert({
      given: 'raw HTML, unsafe links, ambiguous titles, and duplicate day items',
      should: 'escape markup, retain safe links, expose warnings, and use the same first-item rule as stats',
      actual: [
        view.bodyHtml.includes('<script>'),
        /href="javascript:/i.test(view.bodyHtml),
        view.bodyHtml.includes('href="https://example.com/book"'),
        report.warnings.some((warning) => warning.includes('Could not read streak')),
        report.warnings.some((warning) => warning.includes('More than one streak')),
        report.warnings.some((warning) => warning.includes('duplicate items')),
        report.streaks.map((streak) => [streak.done, streak.current]),
        (await f.post('/read-a-chapter/completion', { date: STREAKS_TODAY, done: true, expectedDone: false })).status,
      ],
      expected: [
        false,
        false,
        true,
        true,
        true,
        true,
        [
          [[], 0],
          [[], 0],
        ],
        409,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('completion paths refuse symlinks instead of changing files outside the notebook', async () => {
  const f = await streaksFixture()
  try {
    await f.store.create(readInput)
    const external = path.join(f.temporary, 'outside.md')
    const before = '---\ndate: 2026-05-20\n---\n\n## Streaks\n\n- Read a chapter\n'
    await writeFile(external, before)
    await mkdir(path.dirname(f.file(STREAKS_TODAY)), { recursive: true })
    await symlink(external, f.file(STREAKS_TODAY))
    const streak = (await f.store.report()).streaks[0]
    assert({
      given: 'a day file symlink to outside the notebook',
      should: 'refuse completion and archive writes and warn in the report',
      actual: [
        (await f.post('/read-a-chapter/completion', { date: STREAKS_TODAY, done: true, expectedDone: false })).status,
        (await f.post('/read-a-chapter/archive', { revision: streak.revision })).status,
        (await f.store.report()).warnings.length,
        (await f.store.report()).streaks[0].status,
        await readFile(external, 'utf8'),
      ],
      expected: [400, 400, 1, 'active', before],
    })
  } finally {
    await f.dispose()
  }
})

test('concurrent check-ins save once and archive Undo preserves later document edits', async () => {
  const f = await streaksFixture()
  try {
    await f.store.create(readInput)
    await f.day(STREAKS_TODAY, ['Read a chapter'])
    const input = { date: STREAKS_TODAY, done: true, expectedDone: false }
    const results = await Promise.all([
      f.post('/read-a-chapter/completion', input),
      f.post('/read-a-chapter/completion', input),
    ])
    assert({
      given: 'two stale tabs check off the same day at once',
      should: 'serialize the app writes and accept only one expected state',
      actual: [results.map((response) => response.status).sort(), (await f.store.report()).streaks[0].done],
      expected: [[200, 409], [STREAKS_TODAY]],
    })
    const original = (await f.store.report()).streaks[0]
    const stale = await f.post('/read-a-chapter/archive', { revision: 'old-revision' })
    const archived = await f.store.archive(original.name, { revision: original.revision })
    const view = (await f.store.report()).streaks[0]
    const file = path.join(f.root, view.relativePath)
    const updated = (await readFile(file, 'utf8')) + '\nKeep this later definition note.\n'
    await writeFile(file, updated)
    const undone = await f.post('/undo', { id: archived.undoId })
    assert({
      given: 'a stale archive revision and a later edit to an archived document',
      should: 'reject both stale actions without overwriting the archived definition or recreating the active one',
      actual: [
        stale.status,
        undone.status,
        await readFile(file, 'utf8'),
        await readdir(path.join(f.root, 'streaks/active')),
      ],
      expected: [409, 409, updated, []],
    })
  } finally {
    await f.dispose()
  }
})
