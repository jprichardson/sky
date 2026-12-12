import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { madeSlug, MadeStore } from './store.ts'
import type { MadeRecord } from './types.ts'

const pdf = (title: string): Omit<MadeRecord, 'schema' | 'id'> => ({
  kind: 'pdf',
  title,
  action: 'created',
  created: '2026-12-06 08:42',
  at: 1,
  ask: 'turn the Q4 numbers into a one-pager for the board',
  thread: 'thread-1',
  paths: ['/Users/jane/Desktop/atlas-board-one-pager.pdf'],
  tool: 'markdown_pdf',
})

test('a record is kept under a readable name no other record has', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-store-'))
  try {
    const store = new MadeStore(path.join(root, 'made'), () => '2026-12-06_084233')
    const first = await store.add(pdf('Atlas board one-pager'))
    const second = await store.add(pdf('Atlas board one-pager'))
    const third = await store.add(pdf('ATLAS BOARD ONE-PAGER'))
    assert({
      given: 'three makes in one second, two with the same title and one differing only in case',
      should: 'name the first by the time and title, and number the others whatever the case',
      actual: [first.id, second.id, third.id],
      expected: [
        '2026-12-06_084233_Atlas-board-one-pager',
        '2026-12-06_084233_Atlas-board-one-pager-2',
        '2026-12-06_084233_ATLAS-BOARD-ONE-PAGER-3',
      ],
    })

    await writeFile(path.join(root, 'made', 'notes.json'), '{"not":"a record"}')
    await writeFile(path.join(root, 'made', 'half.json'), '{')
    const reader = new MadeStore(path.join(root, 'made'))
    await utimes(reader.dir, 1, 1)
    assert({
      given: 'another reader over the same folder, which also holds two files that are not records',
      should: 'read the three records back whole and pass over the rest',
      actual: (await reader.list()).map((record) => record.id).sort(),
      expected: [first.id, second.id, third.id].sort(),
    })

    const fourth = await store.add({ ...pdf('Northwind contract summary'), at: 2 })
    await utimes(reader.dir, 1, 1)
    assert({
      given: 'a record added without a change in the directory timestamp',
      should: 'show in its next reading',
      actual: (await reader.list()).some((record) => record.id === fourth.id),
      expected: true,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a store with no folder yet holds nothing, and a title of symbols still gets a name', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-store-'))
  try {
    assert({
      given: 'a folder that was never made, and a title with nothing to slug',
      should: 'list nothing and fall back to a plain name',
      actual: [await new MadeStore(path.join(root, 'absent')).list(), madeSlug('!!!')],
      expected: [[], 'Made'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a podcast record keeps its length and its parts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-store-'))
  try {
    const store = new MadeStore(path.join(root, 'made'), () => '2026-12-06_091400')
    await store.add({
      kind: 'podcast',
      title: 'Week 49 in review',
      action: 'created',
      created: '2026-12-06 09:14',
      at: 1,
      paths: ['/Users/jane/Desktop/2026-12-06_091400_Week-49-in-review.m4a'],
      seconds: 542.3,
      parts: [
        { title: 'The week in one line', start: 0 },
        { title: 'What slipped', start: 330.5 },
      ],
      tool: 'ai_podcast',
    })
    const [read] = await new MadeStore(path.join(root, 'made')).list()
    assert({
      given: 'a podcast record read back by another reader',
      should: 'still be a podcast with its seconds and its parts',
      actual: [read?.kind, read?.seconds, read?.parts],
      expected: [
        'podcast',
        542.3,
        [
          { title: 'The week in one line', start: 0 },
          { title: 'What slipped', start: 330.5 },
        ],
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a record taken off the list is set aside, and can be put back', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-store-'))
  try {
    const dir = path.join(root, 'made')
    const store = new MadeStore(dir, () => '2026-12-06_084233')
    const kept = await store.add(pdf('Atlas board one-pager'))
    const gone = await store.add(pdf('Northwind contract summary'))
    const reader = new MadeStore(dir)
    await reader.list()

    const removed = await store.remove(gone.id)
    assert({
      given: 'one of two records removed',
      should: 'leave the other listed, for this store and for another reader of the folder',
      actual: [removed, (await store.list()).map((r) => r.id), (await reader.list()).map((r) => r.id)],
      expected: [true, [kept.id], [kept.id]],
    })
    assert({
      given: 'a record that is not there, a second removal, and names that reach outside the folder',
      should: 'remove nothing and say so',
      actual: [
        await store.remove('2026-12-06_084233_No-such-thing'),
        await store.remove(gone.id),
        await store.remove('../made/' + kept.id),
        await store.remove('..'),
        (await store.list()).length,
      ],
      expected: [false, false, false, false, 1],
    })

    const restored = await store.restore(gone.id)
    assert({
      given: 'the removed record restored, then restored again',
      should: 'list both records again, and refuse the second time',
      actual: [restored, (await store.list()).map((r) => r.id).sort(), await store.restore(gone.id)],
      expected: [true, [kept.id, gone.id].sort(), false],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('what the person hid is remembered beside the records, and is no record itself', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-store-'))
  try {
    const dir = path.join(root, 'made')
    const store = new MadeStore(dir, () => '2026-12-06_084233')
    assert({
      given: 'a store with nothing hidden and no folder yet',
      should: 'say nothing is hidden',
      actual: [...(await store.hidden())],
      expected: [],
    })
    const record = await store.add(pdf('Atlas board one-pager'))
    await store.hide(['2026-12-05_09-30_image_Beach-house-invitation', 'note:time/2026/W49/12-03/actions/x.md'])
    await store.hide(['2026-12-05_09-30_image_Beach-house-invitation'])
    assert({
      given: 'a thing known from a day note and a whole note hidden, one of them twice',
      should: 'remember each once, for another reader too, and still list only the real record',
      actual: [[...(await new MadeStore(dir).hidden())], (await store.list()).map((r) => r.id)],
      expected: [
        ['2026-12-05_09-30_image_Beach-house-invitation', 'note:time/2026/W49/12-03/actions/x.md'],
        [record.id],
      ],
    })
    await store.unhide(['note:time/2026/W49/12-03/actions/x.md', 'never-hidden'])
    assert({
      given: 'one of them shown again, with a name that was never hidden',
      should: 'keep only the other hidden',
      actual: [...(await store.hidden())],
      expected: ['2026-12-05_09-30_image_Beach-house-invitation'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
