import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { writeJson } from '#lib/jobs/files.ts'
import { exists } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { resultForGate, selectRun, type WorkflowJob, type WorkflowRun } from './ci.ts'
import { discover, pinned, recheck } from './discovery.ts'
import { advance, fixture, problem, source } from './fixtures.ts'
import { gitText, remoteHead } from './git.ts'
import { checkpoint, ensurePrivateState, installation, recordCheckpoint } from './state.ts'
import { reclaim, temporary } from './workspace.ts'

test('CI approval requires the latest main push run and matching gate job for the pinned build', () => {
  const target = 'a'.repeat(40)
  const run: WorkflowRun = {
    id: 101,
    run_number: 1,
    run_attempt: 1,
    head_branch: 'main',
    head_sha: target,
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/skywrite/sky/actions/runs/101',
  }
  const newer: WorkflowRun = {
    ...run,
    id: 102,
    run_number: 2,
    html_url: 'https://github.com/skywrite/sky/actions/runs/102',
  }
  const gateJob = (runId: number, status = 'completed', conclusion: string | null = 'success'): WorkflowJob => ({
    run_id: runId,
    head_sha: target,
    name: 'personal-ready',
    status,
    conclusion,
  })
  const ignored = selectRun(
    [
      { ...run, head_sha: 'b'.repeat(40) },
      { ...run, head_branch: 'feature' },
      { ...run, event: 'pull_request' },
      { ...run, event: 'workflow_dispatch' },
    ],
    target,
  )
  const queued = selectRun([run, { ...newer, status: 'queued', conclusion: null }], target)
  const cancelled = selectRun([{ ...newer, conclusion: 'cancelled' }, run], target)
  const passing = selectRun([run], target)
  assert({
    given: 'other builds, pull requests, workflow_dispatch, a queued run, a cancelled run and a completed main push',
    should: 'use only the most recent matching main push run and evaluate the requested gate',
    actual: [
      resultForGate(ignored, [], target).status,
      resultForGate(queued, null, target).status,
      resultForGate(cancelled, [gateJob(newer.id)], target).status,
      resultForGate(passing, [gateJob(run.id)], target).status,
    ],
    expected: ['pending', 'pending', 'failed', 'passed'],
  })
})

test('Upgrade discovery pins the exact target independently of the notebook', async () => {
  await fixture(async ({ base, install, origin }) => {
    const current = await discover(install)
    const second = await advance(origin, source('habits'), 'Second', base)
    await recordCheckpoint(install, base)
    const check = await discover(install)
    const range = pinned(check)
    const third = await advance(origin, source('routines'), 'Third', second)
    await recheck(install, range)
    const other = installation(install.code, install.notebook + '-other', install.home)
    assert({
      given: 'a new push during review and two separate notebooks',
      should: 'pin full revisions, report an unknown baseline and never borrow a checkpoint',
      actual: [
        current.needsReview,
        range,
        check.behind,
        check.ahead,
        await remoteHead(install.code),
        await checkpoint(other),
      ],
      expected: [true, { buildHead: base, lastMigratedHead: base, target: second }, 1, 0, third, null],
    })
    await gitText(install.code, 'merge', '--ff-only', (await discover(install)).target!)
    const pending = await discover(install)
    assert({
      given: 'code already current but a missed migration',
      should: 'still review the full interval from the verified notebook version',
      actual: [pending.buildHead, pending.lastMigratedHead, pending.behind, pending.needsReview],
      expected: [third, base, 0, true],
    })
  })
})

test('Incomplete history, invisible tracked changes and an unverified checkpoint all block switching', async () => {
  await fixture(async ({ origin, install, base }) => {
    const { code, home, notebook } = install
    const unrelated = await advance(origin, source('elsewhere'), 'Independent root')
    const target = await advance(origin, source('routines'), 'Update', base)
    const shallow = path.join(home, 'shallow')
    await gitText(home, 'clone', '--depth', '1', `file://${origin}`, shallow)
    const incomplete = await discover(installation(shallow, notebook, home))
    await recordCheckpoint(install, unrelated)
    const wrongHistory = await discover(install)
    await recordCheckpoint(install, base)
    await gitText(code, 'update-index', '--assume-unchanged', 'src/records.ts')
    await writeFile(path.join(code, 'src/records.ts'), 'local work')
    const hidden = await discover(install)
    assert({
      given: 'a shallow clone even at the target, a checkpoint on another branch, and hidden local work',
      should: 'defer all three without modifying the tracked source',
      actual: [
        incomplete.target,
        incomplete.blocked.some((x) => x.includes('incomplete')),
        wrongHistory.blocked.some((x) => x.includes('verified notebook build')),
        hidden.dirty,
        hidden.blocked.some((x) => x.includes('hiding tracked files')),
        await readFile(path.join(code, 'src/records.ts'), 'utf8'),
      ],
      expected: [target, true, true, false, true, 'local work'],
    })
  })
})

test('Only a dead attempt’s private rehearsal may be reclaimed', async () => {
  await fixture(async ({ install, base }) => {
    const { home, code, notebook, state } = install
    const alias = path.join(home, 'app-link')
    await symlink(code, alias)
    await ensurePrivateState(install)
    const stale = await mkdtemp(path.join(state, 'rehearsal-'))
    const candidate = path.join(stale, 'candidate')
    await writeJson(path.join(stale, 'rehearsal.json'), { pid: 2147483647, scratch: stale })
    await gitText(code, 'worktree', 'add', '--detach', candidate, base)
    const other = path.join(state, 'rehearsal-Other')
    await mkdir(other)
    await writeFile(path.join(other, 'draft'), 'keep')
    await temporary(install, async (active) => {
      await reclaim(install)
      assert({
        given: 'a dead worktree, a living rehearsal, an unmarked folder and a second checkout spelling',
        should: 'remove just the dead worktree and share admission through the alias',
        actual: [
          (await gitText(code, 'worktree', 'list', '--porcelain')).includes(candidate),
          await exists(path.join(active, 'rehearsal.json')),
          await readFile(path.join(other, 'draft'), 'utf8'),
          installation(alias, notebook, home).root,
        ],
        expected: [false, true, 'keep', install.root],
      })
    })
  })
})

test('Upgrade discovery defers without discarding local work or acting on cached refs', async () => {
  await fixture(async ({ base, install, origin }) => {
    const { code } = install
    const range = pinned(await discover(install))
    await writeFile(path.join(code, 'work.txt'), 'draft')
    const dirty = await discover(install)
    const changed = await problem(recheck(install, range))
    await gitText(code, 'switch', '-c', 'feature')
    const branch = await discover(install)
    await gitText(code, 'switch', 'main')
    await advance(origin, source('routines'), 'Remote', base)
    await advance(code, source('streaks'), 'Local', base)
    const divergent = await discover(install)
    await gitText(code, 'remote', 'set-url', 'origin', origin + '-missing')
    const offline = await discover(install)
    assert({
      given: 'untracked work, a feature branch, unpublished commits and a lost remote',
      should: 'block each condition and leave the checkout alone',
      actual: [
        dirty.dirty,
        !!changed,
        branch.branch,
        divergent.ahead,
        divergent.behind,
        offline.target,
        [dirty, branch, divergent, offline].every((x) => x.blocked.length > 0),
        await gitText(code, 'status', '--porcelain'),
      ],
      expected: [true, true, 'feature', 1, 1, null, true, '?? work.txt'],
    })
  })
})
