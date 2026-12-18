import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { runCommand } from '#lib/sys/command.ts'

const MAIN = 'refs/remotes/origin/main'
export const isCommit = (value: string) => /^[a-f0-9]{40}$/.test(value)

export function git(dir: string, args: string[], timeout = 30_000, signal?: AbortSignal) {
  if (
    ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY'].some(
      (key) => process.env[key],
    )
  )
    throw new Error('Run Sky outside Git hooks and without overrides for the checkout or index.')
  return runCommand('git', ['-C', dir, '--no-replace-objects', '-c', 'core.hooksPath=/dev/null', ...args], {
    timeout,
    signal,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=5',
    },
  })
}

/** A clean status can hide local changes or an in-progress merge with no content changes. */
export async function checkoutHazard(code: string) {
  const [dir, files] = await Promise.all([
    gitText(code, 'rev-parse', '--absolute-git-dir'),
    gitText(code, 'ls-files', '-v', '-z'),
  ])
  if (
    [
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'BISECT_START',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
      'index.lock',
    ].some((name) => existsSync(path.join(dir, name)))
  )
    return 'Finish the Git operation in progress before upgrading.'
  if (files.split('\0').some((line) => /^[a-zS] /.test(line)))
    return 'Git is hiding tracked files. Check sparse checkout, skip-worktree and assume-unchanged settings.'
  return null
}

export async function gitText(dir: string, ...args: string[]) {
  const result = await git(dir, args)
  if (!result.success) throw new Error(`Git ${args[0]} failed. Check the checkout and its history.`)
  return result.stdout.trimEnd()
}

export interface Revision {
  sha: string
  version: string
  date: string
  committedAt: number
}

export async function revision(dir: string, ref: string): Promise<Revision | null> {
  const result = await git(dir, ['log', '-1', '--format=%H%x09%h%x09%cs%x09%ct', ref, '--'])
  const [sha, version, date, seconds] = result.stdout.trim().split('\t')
  const committedAt = Number(seconds) * 1000
  return result.success && isCommit(sha) && version && date && Number.isSafeInteger(committedAt)
    ? { sha, version, date, committedAt }
    : null
}

export class RemoteHeadError extends Error {}

export async function remoteHead(dir: string, signal?: AbortSignal): Promise<string> {
  const result = await git(dir, ['ls-remote', '--exit-code', 'origin', 'refs/heads/main'], 15_000, signal)
  const sha = /^([a-f0-9]{40})\s+refs\/heads\/main$/.exec(result.stdout.trim())?.[1]
  if (!result.success || !sha) throw new RemoteHeadError('Could not reach origin/main. Check Git access and try again.')
  return sha
}

export async function compareMain(dir: string, timeout = 8000, signal?: AbortSignal) {
  // Only refresh the tracking ref. Never replace the user's FETCH_HEAD.
  const fetched = await git(
    dir,
    [
      'fetch',
      '--no-tags',
      '--no-prune',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--no-auto-maintenance',
      'origin',
      `+refs/heads/main:${MAIN}`,
    ],
    timeout,
    signal,
  )
  const [head, origin] = await Promise.all([revision(dir, 'HEAD'), revision(dir, MAIN)])
  let counts: { ahead: number; behind: number } | null = null
  if (head && origin) {
    if (head.sha === origin.sha) counts = { ahead: 0, behind: 0 }
    else if ((await git(dir, ['merge-base', head.sha, origin.sha])).success) {
      const result = await git(dir, ['rev-list', '--left-right', '--count', `${head.sha}...${origin.sha}`, '--'])
      const match = /^(\d+)\s+(\d+)$/.exec(result.stdout.trim())
      if (result.success && match) counts = { ahead: Number(match[1]), behind: Number(match[2]) }
    }
  }
  return { head, origin, cached: !fetched.success, counts }
}
