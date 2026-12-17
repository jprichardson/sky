import * as path from 'node:path'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { verifyRecords } from './build.ts'
import { fixture, note, problem } from './fixtures.ts'
import { location, scan } from './notebook.ts'
import { readNotebook } from './probe.ts'
import { transform } from './transform.ts'

test('An upgrade handles one notebook at a time', async () => {
  await fixture(async ({ install }) => {
    const root = install.notebook
    const copy = path.join(install.home, 'copy')
    await note(root, 'agents/atlas/me/role.md', '# Role\n')
    await note(root, 'library/agents/guide.md', '# Guide\n')
    await scan(root, copy)
    const names = async (dir: string) => (await scan(dir)).map((file) => file.name)
    assert({
      given: 'an agent notebook and a nested folder that happens to be called agents',
      should: 'copy only the owner’s files, reject explicit writes into an agent and let it upgrade independently',
      actual: [
        await names(copy),
        (await problem(location(root, 'agents/atlas/me/new.md'))).includes('own Sky installation'),
        await names(path.join(root, 'agents', 'atlas')),
      ],
      expected: [['library/agents/guide.md'], true, ['me/role.md']],
    })
  })
})

test('The candidate has to recognize each moved collection record in its own reader', async () => {
  await fixture(async ({ install }) => {
    const root = install.notebook
    const content = '---\nname: Atlas\ntitle: Review the outline\n---\n# A record\n'
    await note(root, 'streaks/Atlas.md', content)
    const read = async (dir?: string) =>
      readNotebook(
        root,
        await MarkdownStore.build({
          peopleDirs: [],
          orgDirs: [],
          streaksDir: dir ? path.join(root, dir) : undefined,
          otherDirs: dir ? [] : [path.join(root, 'habits')],
        }),
      )
    const before = await read('streaks')
    const edits = await transform(root, await scan(root), [
      { kind: 'move', from: 'streaks', to: 'habits', within: '', evidence: 'src/records.ts' },
    ])
    const fallback = await read()
    const missingReader = await problem(verifyRecords(root, before, fallback, edits))
    const after = await read('habits')
    await verifyRecords(root, before, after, edits)
    await note(root, 'habits/Atlas.md', content.replace('name:', 'identifier:'))
    const changed = await read('habits')
    const missingName = await problem(verifyRecords(root, before, changed, edits))
    assert({
      given: 'a folder rename that leaves all the Markdown readable, and a broken field rename',
      should: 'reject the generic fallback, accept the updated collection and detect new parser warnings',
      actual: [
        fallback[0].indexed,
        missingReader.includes('collection record'),
        after[0].typed,
        missingName.includes('new problems'),
      ],
      expected: [true, true, true, true],
    })
  })
})
