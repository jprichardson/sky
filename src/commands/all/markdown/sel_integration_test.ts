import { afterAll, beforeAll } from 'bun:test'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { createServer } from '#service/server.ts'
import { assert, test } from '#test'
import MarkdownSelectorTask from './sel.ts'

let testDir: string
let server: ReturnType<typeof createServer>

beforeAll(async () => {
  // realpath so watcher/path comparisons see symlink-free paths (macOS /tmp and /var are symlinks into /private)
  testDir = await mkdtemp(path.join(realpathSync(os.tmpdir()), 'notebook-sel-test-'))
  const dirs = {
    people: path.join(testDir, 'people'),
    peopleOld: path.join(testDir, 'people-old'),
    orgs: path.join(testDir, 'orgs'),
    projects: path.join(testDir, 'projects'),
    places: path.join(testDir, 'places'),
    time: path.join(testDir, 'time'),
  }
  await Promise.all(Object.values(dirs).map((dir) => mkdir(dir, { recursive: true })))
  await writeFile(
    path.join(dirs.people, 'alice.md'),
    `---
name: Alice Smith
org: Acme Corp
title: Engineer
tags:
  - tech
---

# Alice Smith
`,
  )
  await writeFile(
    path.join(dirs.orgs, 'acme.md'),
    `---
name: Acme Corp
sector: Technology
site: https://acme.example.com
tags:
  - Organization/Company
---

# Acme Corp
`,
  )
  server = createServer({
    port: 0,
    markdownDirs: [testDir],
    paths: dirs,
    enableFileWatcher: false,
    markdownStoreConfig: {
      peopleDirs: [dirs.people],
      orgDirs: [dirs.orgs],
    },
  })
  await server.start()
})

afterAll(async () => {
  server?.stop()
  if (testDir) await rm(testDir, { recursive: true, force: true })
})

function createMockContext(baseDir: string) {
  const logs: string[] = []
  return {
    logs,
    context: {
      config: { DIR_BASE: baseDir } as Record<string, unknown>,
      output: {
        log: (msg: string) => logs.push(msg),
        error: (msg: string) => logs.push(msg),
        warn: (msg: string) => logs.push(msg),
      },
      compositionDepth: 0,
    },
  }
}

async function runSel(overrides: { graphql?: string; dsl?: string; json?: boolean }) {
  const { logs, context } = createMockContext(testDir)
  const result = await new MarkdownSelectorTask().run({
    args: {
      graphql: overrides.graphql,
      dsl: overrides.dsl,
      server: `localhost:${server.port}`,
      raw: false,
      json: overrides.json ?? false,
      limit: undefined,
    },
    context,
    tasks: null,
    rawArgs: {},
  } as any)
  return { result, logs }
}

test('markdown:sel --server queries GraphQL via HTTP', async () => {
  const { result } = await runSel({ graphql: '{ people { name path } }' })
  assert({
    given: 'a running server with test data and --server flag',
    should: 'return 1 person matching alice.md',
    actual: [result.status, result.data?.count, result.data?.paths[0]?.includes('alice.md')],
    expected: ['success', 1, true],
  })
})

test('markdown:sel --server with org query', async () => {
  const { result } = await runSel({ graphql: '{ orgs { name kind path } }' })
  assert({
    given: 'a running server with org data',
    should: 'return 1 org',
    actual: [result.status, result.data?.count],
    expected: ['success', 1],
  })
})

test('markdown:sel --server with --json flag', async () => {
  const { result, logs } = await runSel({ graphql: '{ people { name } }', json: true })
  assert({
    given: 'a --json flag with --server',
    should: 'output JSON and include data in result',
    actual: [logs.length > 0 && logs[0].includes('Alice Smith'), result.data?.data != null],
    expected: [true, true],
  })
})

test('markdown:sel --server accepts --dsl via transpilation', async () => {
  const { result } = await runSel({ dsl: 'person' })
  assert({
    given: '--server with --dsl',
    should: 'transpile DSL to GraphQL and query server',
    actual: result.status,
    expected: 'success',
  })
})

test('markdown:sel --server hoists misplaced filter args before execution', async () => {
  // Stored context queries from before the hoist existed replay through markdown:sel;
  // without normalization this fails validation ("Unknown argument \"org\"") and salvage would drop the selection.
  const { result, logs } = await runSel({ graphql: '{ people(org: "Acme Corp") { name path } }' })
  assert({
    given: 'a query with a filter key in field-argument position',
    should: 'hoist it into where and return full results without dropping selections',
    actual: [
      result.status,
      result.data?.paths[0]?.includes('alice.md'),
      logs.some((l) => l.includes('Dropped invalid selection')),
    ],
    expected: ['success', true, false],
  })
})
