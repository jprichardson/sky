// Synthetic Git history for upgrade tests. No index, working tree or configured remote is used as input.
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { gitText } from './git.ts'
import { installation, type Installation } from './state.ts'

function object(dir: string, args: string[], input: string) {
  return execFileSync('git', ['-C', dir, ...args], {
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Jane Doe',
      GIT_AUTHOR_EMAIL: 'jane@example.com',
      GIT_COMMITTER_NAME: 'Jane Doe',
      GIT_COMMITTER_EMAIL: 'jane@example.com',
    },
  }).trim()
}

function tree(dir: string, files: Record<string, string>): string {
  const entries: string[] = []
  const folders = new Map<string, Record<string, string>>()
  for (const [key, content] of Object.entries(files)) {
    const [name, ...parts] = key.split('/')
    if (!parts.length) entries.push(`100644 blob ${object(dir, ['hash-object', '-w', '--stdin'], content)}\t${name}`)
    else {
      const children = folders.get(name) ?? {}
      children[parts.join('/')] = content
      folders.set(name, children)
    }
  }
  for (const [name, children] of folders) entries.push(`040000 tree ${tree(dir, children)}\t${name}`)
  return object(dir, ['mktree'], entries.join('\n') + '\n')
}

export async function advance(dir: string, files: Record<string, string>, message: string, parent?: string) {
  const sha = object(dir, ['commit-tree', tree(dir, files), ...(parent ? ['-p', parent] : [])], message)
  await gitText(dir, 'update-ref', 'refs/heads/main', sha)
  return sha
}

export const source = (folder: string) => ({
  'src/records.ts': `const dir = '${folder}'\nexport const read = () => load(dir)\nexport const save = item => write(dir, item)\n`,
})

export interface Fixture {
  base: string
  origin: string
  install: Installation
}

interface CachedTemplate {
  root: string
  origin: string
  app: string
  base: string
}

const templates = new Map<string, Promise<CachedTemplate>>()
const templateRoots: string[] = []
let exitRegistered = false

function cleanupTemplates() {
  for (const dir of templateRoots) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore cleanup errors at process exit */
    }
  }
  templateRoots.length = 0
}

function getTemplate(files: Record<string, string>): Promise<CachedTemplate> {
  const key = JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))
  let pending = templates.get(key)
  if (!pending) {
    if (!exitRegistered) {
      exitRegistered = true
      process.once('exit', cleanupTemplates)
    }
    pending = (async () => {
      const root = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-upgrade-template-')))
      templateRoots.push(root)
      const origin = path.join(root, 'origin')
      const app = path.join(root, 'app')
      await gitText(root, 'init', '--bare', '-b', 'main', origin)
      const base = await advance(origin, files, 'Initial version')
      await gitText(root, 'clone', origin, app)
      return { root, origin, app, base }
    })()
    templates.set(key, pending)
  }
  return pending
}

export async function fixture(
  run: (input: Fixture) => Promise<void>,
  files = source('streaks'),
  options?: { headless?: boolean },
) {
  const [root, template] = await Promise.all([
    realpath(await mkdtemp(path.join(tmpdir(), 'sky-upgrade-test-'))),
    getTemplate(files),
  ])
  try {
    const origin = path.join(root, 'origin')
    const install = installation(
      path.join(root, 'app'),
      path.join(root, 'book'),
      path.join(root, 'home'),
      options?.headless ?? false,
    )
    await Promise.all([
      mkdir(install.notebook),
      mkdir(install.home),
      cp(template.origin, origin, { recursive: true }),
      cp(template.app, install.code, { recursive: true }),
    ])
    const gitConfig = path.join(install.code, '.git', 'config')
    const config = await readFile(gitConfig, 'utf8')
    await writeFile(gitConfig, config.replaceAll(template.origin, origin))
    // Refresh copied stat cache so `git diff-files --quiet` sees a clean checkout.
    execFileSync('git', ['-C', install.code, 'update-index', '-q', '--refresh'])
    await run({ install, origin, base: template.base })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export async function note(root: string, file: string, text: string) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true })
  await writeFile(path.join(root, file), text)
}

export async function problem(task: Promise<unknown>) {
  try {
    await task
    return ''
  } catch (error) {
    return String(error)
  }
}
