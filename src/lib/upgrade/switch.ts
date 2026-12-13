import { lstat, rename } from 'node:fs/promises'
import * as path from 'node:path'
import { missing } from '#lib/jobs/files.ts'
import type { Range } from './discovery.ts'
import { checkoutHazard, git, gitText, isCommit } from './git.ts'

async function entry(file: string) {
  return lstat(file).catch((error: unknown) => {
    if (missing(error)) return null
    throw error
  })
}

/** Two-tree checkout refuses modified files. Check ignored destinations too, including
 * symlinks and ignored parents. An upgrade has no authority to overwrite a local secret. */
async function checkAdditions(code: string, from: string, to: string) {
  const names = await gitText(code, 'diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', from, to, '--')
  for (const name of names.split('\0').filter(Boolean)) {
    const parts = name.split('/')
    let file = code
    for (const [i, part] of parts.entries()) {
      file = path.join(file, part)
      const exists = await entry(file)
      if (!exists) break
      if (i === parts.length - 1 || !exists.isDirectory())
        throw new Error(`A local path conflicts with ${name}. Resolve it before upgrading.`)
    }
  }
}

export async function inspectBuild(code: string, from: string, to: string) {
  const hazard = await checkoutHazard(code)
  if (hazard) throw new Error(hazard)
  if (![from, to].every(isCommit) || (await gitText(code, 'symbolic-ref', 'HEAD')) !== 'refs/heads/main')
    throw new Error('Expected the main checkout.')
  const head = await gitText(code, 'rev-parse', 'HEAD')
  if (head !== from && head !== to) throw new Error('HEAD changed. Preserve the new commits before retrying recovery.')
  if (!(await git(code, ['diff-files', '--quiet', '--ignore-submodules=none', '--'])).success) {
    throw new Error('The checkout contains edited files. Preserve local work before retrying.')
  }
  const matches = async (ref: string) => (await git(code, ['diff-index', '--cached', '--quiet', ref, '--'])).success
  const tree = (await matches(to)) ? to : (await matches(from)) ? from : null
  if (!tree) throw new Error('The Git index contains local edits. Preserve them before retrying recovery.')
  if (tree !== to) await checkAdditions(code, tree, to)
  return { head, tree }
}

/** The index and ref are separate crash boundaries. Both are compared with the journal
 * on every attempt. A half-switched index can therefore be reversed without a hard reset. */
export async function switchBuild(code: string, from: string, to: string) {
  const { head, tree } = await inspectBuild(code, from, to)
  if (tree !== to) await gitText(code, 'read-tree', '-m', '-u', tree, to)
  if (head !== to) await gitText(code, 'update-ref', '-m', 'Sky upgrade', 'refs/heads/main', to, head)
  if ((await gitText(code, 'rev-parse', 'HEAD')) !== to || (await gitText(code, 'status', '--porcelain'))) {
    throw new Error('The checkout changed during the switch. Review local changes before resuming.')
  }
}

export interface Dependency {
  name: string
  original: string | null
  staged: string
}

async function identity(dir: string) {
  const info = await entry(dir)
  if (!info) return null
  if (!info.isDirectory()) throw new Error(`Expected a dependency directory at ${dir}.`)
  return `${info.dev}:${info.ino}`
}

export async function stageDependencies(code: string, candidate: string, snapshot: string, range: Range) {
  const deps: Dependency[] = []
  const trees = ['node_modules', 'src/node_modules']
  // Avoid archiving an identical dependency tree on every source-only push. Rehearsal
  // always uses fresh frozen installs, and the installed app must still pass its own checks.
  if (
    range.lastMigratedHead === range.buildHead &&
    (await Promise.all(trees.map((name) => identity(path.join(code, name))))).every(Boolean) &&
    (
      await git(code, [
        'diff',
        '--quiet',
        range.buildHead,
        range.target,
        '--',
        '.bun-version',
        '**/package.json',
        '**/bun.lock',
        '**/bunfig.toml',
        '**/patches/**',
        'package.json',
        'bun.lock',
        'bunfig.toml',
      ])
    ).success
  )
    return deps
  for (const [i, name] of trees.entries()) {
    const original = await identity(path.join(code, name))
    const source = path.join(candidate, name)
    const staged = await identity(source)
    if (!staged) throw new Error(`The candidate did not install ${name}.`)
    await rename(source, path.join(snapshot, `staged-${i}`))
    deps.push({ name, original, staged })
  }
  return deps
}

export async function dependencies(
  code: string,
  dir: string,
  deps: Dependency[],
  forward: boolean,
  verifyOnly = false,
) {
  for (const [i, { name, original, staged }] of deps.entries()) {
    const live = path.join(code, name)
    const saved = path.join(dir, `original-${i}`)
    const ready = path.join(dir, `staged-${i}`)
    const [current, past, future] = await Promise.all([identity(live), identity(saved), identity(ready)])
    const before = current === original && !past && future === staged
    const between = !current && past === original && future === staged
    const after = current === staged && past === original && !future
    if (!before && !between && !after)
      throw new Error(`${name} was replaced outside Sky. Preserve those dependencies before recovery.`)
    if (verifyOnly) continue
    if (forward && !after) {
      if (before && original) await rename(live, saved)
      await rename(ready, live)
    } else if (!forward && !before) {
      if (after) await rename(live, ready)
      if (original) await rename(saved, live)
    }
  }
}
