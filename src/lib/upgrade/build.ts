import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { HEADLESS, NBFS_LAYOUT, TIMEZONE } from '#config'
import { readJson } from '#lib/jobs/files.ts'
import { skyLocalDir } from '#shared/config/roots.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { API_VERSION, SUPPORTED_QUEUES } from '../../web/protocol.ts'
import { git, gitText, isCommit } from './git.ts'
import { markdown, type Edit } from './notebook.ts'
import { parsedRecord, type ReadRecord } from './probe.ts'
import type { Installation } from './state.ts'

export interface Build {
  code: string
  home: string
  notebook: string
  cache: string
}

export function build(install: Installation, code: string, home: string, notebook: string): Build {
  return { code, home, notebook, cache: path.join(install.root, 'cache') }
}

/** Only reproduce the notebook layout and clock. No provider keys, local command
 * directories, cloud tokens, dotenv files or SSH agent reach the rehearsal. */
async function bun(build: Build, task: string, args: string[], signal?: AbortSignal, root = false) {
  const { code, home, notebook, cache } = build
  const settings = path.join(skyLocalDir(home), 'config.jsonc')
  await mkdir(path.dirname(settings), { recursive: true, mode: 0o700 })
  const config = JSON.stringify({ headless: HEADLESS, timezone: TIMEZONE, nbfs: { layout: NBFS_LAYOUT } })
  await writeFile(settings, config, { flag: 'wx', mode: 0o600 }).catch(async (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || (await readFile(settings, 'utf8')) !== config) throw error
  })
  const env = {
    PATH: [path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    SKY_CODE_DIR: code,
    SKY_DIR: notebook,
    SKY_DATA_DIR: path.join(home, 'data'),
    BUN_INSTALL_CACHE_DIR: cache,
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    CI: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
  try {
    return await promisify(execFile)(process.execPath, ['--no-env-file', ...args], {
      cwd: root ? code : path.join(code, 'src'),
      env,
      timeout: 300_000,
      signal,
      maxBuffer: 8 * 1024 * 1024,
    })
  } catch {
    signal?.throwIfAborted()
    throw new Error(`${task} failed. Check the candidate build, locked dependencies and available disk space.`)
  }
}

export async function prepare(build: Build, signal?: AbortSignal) {
  const required = (await readFile(path.join(build.code, '.bun-version'), 'utf8')).trim()
  if (required !== Bun.version)
    throw new Error(`This build requires Bun ${required}. Install that version before upgrading.`)
  for (const root of [false, true])
    await bun(build, root ? 'Workspace install' : 'Application install', ['install', '--frozen-lockfile'], signal, root)
}

export async function smoke(source: Build, signal?: AbortSignal) {
  // CLI discovery and synthetic phone requests must not write into either copy of the notebook.
  const build = { ...source, notebook: path.join(source.home, 'smoke') }
  await mkdir(build.notebook, { recursive: true, mode: 0o700 })
  const command = ['run', 'commands/command-runner.ts']
  const scan = await bun(build, 'Rebuilding the command manifest', [...command, 'cli/commands', '--rebuild'], signal)
  if (scan.stderr.includes('command scan: failed to import'))
    throw new Error('Some commands could not load. Review the candidate before upgrading.')
  const hello = await bun(build, 'CLI startup', [...command, 'test/hello'], signal)
  if (!hello.stdout.includes('Hello from the task runner!'))
    throw new Error('The candidate CLI did not start correctly.')
  const report = path.join(build.home, 'client.json')
  await bun(
    build,
    'Checking the web app, service worker and offline replay',
    ['run', 'lib/upgrade/clientProbe.ts', report],
    signal,
  )
  const client = await readJson<{ api: number; queue: number[]; build: string; layout: string; headless: boolean }>(
    report,
  )
  if (client && (client.layout !== NBFS_LAYOUT || client.headless !== HEADLESS))
    throw new Error('This build changed the notebook layout or operating mode. Check configuration before upgrading.')
  if (
    !client ||
    !/^[a-f0-9]{64}$/.test(client.build) ||
    client.api !== API_VERSION ||
    !Array.isArray(client.queue) ||
    SUPPORTED_QUEUES.some((n) => !client.queue.includes(n))
  ) {
    throw new Error(
      'The proposed build cannot confirm support for existing offline edits. Review client compatibility.',
    )
  }
}

export async function probe(build: Build, signal?: AbortSignal) {
  const report = path.join(build.home, 'read.json')
  await bun(build, 'Reading the notebook', ['run', 'lib/upgrade/probe.ts', report], signal)
  const records = await readJson<ReadRecord[]>(report)
  if (!Array.isArray(records)) throw new Error('The build did not verify its notebook reader.')
  return records
}

export async function verifyRecords(root: string, original: ReadRecord[], candidate: ReadRecord[], edits: Edit[]) {
  const moves = new Map(edits.map((edit) => [edit.from, edit.to]))
  const current = new Map(candidate.map((item) => [item.name, item]))
  if (original.length !== candidate.length || current.size !== original.length)
    throw new Error('The candidate changed the record count.')
  for (const old of original) {
    const name = moves.get(old.name) ?? old.name
    const record = current.get(name)
    if (!record || (old.indexed && !record.indexed)) throw new Error(`The candidate lost the record ${name}.`)
    if (old.typed && !record.typed)
      throw new Error(`The candidate no longer recognizes ${name} as a collection record. Review its destination.`)
    if (!Number.isSafeInteger(record.problems) || record.problems > old.problems)
      throw new Error(`The candidate reported new problems reading ${name}. Review its fields before upgrading.`)
    const expected = parsedRecord(Document.fromMarkdown(await markdown(path.join(root, name))))
    if (record.parsed !== expected) throw new Error(`The candidate reads different content from ${name}.`)
    if (
      old.relationships.length !== record.relationships.length ||
      old.relationships.some((previous, i) => previous && (moves.get(previous) ?? previous) !== record.relationships[i])
    ) {
      throw new Error(`A relationship in ${name} no longer resolves to the same record.`)
    }
  }
}

export async function withCandidate<T>(
  install: Installation,
  target: string,
  dir: string,
  run: (code: string) => Promise<T>,
  signal?: AbortSignal,
) {
  if (!isCommit(target)) throw new Error('A full Git revision is required.')
  const code = path.join(dir, 'candidate')
  try {
    const added = await git(install.code, ['worktree', 'add', '--detach', code, target], 120_000, signal)
    if (!added.success || (await gitText(code, 'rev-parse', 'HEAD')) !== target)
      throw new Error('Could not prepare the pinned Git worktree.')
    return await run(code)
  } finally {
    // Only the disposable worktree created under this attempt's private directory.
    await git(install.code, ['worktree', 'remove', '--force', code], 120_000)
  }
}
