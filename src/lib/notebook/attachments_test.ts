import { Buffer } from 'node:buffer'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir, readDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { copyFileDedup, copyToDayAttachments, writeBytesToDayAttachments } from './attachments.ts'

const DAY = new PlainDate('2026-01-27')

test('attachment name collisions cannot reuse symlinks or directories', async () => {
  const root = await tmp()
  const destination = path.join(root, 'saved')
  await mkdir(destination)
  const source = path.join(root, 'original.pdf')
  await writeFile(source, 'Example bytes')
  await symlink(source, path.join(destination, 'Atlas.pdf'))
  await mkdir(path.join(destination, 'Atlas_2.pdf'))
  try {
    const copied = await copyFileDedup(source, destination, 'Atlas.pdf')
    assert({
      given: 'a matching symlink and a directory occupy the first two candidate names',
      should: 'save a regular file under the next name without reading or replacing either collision',
      actual: [copied, await readFile(path.join(destination, copied!), 'utf8'), await readFile(source, 'utf8')],
      expected: ['Atlas_3.pdf', 'Example bytes', 'Example bytes'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('an image capture owns a separate copy so renaming it cannot break another note', async () => {
  const root = await tmp()
  const dayDir = path.join(root, '2026', '01', '27')
  await mkdir(dayDir, { recursive: true })
  const existing = path.join(dayDir, 'Atlas.png')
  await writeFile(existing, 'synthetic shared image')
  try {
    const copies = await Promise.all(
      Array.from({ length: 2 }, () =>
        copyToDayAttachments({
          sourcePath: existing,
          attachmentsRoot: root,
          day: DAY,
          fileName: 'Atlas.png',
          unique: true,
        }),
      ),
    )
    const copiedPaths = copies.map((copy) => copy!.path)
    await Promise.all(copiedPaths.map((file) => rm(file)))
    assert({
      given: 'two captures of an image that another note already references',
      should: 'allocate separate copies and leave the shared file intact when those copies are removed',
      actual: [
        new Set(copiedPaths).size,
        copiedPaths.includes(existing),
        await names(dayDir),
        await readFile(existing, 'utf8'),
      ],
      expected: [2, false, ['Atlas.png'], 'synthetic shared image'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('concurrent attachment copies publish whole files without overwriting', async () => {
  const source = await tmp()
  const destination = await tmp()
  await writeFile(path.join(source, 'one.pdf'), 'first report')
  await writeFile(path.join(source, 'two.pdf'), 'second report')
  const copied = await Promise.all(
    ['one.pdf', 'two.pdf', 'one.pdf'].map((name) => copyFileDedup(path.join(source, name), destination, 'Atlas.pdf')),
  )
  assert({
    given: 'three overlapping captures with a shared filename',
    should: 'deduplicate equal bytes and preserve distinct bytes',
    actual: [
      (await names(destination)).length,
      copied[0] === copied[2],
      await Promise.all(copied.map((name) => readFile(path.join(destination, name!), 'utf8'))),
    ],
    expected: [2, true, ['first report', 'second report', 'first report']],
  })
})

async function tmp(): Promise<string> {
  return makeTempDir({ prefix: 'sky-attachments-' })
}

async function names(dir: string): Promise<string[]> {
  const out: string[] = []
  for await (const entry of readDir(dir)) out.push(entry.name)
  return out.sort()
}

test('copyFileDedup - same content reuses the name, different content numbers it', async () => {
  const src = await tmp()
  const attachDir = await tmp()
  const brief = path.join(src, 'brief.pdf')
  const other = path.join(src, 'other.pdf')
  await writeFile(brief, '%PDF brief')
  await writeFile(other, '%PDF other')

  const first = await copyFileDedup(brief, attachDir, '2026-01-27_Chat_brief.pdf')
  const again = await copyFileDedup(brief, attachDir, '2026-01-27_Chat_brief.pdf')
  const clash = await copyFileDedup(other, attachDir, '2026-01-27_Chat_brief.pdf')
  const clashAgain = await copyFileDedup(other, attachDir, '2026-01-27_Chat_brief.pdf')

  assert({
    given: 'the same file copied twice, then a different file wanting the same name, twice',
    should: 'keep one copy per content: the name, then _2, each reused on repeat',
    actual: { first, again, clash, clashAgain, files: await names(attachDir) },
    expected: {
      first: '2026-01-27_Chat_brief.pdf',
      again: '2026-01-27_Chat_brief.pdf',
      clash: '2026-01-27_Chat_brief_2.pdf',
      clashAgain: '2026-01-27_Chat_brief_2.pdf',
      files: ['2026-01-27_Chat_brief.pdf', '2026-01-27_Chat_brief_2.pdf'],
    },
  })

  assert({
    given: 'a source that does not exist',
    should: 'copy nothing and return undefined',
    actual: await copyFileDedup(path.join(src, 'missing.pdf'), attachDir, 'x.pdf'),
    expected: undefined,
  })
})

test('copyToDayAttachments - creates the day directory and returns the attachment ref', async () => {
  const src = await tmp()
  const root = await tmp()
  const brief = path.join(src, 'brief.pdf')
  await writeFile(brief, '%PDF brief')

  const copied = await copyToDayAttachments({
    sourcePath: brief,
    attachmentsRoot: root,
    day: DAY,
    fileName: '2026-01-27_Chat_brief.pdf',
  })

  const expectedPath = path.join(root, '2026', '01', '27', '2026-01-27_Chat_brief.pdf')
  assert({
    given: 'a file and a day',
    should: 'copy it under YYYY/MM/DD and reference it by filename',
    actual: {
      copied,
      content: await readFile(expectedPath, 'utf8'),
    },
    expected: {
      copied: { attachment: { file: '2026-01-27_Chat_brief.pdf' }, path: expectedPath },
      content: '%PDF brief',
    },
  })
})

test('copyToDayAttachments - a source already in the day directory is referenced, not copied', async () => {
  const root = await tmp()
  const dayDir = path.join(root, '2026', '01', '27')
  await mkdir(dayDir, { recursive: true })
  const existing = path.join(dayDir, '2026-01-27_Slack_deck.pdf')
  await writeFile(existing, '%PDF deck')

  const copied = await copyToDayAttachments({
    sourcePath: existing,
    attachmentsRoot: root,
    day: DAY,
    fileName: '2026-01-27_Chat_2026-01-27_Slack_deck.pdf',
  })

  assert({
    given: 'a source that already lives in the day attachments',
    should: 'return it as it is, leaving the directory unchanged',
    actual: { copied, files: await names(dayDir) },
    expected: {
      copied: { attachment: { file: '2026-01-27_Slack_deck.pdf' }, path: existing },
      files: ['2026-01-27_Slack_deck.pdf'],
    },
  })

  assert({
    given: 'a missing source',
    should: 'return undefined',
    actual: await copyToDayAttachments({
      sourcePath: path.join(root, 'nope.pdf'),
      attachmentsRoot: root,
      day: DAY,
      fileName: 'nope.pdf',
    }),
    expected: undefined,
  })
})

test('writeBytesToDayAttachments - writes bytes atomically and deduplicates by SHA-256', async () => {
  const root = await tmp()
  const firstBytes = new Uint8Array([1, 2, 3, 4])
  const secondBytes = new Uint8Array([5, 6, 7, 8])

  const first = await writeBytesToDayAttachments({
    data: firstBytes,
    attachmentsRoot: root,
    day: DAY,
    fileName: '2026-01-27_Chat_Atlas.png',
  })
  const repeat = await writeBytesToDayAttachments({
    data: firstBytes,
    attachmentsRoot: root,
    day: DAY,
    fileName: '2026-01-27_Chat_Atlas.png',
  })
  const clash = await writeBytesToDayAttachments({
    data: secondBytes,
    attachmentsRoot: root,
    day: DAY,
    fileName: '2026-01-27_Chat_Atlas.png',
  })

  const dayDir = path.join(root, '2026', '01', '27')
  assert({
    given: 'repeated identical bytes and different bytes targeting the same attachment filename',
    should: 'reuse the first file for identical bytes and suffix _2 for differing bytes',
    actual: {
      names: [first.attachment.file, repeat.attachment.file, clash.attachment.file],
      files: await names(dayDir),
      bytesMatch: [
        Buffer.from(await readFile(first.path)).equals(Buffer.from(firstBytes)),
        Buffer.from(await readFile(clash.path)).equals(Buffer.from(secondBytes)),
      ],
    },
    expected: {
      names: ['2026-01-27_Chat_Atlas.png', '2026-01-27_Chat_Atlas.png', '2026-01-27_Chat_Atlas_2.png'],
      files: ['2026-01-27_Chat_Atlas.png', '2026-01-27_Chat_Atlas_2.png'],
      bytesMatch: [true, true],
    },
  })
})
