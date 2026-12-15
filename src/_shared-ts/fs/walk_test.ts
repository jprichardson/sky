import { rm } from 'node:fs/promises'
import * as path from 'node:path'
import { assert, test } from '#test'
import makeTempDir from './makeTempDir.ts'
import outputFile from './outputFile.ts'
import walk, { type WalkEntry } from './walk.ts'
import walkToArray from './walkToArray.ts'

async function withTree(structure: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const tmpDir = await makeTempDir({ prefix: 'walk-test-' })
  try {
    for (const [relativePath, content] of Object.entries(structure)) {
      await outputFile(path.join(tmpDir, relativePath), content)
    }
    await fn(tmpDir)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}

test('walk yields filtered entries and populates isFile/isDirectory metadata', async () => {
  const fixtures: {
    given: string
    should: string
    structure: Record<string, string>
    options?: { includeDirs?: boolean; exts?: string[]; maxDepth?: number }
    expectedPaths: string[]
  }[] = [
    {
      given: 'a directory with files',
      should: 'yield all files and directories',
      structure: { 'file1.txt': 'c1', 'file2.md': 'c2', 'subdir/file3.txt': 'c3' },
      expectedPaths: ['file1.txt', 'file2.md', 'subdir', 'subdir/file3.txt'],
    },
    {
      given: 'includeDirs: false',
      should: 'only yield files',
      structure: { 'file1.txt': 'c1', 'subdir/file2.txt': 'c2' },
      options: { includeDirs: false },
      expectedPaths: ['file1.txt', 'subdir/file2.txt'],
    },
    {
      given: 'exts filter',
      should: 'only yield files with matching extensions',
      structure: { 'file1.txt': 'c1', 'file2.md': 'c2', 'file3.ts': 'c3' },
      options: { exts: ['.md', '.ts'] },
      expectedPaths: ['file2.md', 'file3.ts'],
    },
    {
      given: 'maxDepth: 1',
      should: 'only yield entries up to depth 1',
      structure: { 'file1.txt': 'c1', 'subdir/file2.txt': 'c2', 'subdir/nested/file3.txt': 'c3' },
      options: { maxDepth: 1 },
      expectedPaths: ['file1.txt', 'subdir', 'subdir/file2.txt', 'subdir/nested'],
    },
  ]

  for (const { given, should, structure, options, expectedPaths } of fixtures) {
    await withTree(structure, async (tmpDir) => {
      const entries: WalkEntry[] = []
      for await (const entry of walk(tmpDir, options)) entries.push(entry)
      assert({
        given,
        should,
        actual: entries.map((e) => path.relative(tmpDir, e.path)).sort(),
        expected: [...expectedPaths].sort(),
      })
    })
  }

  await withTree({ 'file.txt': 'content', 'subdir/nested.txt': 'nested' }, async (tmpDir) => {
    const entries: WalkEntry[] = []
    for await (const entry of walk(tmpDir)) entries.push(entry)
    const fileEntry = entries.find((e) => e.name === 'file.txt')
    const dirEntry = entries.find((e) => e.name === 'subdir')
    assert({
      given: 'walked file and directory entries',
      should: 'set isFile and isDirectory accurately',
      actual: [fileEntry?.isFile, fileEntry?.isDirectory, dirEntry?.isDirectory, dirEntry?.isFile],
      expected: [true, false, true, false],
    })
  })
})

test('walkToArray supports filters, includeDirs, and multiple directories', async () => {
  const fixtures: {
    given: string
    should: string
    structure: Record<string, string>
    options?: { includeDirs?: boolean; exts?: string[] }
    expectedPaths: string[]
  }[] = [
    {
      given: 'default options',
      should: 'return file entries only (no dirs by default)',
      structure: { 'file1.txt': 'c1', 'file2.md': 'c2', 'subdir/file3.txt': 'c3' },
      expectedPaths: ['file1.txt', 'file2.md', 'subdir/file3.txt'],
    },
    {
      given: 'exts filter',
      should: 'only return matching extensions',
      structure: { 'file1.txt': 'c1', 'file2.md': 'c2', 'file3.ts': 'c3' },
      options: { exts: ['.md'] },
      expectedPaths: ['file2.md'],
    },
    {
      given: 'includeDirs: true',
      should: 'include directories in result',
      structure: { 'file1.txt': 'c1', 'subdir/file2.txt': 'c2' },
      options: { includeDirs: true },
      expectedPaths: ['file1.txt', 'subdir', 'subdir/file2.txt'],
    },
  ]

  for (const { given, should, structure, options, expectedPaths } of fixtures) {
    await withTree(structure, async (tmpDir) => {
      const entries = await walkToArray(tmpDir, options)
      assert({
        given,
        should,
        actual: entries.map((e) => path.relative(tmpDir, e.path)).sort(),
        expected: [...expectedPaths].sort(),
      })
    })
  }

  await withTree({ 'file1.txt': 'c1' }, async (tmpDir1) => {
    await withTree({ 'file2.txt': 'c2' }, async (tmpDir2) => {
      const entries = await walkToArray([tmpDir1, tmpDir2])
      assert({
        given: 'multiple directories',
        should: 'return files from all directories',
        actual: entries.map((e) => e.name).sort(),
        expected: ['file1.txt', 'file2.txt'],
      })
    })
  })
})
