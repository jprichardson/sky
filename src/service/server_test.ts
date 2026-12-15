import { realpathSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { holding } from './activity.ts'
import { EXPECTED_ORGS, FIXTURE_PATHS, FIXTURE_REFERENCE_DATE } from './fixtures/mod.ts'
import { createServer, type PathConfig } from './server.ts'

// realpath so watcher/path comparisons see symlink-free paths (macOS /tmp and
// /var are symlinks into /private)
const TEST_DIR = path.join(realpathSync(os.tmpdir()), 'notebook-server-test')

async function setupTestDir(): Promise<PathConfig> {
  await rm(TEST_DIR, { recursive: true, force: true })

  const dirs = {
    people: path.join(TEST_DIR, 'people'),
    peopleOld: path.join(TEST_DIR, 'people-old'),
    orgs: path.join(TEST_DIR, 'orgs'),
    projects: path.join(TEST_DIR, 'projects'),
    places: path.join(TEST_DIR, 'places'),
    time: path.join(TEST_DIR, 'time', '2026', 'W05'),
  }

  await Promise.all(Object.values(dirs).map((dir) => mkdir(dir, { recursive: true })))
  return dirs
}

async function cleanupTestDir() {
  await rm(TEST_DIR, { recursive: true, force: true })
}

test('An upgrade lets an admitted write finish and sends new clients a retry response', async () => {
  const paths = await setupTestDir()
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let paused = false
  let writes = 0
  const save = async () => {
    writes++
    entered.resolve()
    await resume.promise
    return new Response('Saved')
  }
  const server = createServer({
    port: 0,
    markdownDirs: [paths.people, paths.orgs],
    paths,
    enableFileWatcher: false,
    markdownStoreConfig: { peopleDirs: [paths.people], orgDirs: [paths.orgs] },
    upgrading: () => paused,
    customRoutes: new Map([['/save', save]]),
  })
  try {
    await server.start()
    const post = () => fetch(`http://127.0.0.1:${server.port}/save`, { method: 'POST' })
    const inFlight = post()
    await entered.promise
    paused = true
    const waiting = await post()
    assert({
      given: 'an in-flight write when maintenance starts and a second request from the phone',
      should: 'hold the first open and decline the second before invoking its handler',
      actual: [holding().includes('web request'), writes, waiting.status, waiting.headers.get('retry-after')],
      expected: [true, 1, 503, '15'],
    })
    await waiting.text()
    resume.resolve()
    const saved = await (await inFlight).text()
    paused = false
    const retried = await (await post()).text()
    assert({
      given: 'the original response and a retry after reopening',
      should: 'complete both requests once and release both holds',
      actual: [saved, retried, writes, holding().includes('web request')],
      expected: ['Saved', 'Saved', 2, false],
    })
  } finally {
    resume.resolve()
    server.stop()
    await cleanupTestDir()
  }
})

test('fixtures - org scores do not depend on directory scan order', async () => {
  // Regression: org-vs-person classification consults store.organizations
  // while the same scan is still filling it. With the orgs dir listed last,
  // every org referenced from time and project files used to be misfiled as
  // a person (Nvidia outranked Acme on CI when a runner image changed
  // enumeration order).
  const server = createServer({
    port: 0,
    markdownDirs: [FIXTURE_PATHS.time, FIXTURE_PATHS.projects, FIXTURE_PATHS.people, FIXTURE_PATHS.orgs],
    paths: FIXTURE_PATHS,
    enableFileWatcher: false,
    referenceDate: FIXTURE_REFERENCE_DATE,
  })

  await server.scan()

  const topOrg = server.store.getOrganizationsWithScores()[0]
  assert({
    given: 'a scan where the orgs dir is listed last',
    should: 'still rank Acme Corp first',
    actual: topOrg.name,
    expected: 'Acme Corp',
  })

  assert({
    given: 'a scan where the orgs dir is listed last',
    should: 'file no org as a person',
    actual: EXPECTED_ORGS.filter((org) => server.store.personScores.has(org)),
    expected: [],
  })
})

test('createServer - builds MarkdownStore when configured and keeps unconfigured store null', async () => {
  const paths = await setupTestDir()
  try {
    await writeFile(
      path.join(paths.people, 'test-person.md'),
      `---
name: Test Person
org: Test Org
---

# Test Person
`,
    )

    const withoutConfig = createServer({
      port: 0,
      markdownDirs: [TEST_DIR],
      paths,
      enableFileWatcher: false,
    })

    const server = createServer({
      port: 0,
      markdownDirs: [TEST_DIR],
      paths,
      enableFileWatcher: false,
      markdownStoreConfig: {
        peopleDirs: [paths.people],
        orgDirs: [paths.orgs],
      },
    })

    const beforeBuild = server.markdownStore
    const built = await server.buildMarkdownStore()

    assert({
      given: 'servers with and without markdownStoreConfig',
      should: 'leave markdownStore null until buildMarkdownStore runs and then resolve indexed profiles',
      actual: [
        withoutConfig.markdownStore,
        beforeBuild,
        built !== null && built === server.markdownStore,
        server.markdownStore?.people.size,
        server.markdownStore?.people.find('Test Person')?.value.name,
      ],
      expected: [null, null, true, 1, 'Test Person'],
    })
  } finally {
    await cleanupTestDir()
  }
})
