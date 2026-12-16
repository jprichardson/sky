import { mkdir, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { ownerExclusionSet } from './owner.ts'
import { excludeParties } from './parties.ts'

type Config = Parameters<typeof ownerExclusionSet>[0]

async function withProfiles(files: Record<string, string>, run: (config: Config) => Promise<void>) {
  const root = await makeTempDir({ prefix: 'owner-exclusion-test-' })
  try {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true })
      await writeFile(path.join(root, file), text)
    }
    await run({
      FILE_ABOUT_ME: path.join(root, 'me/about.md'),
      DIR_PEOPLE: path.join(root, 'people'),
      DIR_PEOPLE_OLD: path.join(root, 'people-old'),
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const ABOUT_ME = '# About Me - Jane Doe\n\n## Professional\n\n**Company:** Atlas Widgets, Inc.\n'

test("ownerExclusionSet covers the owner's names and the company on their own profile", async () => {
  await withProfiles(
    {
      'me/about.md': ABOUT_ME,
      'people/Jane-Doe.md': '---\nname:\n  - Jane Doe\n  - JD\norg: Atlas\n---\n',
      'people/Alex-Poe.md': '---\nname: Alex Poe\norg: Beacon\n---\n',
    },
    async (config) => {
      assert({
        given: 'links to the owner, their company, a colleague and another company',
        should: 'keep only the colleague and the other company',
        actual: excludeParties(['Jane Doe', 'JD', 'Atlas', 'Alex Poe', 'Beacon'], await ownerExclusionSet(config)),
        expected: ['Alex Poe', 'Beacon'],
      })
    },
  )
})

test('ownerExclusionSet excludes nothing until About me names the owner', async () => {
  await withProfiles({ 'people/Jane-Doe.md': '---\nname: Jane Doe\norg: Atlas\n---\n' }, async (config) => {
    assert({
      given: 'a notebook with no About me profile',
      should: 'leave every link alone',
      actual: excludeParties(['Jane Doe', 'Atlas'], await ownerExclusionSet(config)),
      expected: ['Jane Doe', 'Atlas'],
    })
  })
})
