import { readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { runCommand } from '#lib/sys/mod.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { createBuildReader } from './build.ts'

async function git(dir: string, ...args: string[]) {
  const result = await runCommand('git', ['-C', dir, ...args], {
    env: {
      GIT_AUTHOR_NAME: 'Jane Doe',
      GIT_AUTHOR_EMAIL: 'jane@example.com',
      GIT_COMMITTER_NAME: 'Jane Doe',
      GIT_COMMITTER_EMAIL: 'jane@example.com',
      GIT_AUTHOR_DATE: '2030-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2030-01-02T00:12:34+05:30',
    },
  })
  if (!result.success) throw new Error(result.stderr)
  return result.stdout.trim()
}

// Construct empty histories in temporary repositories without staging any files.
async function advance(dir: string, message: string, parent?: string) {
  const tree = await git(dir, 'write-tree')
  const id = await git(dir, 'commit-tree', tree, '-m', message, ...(parent ? ['-p', parent] : []))
  await git(dir, 'update-ref', 'refs/heads/main', id)
  return id
}

test('About compares the current checkout to freshly fetched main and preserves local work', async () => {
  const root = await makeTempDir({ prefix: 'sky-build-' })
  try {
    const dir = path.join(root, 'app')
    await git(root, 'init', '-b', 'main', 'origin')
    const origin = path.join(root, 'origin')
    const base = await advance(origin, 'Initial')
    await git(root, 'clone', origin, dir)
    const reader = createBuildReader(dir)
    const original = await reader.about()
    const marker = path.join(dir, '.git', 'FETCH_HEAD')
    await writeFile(marker, 'preserve')
    const equal = await reader.checkBuild()
    assert({
      given: 'a checkout at the tip of main',
      should: 'preserve the committer date and exact instant across the UTC day boundary',
      actual: [equal.head, equal.counts, equal.cached],
      expected: [
        {
          version: await git(dir, 'rev-parse', '--short', 'HEAD'),
          date: '2030-01-02',
          committedAt: Instant.from('2030-01-01T18:42:34Z').epochMilliseconds,
        },
        { ahead: 0, behind: 0 },
        false,
      ],
    })
    await advance(origin, 'Second', await advance(origin, 'First', base))
    const behind = await reader.checkBuild()
    assert({
      given: 'two new commits on origin since the last check',
      should: 'find both without moving HEAD or replacing FETCH_HEAD',
      actual: [
        behind.head,
        behind.counts,
        behind.cached,
        await git(dir, 'rev-parse', 'HEAD'),
        await readFile(marker, 'utf8'),
      ],
      expected: [original, { ahead: 0, behind: 2 }, false, base, 'preserve'],
    })
    await advance(dir, 'Local', base)
    const diverged = await reader.checkBuild()
    assert({
      given: 'one new local commit in the same service process',
      should: 'refresh the displayed HEAD and count each side independently',
      actual: [diverged.head?.version, (await reader.about()).version, diverged.counts],
      expected: [await git(dir, 'rev-parse', '--short', 'HEAD'), diverged.head?.version, { ahead: 1, behind: 2 }],
    })
    await git(dir, 'remote', 'set-url', 'origin', path.join(root, 'unreachable'))
    assert({
      given: 'the remote is now unreachable',
      should: 'identify a comparison made against the last fetched main',
      actual: await reader.checkBuild(),
      expected: { ...diverged, cached: true },
    })
    assert({
      given: 'a checkout without origin/main',
      should: 'keep its commit available without claiming the build is current',
      actual: await createBuildReader(origin).checkBuild(),
      expected: { head: behind.origin, origin: null, counts: null, cached: true },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
