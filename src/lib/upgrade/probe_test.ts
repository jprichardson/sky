import * as path from 'node:path'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { verifyRecords } from './build.ts'
import { fixture, note, problem } from './fixtures.ts'
import { scan } from './notebook.ts'
import { readNotebook } from './probe.ts'
import { transform } from './transform.ts'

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
