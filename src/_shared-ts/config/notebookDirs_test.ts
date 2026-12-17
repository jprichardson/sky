import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { notebookDirs } from './notebookDirs.ts'

test('notebookDirs - adds visible custom folders after the named ones and skips independent notebooks', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'sky-notebook-dirs-'))
  try {
    for (const name of ['people', 'field-guides', 'agents-archive', 'agents', '.git', 'orgs'])
      await mkdir(path.join(base, name))
    await writeFile(path.join(base, 'README.md'), '# Notebook\n')
    const named = [path.join(base, 'orgs'), path.join(base, 'people'), path.join(base, 'projects')]

    assert({
      given: 'named folders, custom folders, agents, a hidden folder and a top-level file',
      should: 'include only the named and custom folders, even when a custom name starts with agents',
      actual: notebookDirs(base, named),
      expected: [...named, path.join(base, 'agents-archive'), path.join(base, 'field-guides')],
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('notebookDirs - a missing notebook leaves the named folders', () => {
  const named = ['/nb-missing/people', '/nb-missing/time']

  assert({
    given: 'a notebook folder that does not exist',
    should: 'return the named folders unchanged',
    actual: notebookDirs('/nb-missing', named),
    expected: named,
  })
})
