import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { runCommand } from '#lib/sys/mod.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { DEFAULT_CI_GATE, type CI, type CIGate, type CIResult } from './ci.ts'
import { ciCacheDir, manual, manualRollback, type EngineTools } from './engine.ts'
import { advance, fixture, note, problem, source, type Fixture } from './fixtures.ts'
import { closeGate, participate, participants, paused, pausePath } from './gate.ts'
import { gitText } from './git.ts'
import { scan } from './notebook.ts'
import { rehearse, type UpgradePlan } from './plan.ts'
import { parsedRecord } from './probe.ts'
import { prepareRescue, rescueFile } from './safety.ts'
import { clock, nextPoll, tick, schedulerTools, interaction, type SchedulerTools } from './schedule.ts'
import { snapshot, snapshotDir } from './snapshot.ts'
import { checkpoint, installation, recordCheckpoint, setPolicy } from './state.ts'
import { history, report, status, updateProblem } from './status.ts'
import { applySnapshot, journal, reconcile } from './transaction.ts'

const body = '# A record\nKeep these words.\n'
const oldName = 'streaks/Atlas.md'
const newName = 'habits/Atlas.md'
const contents = (book: string, name: string) => readFile(path.join(book, name), 'utf8')
const RUN_URL = 'https://github.com/skywrite/sky/actions/runs/4200'

const ciResult = (
  resultStatus: CI,
  target: string,
  gate: CIGate = DEFAULT_CI_GATE,
  runUrl: string | undefined = RUN_URL,
): CIResult => ({
  status: resultStatus,
  gate,
  target,
  reason:
    resultStatus === 'passed'
      ? `The ${gate} job passed.`
      : resultStatus === 'pending'
        ? `The ${gate} job is in_progress.`
        : `The ${gate} job concluded failure.`,
  runId: 4200,
  attempt: 1,
  runUrl,
})

const at = (time: string, date = '2030-01-02') => new ZonedDateTime({ time, date, timezone: 'UTC' })

test('The launch decision uses the started day in the selected notebook', async () => {
  await fixture(async ({ install }) => {
    const now = at('01:30')
    const time = { ...clock, now: () => now, idle: async () => 4 * 3_600_000 }
    const settings = { mode: 'personal', migrate: false } as const
    const day = async (ymd: string) =>
      note(
        install.notebook,
        path.join('time', dayFile(new PlainDate(ymd))),
        `---\nstarted: 08:00\ntz: UTC\n---\n\n# **${ymd} - ${new PlainDate(ymd).dayShort}**\n`,
      )
    await day('2030-01-01')
    const allowed = await nextPoll(install, settings, time)
    const unknown = await nextPoll(install, settings, { ...time, idle: async () => null })
    await note(
      install.notebook,
      path.join('time', dayFile('2030-01-02')),
      '---\nstarted: 08:00\ntz: UTC\n---\n\n# Incomplete\n',
    )
    const invalid = await nextPoll(install, settings, time)
    await day('2030-01-02')
    const started = await nextPoll(install, settings, time)
    assert({
      given: 'the previous notebook day, an unavailable idle signal and an unreadable or already started day',
      should: 'start the updater only for the first case',
      actual: [allowed, unknown, invalid, started],
      expected: [{ night: '2030-01-02' }, null, null, null],
    })
  })
})

test('Personal scheduling does no daytime discovery and checks only once per eligible night', async () => {
  await fixture(async ({ install, base }) => {
    let now = at('12:00')
    let idle = 4 * 3_600_000
    let started = new PlainDate('2030-01-01')
    let checks = 0
    let remotes = 0
    const tools: SchedulerTools = {
      ...schedulerTools,
      time: { now: () => now, idle: async () => idle, started: async () => started },
      remote: async () => {
        remotes++
        return base
      },
      check: async (...args) => {
        checks++
        return schedulerTools.check(...args)
      },
    }
    await recordCheckpoint(install, base)
    await tick(install, tools)
    await setPolicy(install, { mode: 'personal', migrate: false })
    await tick(install, tools)
    now = at('00:15')
    idle = 3 * 3_600_000
    await tick(install, tools)
    idle++
    started = now.plainDateTime.plainDate
    await tick(install, tools)
    started = started.addDays(-1)
    await interaction(install, now.epochMilliseconds)
    await tick(install, tools)
    now = at('03:15')
    await tick(install, tools)
    assert({
      given: 'daytime, exactly three hours idle, a started day or recent phone input',
      should: 'never contact origin',
      actual: [checks, remotes],
      expected: [0, 0],
    })
    now = at('03:16')
    await Promise.all([tick(install, tools), tick(install, tools)])
    now = at('03:30')
    await tick(install, tools)
    now = at('04:00', '2030-01-03')
    await tick(install, tools)
    assert({
      given: 'two schedulers, a night and the next morning',
      should: 'check just once overnight',
      actual: [
        checks,
        remotes,
        await nextPoll(install, { mode: 'personal', migrate: false }, { ...tools.time, now: () => at('03:45') }),
      ],
      expected: [1, 0, null],
    })
  })
})

test('An autonomous poll recovers from a lost remote without waiting for a new commit', async () => {
  await fixture(async ({ install, base, origin }) => {
    await setPolicy(install, { mode: 'autonomous', migrate: false })
    let checks = 0
    const poll = (time: string) =>
      tick(install, {
        ...schedulerTools,
        time: { ...clock, now: () => at(time) },
        check: async (...args) => {
          checks++
          return schedulerTools.check(...args)
        },
      })
    await poll('10:00')
    await gitText(install.code, 'remote', 'set-url', 'origin', origin + '-missing')
    await problem(poll('10:01'))
    await problem(poll('10:02'))
    const failed = await updateProblem(install)
    const warning = (await status(install)).notice
    await gitText(install.code, 'remote', 'set-url', 'origin', origin)
    await poll('10:03')
    const recovered = await status(install)
    await poll('10:04')
    assert({
      given: 'two failed lookups followed by two successful polls of the installed build',
      should: 'clear health and the sidebar once, retain failure history and skip another full check',
      actual: [
        failed?.failure,
        warning?.phase,
        await updateProblem(install),
        recovered.notice,
        recovered.event?.target,
        recovered.event?.id === (await status(install)).event?.id,
        (await history(install)).map((entry) => entry.phase),
        checks,
      ],
      expected: ['remote-head', 'failed', null, null, base, true, ['current', 'failed', 'current'], 1],
    })
  })
})

test('A matching commit only resolves a failed remote lookup', async () => {
  await fixture(async ({ install, base }) => {
    await recordCheckpoint(install, base)
    await setPolicy(install, { mode: 'autonomous', migrate: true })
    const poll = (time: string) => tick(install, { ...schedulerTools, time: { ...clock, now: () => at(time) } })
    await poll('10:00')
    await report(install, 'failed', 'Could not reach origin/main. Check Git access and try again.')
    await poll('10:01')
    const recovered = await status(install)
    await report(install, 'failed', 'The review failed.')
    await poll('10:02')
    const failed = await updateProblem(install)
    await report(install, 'blocked', 'Review the migration.', base)
    await poll('10:03')
    assert({
      given: 'an older Git warning, then a separate failure and a blocked migration on the same commit',
      should: 'recognize the old warning and leave the other issues visible',
      actual: [
        recovered.event?.phase,
        recovered.notice,
        failed?.message,
        (await updateProblem(install))?.phase,
        (await status(install)).notice?.message,
      ],
      expected: ['current', null, 'The review failed.', 'blocked', 'Review the migration.'],
    })
  })
})

test('Personal scheduling stops when a person returns during rehearsal', { timeout: 20000 }, async () => {
  await fixture(async (input) => {
    const { install, base } = input
    const { tools } = await setup(input)
    await setPolicy(install, { mode: 'personal', migrate: true })
    const now = at('01:30')
    const build = tools.builds.prepare
    tools.builds.prepare = async (candidate) => {
      await build(candidate)
      await interaction(install, now.epochMilliseconds)
    }
    await tick(install, {
      ...schedulerTools,
      ...tools,
      time: { now: () => now, idle: async () => 4 * 3_600_000, started: async () => new PlainDate('2030-01-01') },
    })
    assert({
      given: 'the phone becomes active before writes',
      should: 'defer without touching the live installation',
      actual: [
        (await status(install)).event?.phase,
        await checkpoint(install),
        await gitText(install.code, 'rev-parse', 'HEAD'),
        paused(install.root),
      ],
      expected: ['deferred', base, base, false],
    })
  })
})

test(
  'Autonomous scheduling discovers per minute and switches only between assignments',
  { timeout: 30000 },
  async () => {
    await fixture(async (input) => {
      const { install, base } = input
      const { tools, target } = await setup(input)
      await setPolicy(install, { mode: 'autonomous', migrate: true })
      let minute = 0
      let checks = 0
      let polls = 0
      let reviews = 0
      const scheduler: SchedulerTools = {
        ...schedulerTools,
        ...tools,
        time: { now: () => at(`13:0${minute}`), idle: async () => null, started: async () => null },
        remote: async (...args) => {
          polls++
          return schedulerTools.remote(...args)
        },
        check: async (...args) => {
          checks++
          return schedulerTools.check(...args)
        },
        model: async (...args) => {
          reviews++
          return tools.model!(...args)
        },
        ci: async (_code, sha, options) => ciResult(minute === 0 ? 'pending' : 'passed', sha, options?.gate),
      }
      const release = await participate(install.root, 'worker')
      try {
        await tick(install, scheduler)
        await tick(install, scheduler)
        minute++
        await tick(install, scheduler)
        assert({
          given: 'a new build, pending CI and an active detached worker',
          should: 'prepare only once and defer the switch',
          actual: [polls, checks, reviews, await checkpoint(install), (await status(install)).event?.phase],
          expected: [2, 1, 2, base, 'deferred'],
        })
      } finally {
        release()
      }
      minute++
      await tick(install, scheduler)
      minute++
      await tick(install, scheduler)
      assert({
        given: 'the next idle interval, then another poll',
        should: 'apply one approved change and keep subsequent checks lightweight',
        actual: [polls, checks, reviews, await checkpoint(install), await contents(install.notebook, newName)],
        expected: [4, 1, 2, target, body],
      })
    })
  },
)

function makeTools(): EngineTools {
  return {
    ci: async (_code, sha, options) => ciResult('passed', sha, options?.gate),
    model: async (stage) =>
      stage === 'inspect'
        ? { complete: true, readers: ['src/records.ts'], summary: 'Changed folder', concerns: [] }
        : {
            complete: true,
            summary: 'Move folder',
            dependencies: [],
            compatibility: [],
            verification: ['Read both versions'],
            decisions: [],
            changes: [{ kind: 'move', within: '', from: 'streaks', to: 'habits', evidence: 'src/records.ts' }],
          },
    builds: {
      prepare: async ({ code }) => {
        await mkdir(path.join(code, 'node_modules'))
        await mkdir(path.join(code, 'src/node_modules'))
      },
      smoke: async () => {},
      probe: async ({ notebook }) =>
        Promise.all(
          (await scan(notebook)).map(async ({ name }) => ({
            name,
            indexed: true,
            typed: true,
            problems: 0,
            relationships: [],
            parsed: parsedRecord(Document.fromMarkdown(await contents(notebook, name))),
          })),
        ),
    },
  }
}

interface SetupTemplate {
  root: string
  origin: string
  code: string
  notebook: string
  state: string
  target: string
  plan: UpgradePlan
}

let cachedSetup: Promise<SetupTemplate> | undefined
let setupTemplateRoot: string | undefined

function getSetupTemplate(): Promise<SetupTemplate> {
  return (cachedSetup ??= (async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-upgrade-setup-template-')))
    setupTemplateRoot = root
    process.once('exit', () => {
      if (setupTemplateRoot) rmSync(setupTemplateRoot, { recursive: true, force: true })
    })
    const origin = path.join(root, 'origin')
    const install = installation(path.join(root, 'app'), path.join(root, 'book'), path.join(root, 'home'), false)
    await fixture(async (baseFixture) => {
      await Promise.all([
        mkdir(install.notebook, { recursive: true }),
        mkdir(install.home, { recursive: true }),
        cp(baseFixture.origin, origin, { recursive: true }),
        cp(baseFixture.install.code, install.code, { recursive: true }),
      ])
      const gitConfig = path.join(install.code, '.git', 'config')
      await writeFile(gitConfig, (await readFile(gitConfig, 'utf8')).replaceAll(baseFixture.origin, origin))
      execFileSync('git', ['-C', install.code, 'update-index', '-q', '--refresh'])
      const target = await advance(origin, source('habits'), 'Update', baseFixture.base)
      await note(install.notebook, oldName, body)
      await note(install.notebook, 'other.md', 'More')
      await recordCheckpoint(install, baseFixture.base)
      // These are dependency caches, just as in a real checkout.
      await writeFile(path.join(install.code, '.git/info/exclude'), 'node_modules/\n')
      await note(install.code, 'src/node_modules/previous', 'old')
      const plan = await manual(install, { action: 'plan' }, makeTools())
      if (!plan) throw new Error('Missing plan')
      cachedSetupData = {
        root,
        origin,
        code: install.code,
        notebook: install.notebook,
        state: install.state,
        target,
        plan,
      }
    })
    return cachedSetupData!
  })())
}
let cachedSetupData: SetupTemplate | undefined

async function setup({ origin, install }: Fixture) {
  const template = await getSetupTemplate()
  await Promise.all([
    rm(origin, { recursive: true, force: true }),
    rm(install.code, { recursive: true, force: true }),
    rm(install.notebook, { recursive: true, force: true }),
    rm(install.state, { recursive: true, force: true }),
  ])
  await mkdir(path.dirname(install.state), { recursive: true })
  await Promise.all([
    cp(template.origin, origin, { recursive: true }),
    cp(template.code, install.code, { recursive: true }),
    cp(template.notebook, install.notebook, { recursive: true }),
    cp(template.state, install.state, { recursive: true }),
  ])
  const gitConfig = path.join(install.code, '.git', 'config')
  await writeFile(gitConfig, (await readFile(gitConfig, 'utf8')).replaceAll(template.origin, origin))
  execFileSync('git', ['-C', install.code, 'update-index', '-q', '--refresh'])
  return { tools: makeTools(), plan: structuredClone(template.plan), target: template.target }
}

test(
  'Automatic updates replan once for a new notebook file, with the same pinned commit',
  { timeout: 30000 },
  async () => {
    await fixture(async (input) => {
      const { install, origin, base } = input
      const { plan, tools, target } = await setup(input)
      await note(install.notebook, 'another.md', 'First edit')
      const stale = await problem(manual(install, { action: 'apply', id: plan.id }, tools))
      let checks = 0
      let reviews = 0
      const scheduler: SchedulerTools = {
        ...schedulerTools,
        ...tools,
        time: { now: () => at('14:30'), idle: async () => null, started: async () => null },
        check: async (...args) => {
          checks++
          return schedulerTools.check(...args)
        },
        model: async (...args) => {
          if (args[0] === 'decide' && ++reviews === 1) {
            await note(install.notebook, 'another.md', 'Second edit')
            await advance(origin, source('routines'), 'Later push', target)
          }
          return tools.model!(...args)
        },
      }
      await setPolicy(install, { mode: 'autonomous', migrate: true })
      await tick(install, scheduler)
      assert({
        given: 'a manually reviewed plan has expired and the notebook changes again during automatic review',
        should: 'refuse stale approval, inspect the new data, and leave a later push for another check',
        actual: [
          stale.includes('notebook changed'),
          checks,
          reviews,
          await checkpoint(install),
          await contents(install.notebook, 'another.md'),
          await contents(install.notebook, newName),
          await gitText(install.code, 'rev-parse', 'HEAD'),
        ],
        expected: [true, 1, 2, target, 'Second edit', body, target],
      })
      await manualRollback(install, true)
      await gitText(origin, 'update-ref', 'refs/heads/main', target)
      scheduler.time.now = () => at('14:31')
      await tick(install, scheduler)
      assert({
        given: 'a rollback with automatic updates still enabled',
        should: 'wait for another build',
        actual: [(await status(install)).event?.phase, await checkpoint(install), reviews],
        expected: ['blocked', base, 2],
      })
    })
  },
)

test('App-only updates leave migration review for a later opt-in', { timeout: 30000 }, async () => {
  await fixture(async (input) => {
    const { install, base } = input
    const { tools, target, plan } = await setup(input)
    let now = at('13:00')
    let reviews = 0
    let probes = 0
    let checks = 0
    const scheduler: SchedulerTools = {
      ...schedulerTools,
      ...tools,
      time: { now: () => now, idle: async () => null, started: async () => null },
      check: async (...args) => {
        checks++
        return schedulerTools.check(...args)
      },
      builds: {
        ...tools.builds,
        probe: async (...args) => {
          probes++
          return tools.builds.probe(...args)
        },
      },
      model: async (...args) => {
        reviews++
        return tools.model!(...args)
      },
    }
    // A previous release could cache a blocked migration even with changes switched off.
    await writeJson(path.join(install.state, 'pending.json'), {
      target,
      range: plan.range,
      plan: plan.id,
      migrate: false,
      gate: 'personal-ready',
      retryAt: at('15:00').epochMilliseconds,
    })
    await setPolicy(install, { mode: 'autonomous', migrate: false })
    await tick(install, scheduler)
    now = at('13:01')
    await tick(install, scheduler)
    const updated = await status(install)
    assert({
      given: 'a cached migration, notebook changes off and a second poll at the installed commit',
      should: 'install the app once with no model, notebook probes, plan, edits or checkpoint advance',
      actual: [
        updated.event?.phase,
        updated.event?.plan,
        updated.buildHead,
        await checkpoint(install),
        await contents(install.notebook, oldName),
        reviews,
        probes,
        checks,
      ],
      expected: ['updated', undefined, target, base, body, 0, 0, 1],
    })
    await setPolicy(install, { mode: 'autonomous', migrate: true })
    now = at('13:02')
    await tick(install, scheduler)
    assert({
      given: 'the owner later enables migrations without a new push',
      should: 'review the skipped range even though the app is already current',
      actual: [await checkpoint(install), await contents(install.notebook, newName), reviews],
      expected: [target, body, 2],
    })
  })
})

test('An app-only rollback never creates a notebook checkpoint', { timeout: 30000 }, async () => {
  await fixture(async (input) => {
    const { install, base } = input
    const { tools, target } = await setup(input)
    await recordCheckpoint(install, null)
    // A notebook scan would reject this symlink. Code installation has no reason to follow it.
    await symlink(oldName, path.join(install.notebook, 'shortcut.md'))
    await setPolicy(install, { mode: 'personal', migrate: false })
    let fail = true
    let now = at('01:00')
    const scheduler: SchedulerTools = {
      ...schedulerTools,
      ...tools,
      time: {
        now: () => now,
        idle: async () => 4 * 3_600_000,
        started: async () => now.plainDateTime.plainDate.addDays(-1),
      },
      model: async () => {
        throw new Error('Unexpected model call')
      },
      builds: {
        ...tools.builds,
        smoke: async ({ code }) => {
          if (fail && code === install.code) throw new Error('Bad startup')
        },
      },
    }
    const error = await problem(tick(install, scheduler))
    assert({
      given: 'a failed live startup after an overnight app-only switch',
      should: 'restore the original checkout and its dependencies without touching the notebook',
      actual: [
        error.includes('Bad startup'),
        await gitText(install.code, 'rev-parse', 'HEAD'),
        await checkpoint(install),
        await contents(install.code, 'src/node_modules/previous'),
        await contents(install.notebook, oldName),
        paused(install.root),
      ],
      expected: [true, base, null, 'old', body, false],
    })
    fail = false
    now = at('01:00', '2030-01-03')
    const later = await advance(input.origin, { ...source('habits'), 'README.md': 'Atlas' }, 'Add docs', target)
    await tick(install, scheduler)
    const installed = await status(install)
    await manualRollback(install, true)
    assert({
      given: 'a successful update with no baseline followed by an explicit rollback',
      should: 'keep the checkpoint empty in both directions',
      actual: [
        installed.buildHead,
        installed.lastMigratedHead,
        await gitText(install.code, 'rev-parse', 'HEAD'),
        await checkpoint(install),
        await contents(install.notebook, oldName),
      ],
      expected: [later, null, base, null, body],
    })
  })
})

test('An old cached plan cannot redirect an automatic attempt to a different commit', { timeout: 30000 }, async () => {
  await fixture(async (input) => {
    const { install, origin } = input
    const { tools, target, plan } = await setup(input)
    const later = await advance(origin, { ...source('habits'), 'README.md': 'Atlas' }, 'Add docs', target)
    await setPolicy(install, { mode: 'autonomous', migrate: true })
    await writeJson(path.join(install.state, 'pending.json'), {
      target: later,
      range: { ...plan.range, target: later },
      scope: 'notebook',
      plan: plan.id,
    })
    let reviews = 0
    await tick(install, {
      ...schedulerTools,
      ...tools,
      model: async (...args) => {
        reviews++
        return tools.model!(...args)
      },
    })
    assert({
      given: 'the cached ID still names a complete, valid review of the previous target',
      should: 'review the new target before installing it',
      actual: [reviews, await checkpoint(install), await gitText(install.code, 'rev-parse', 'HEAD')],
      expected: [2, later, later],
    })
  })
})

test('Explicit execution binds the reviewed plan, build and notebook together', { timeout: 30000 }, async () => {
  await fixture(async (input) => {
    const { install, base } = input
    const { plan, tools, target } = await setup(input)
    const action = { action: 'apply' as const, id: plan.id }
    const denied = await problem(
      manual(install, action, { ...tools, ci: async (_code, sha, options) => ciResult('failed', sha, options?.gate) }),
    )
    await manual(install, action, tools)
    assert({
      given: 'an approved plan and successful rehearsal',
      should: 'require green CI, switch code and checkpoint together, and resume writes',
      actual: [
        denied.includes('CI'),
        await gitText(install.code, 'rev-parse', 'HEAD'),
        await checkpoint(install),
        await contents(install.notebook, newName),
        paused(install.root),
      ],
      expected: [true, target, target, body, false],
    })
    await note(install.notebook, newName, 'My edit')
    const conflict = await problem(manualRollback(install, true))
    assert({
      given: 'subsequent edits',
      should: 'refuse rollback before writing anything',
      actual: [conflict.includes(newName), await contents(install.notebook, newName), await checkpoint(install)],
      expected: [true, 'My edit', target],
    })
    await note(install.notebook, newName, body)
    const added = 'habits/New.md'
    await note(install.notebook, added, 'A later record')
    const later = await problem(manualRollback(install, true))
    assert({
      given: 'a new record in the migrated collection',
      should: 'keep it visible to the installed reader and explain why rollback has to wait',
      actual: [later.includes(added), await contents(install.notebook, added), await checkpoint(install)],
      expected: [true, 'A later record', target],
    })
    await rename(path.join(install.notebook, added), path.join(install.notebook, 'Later.md'))
    await note(install.notebook, 'other.md', 'Unrelated edit')
    await manualRollback(install, true)
    assert({
      given: 'an unrelated edit during the next day',
      should: 'keep it while restoring the earlier record, dependencies and code',
      actual: [
        await gitText(install.code, 'rev-parse', 'HEAD'),
        await checkpoint(install),
        await contents(install.notebook, oldName),
        await contents(install.notebook, 'other.md'),
        await contents(install.code, 'src/node_modules/previous'),
        paused(install.root),
      ],
      expected: [base, base, body, 'Unrelated edit', 'old', false],
    })
  })
})

test('Failed candidate startup automatically returns to the working version', { timeout: 30000 }, async () => {
  await fixture(async (input) => {
    const { install, base } = input
    const { plan, tools } = await setup(input)
    tools.builds.smoke = async ({ code }) => {
      if (code === install.code) throw new Error('Bad startup')
    }
    const error = await problem(manual(install, { action: 'apply', id: plan.id }, tools))
    const event = (await status(install)).event
    assert({
      given: 'live startup fails after the Git switch',
      should: 'restore the notebook, old dependency tree, build and checkpoint',
      actual: [
        error.includes('Bad startup'),
        event?.message.includes('restored the previous build and notebook'),
        event?.target,
        event?.plan,
        await gitText(install.code, 'rev-parse', 'HEAD'),
        await checkpoint(install),
        await contents(install.notebook, oldName),
        await contents(install.code, 'src/node_modules/previous'),
        paused(install.root),
      ],
      expected: [true, true, plan.range.target, plan.id, base, base, body, 'old', false],
    })
  })
})

test('External checkout changes during live verification prevent a new checkpoint', { timeout: 30000 }, async () => {
  await fixture(async (input) => {
    const { install, base } = input
    const { plan, tools } = await setup(input)
    tools.builds.smoke = async ({ code }) => {
      if (code === install.code) await note(code, 'local.md', 'Preserve this change')
    }
    const error = await problem(manual(install, { action: 'apply', id: plan.id }, tools))
    assert({
      given: 'an editor writes to the checkout after the switch and before verification finishes',
      should: 'protect the new edit, withhold the checkpoint and keep recovery available',
      actual: [!!error, await contents(install.code, 'local.md'), await checkpoint(install), paused(install.root)],
      expected: [true, 'Preserve this change', base, true],
    })
    await rename(path.join(install.code, 'local.md'), path.join(install.home, 'local.md'))
    const recovery = await reconcile(install.root, true)
    assert({
      given: 'the owner preserved the conflicting work outside the checkout',
      should: 'restore the previous version and resume normal access',
      actual: [recovery, await gitText(install.code, 'rev-parse', 'HEAD'), paused(install.root)],
      expected: ['restored', base, false],
    })
  })
})

test('Independent recovery handles an interrupted write and a lost acknowledgment', { timeout: 30000 }, async () => {
  await fixture(async (input) => {
    const { install, base } = input
    const { plan, tools } = await setup(input)
    await prepareRescue(install.root)
    await rehearse(
      install,
      plan,
      async (verified) => {
        const pause = await closeGate(install.root)
        const record = await snapshot(install, verified)
        const rejected = await problem(participate(install.root, 'worker'))
        await problem(
          applySnapshot(install, record, pause, async () => {
            throw new Error('Interrupted')
          }),
        )
        const state = await journal(install.root)
        await rename(path.join(install.notebook, newName), path.join(snapshotDir(install, record.id), 'retired-0'))
        await writeJson(pausePath(install.root), { ...pause, owner: 2147483647 })
        await note(install.home, '.sky/config.jsonc', JSON.stringify({ timezone: 'Invalid/Timezone' }))
        const result = await runCommand(process.execPath, ['--no-env-file', rescueFile(install.root), '--service'], {
          env: { HOME: install.home },
        })
        assert({
          given: 'a dead updater, a partially moved file and an invalid installation config',
          should: 'refuse new workers and recover from the journal without the installed CLI',
          actual: [
            !!rejected,
            state?.step,
            result.success,
            result.stderr,
            await checkpoint(install),
            paused(install.root),
          ],
          expected: [true, 'verification', true, '', base, false],
        })
        assert({
          given: 'independent recovery',
          should: 'restore the exact prior bytes',
          actual: await contents(install.notebook, oldName),
          expected: body,
        })
      },
      undefined,
      tools.builds,
    )
  })
})

test('The supervisor boots the previous service after an unsuccessful startup', { timeout: 30000 }, async () => {
  await fixture(async (input) => {
    const { install, base } = input
    const { tools, plan, target } = await setup(input)
    const { home, notebook, code, root } = install
    // Use Sky's real startup handshake in fresh processes, without opening personal integrations.
    const service = `
      import { enterService, confirmService, failedService } from './service/upgrade.ts'
      import { hold } from './service/activity.ts'
      import { existsSync } from 'node:fs'
      import { gitText } from './lib/upgrade/git.ts'
      await enterService()
      if (await gitText(process.env.SKY_CODE_DIR, 'rev-parse','HEAD') === '${target}') await failedService()
      await confirmService()
      const release=hold('chat')
      while (!existsSync(process.env.HOME+'/done')) await new Promise(resolve=>setTimeout(resolve,50))
      release()
      setInterval(() => {}, 1000)
    `
    let child: ChildProcess | undefined
    let stopping = false
    let launches = 0
    const supervisor = async () => {
      const env = { PATH: process.env.PATH, HOME: home, SKY_DIR: notebook, SKY_CODE_DIR: code, SKY_SUPERVISED: '1' }
      const start = async (args: string[]) => {
        child = spawn(process.execPath, ['--no-env-file', ...args], {
          cwd: path.resolve(import.meta.dirname, '../..'),
          env,
          stdio: ['ignore', 'ignore', 'inherit'],
        })
        return (await once(child, 'exit'))[0]
      }
      while (!stopping) {
        if (paused(root) && (await start([rescueFile(root), '--service'])) !== 0) break
        if (stopping) break
        launches++
        if ((await start(['-e', service])) !== 3) break
      }
    }
    const running = supervisor()
    try {
      const start = performance.now()
      while (!(await participants(root)).some((p) => p.kind === 'service-work')) {
        if (performance.now() - start > 5_000) throw new Error('Service did not start.')
        await delay(40)
      }
      const busy = await problem(closeGate(root, true))
      assert({
        given: 'an active in-service assignment',
        should: 'defer an automatic switch without pausing other requests',
        actual: [busy.includes('assignments'), paused(root)],
        expected: [true, false],
      })
      await writeFile(path.join(home, 'done'), '')
      const error = await problem(manual(install, { action: 'apply', id: plan.id }, tools))
      assert({
        given: 'a service that drains normally but rejects the new build',
        should: 'boot and verify the prior build before reopening writes',
        actual: [
          error.includes('service could not start'),
          launches,
          (await participants(root)).map((p) => p.kind),
          await gitText(code, 'rev-parse', 'HEAD'),
          await checkpoint(install),
          await contents(notebook, oldName),
          paused(root),
        ],
        expected: [true, 3, ['service'], base, base, body, false],
      })
    } finally {
      stopping = true
      child?.kill()
      await running
    }
  })
})

test(
  'Gate selection enforces personal-ready unless automatic, autonomous, and headless',
  { timeout: 30000 },
  async () => {
    // 1. Non-headless host with mode: 'autonomous' still enforces personal-ready.
    await fixture(async (input) => {
      const { install } = input
      const { tools } = await setup(input)
      await setPolicy(install, { mode: 'autonomous', migrate: true })
      const seenGates: Array<CIGate | undefined> = []
      const seenCaches: Array<string | undefined> = []
      await tick(install, {
        ...schedulerTools,
        ...tools,
        time: { now: () => at('13:00'), idle: async () => null, started: async () => null },
        ci: async (_code, sha, options) => {
          seenGates.push(options?.gate)
          seenCaches.push(options?.cacheDir)
          return ciResult('passed', sha, options?.gate)
        },
      })
      const finalStatus = await status(install)
      assert({
        given: 'a non-headless installation configured with mode autonomous',
        should: 'check personal-ready with ci-cache and record gate and runUrl on updated',
        actual: [
          seenGates.length > 0 && seenGates.every((g) => g === 'personal-ready'),
          seenCaches.every((dir) => dir === ciCacheDir(install)),
          finalStatus.event?.phase,
          finalStatus.event?.gate,
          finalStatus.event?.runUrl,
        ],
        expected: [true, true, 'updated', 'personal-ready', RUN_URL],
      })
    })

    // 2. Headless host with mode: 'personal' still enforces personal-ready.
    await fixture(
      async (input) => {
        const { install } = input
        const { tools } = await setup(input)
        await setPolicy(install, { mode: 'personal', migrate: true })
        const seenGates: Array<CIGate | undefined> = []
        await tick(install, {
          ...schedulerTools,
          ...tools,
          time: {
            now: () => at('01:30'),
            idle: async () => 4 * 3_600_000,
            started: async () => new PlainDate('2030-01-01'),
          },
          ci: async (_code, sha, options) => {
            seenGates.push(options?.gate)
            return ciResult('passed', sha, options?.gate)
          },
        })
        assert({
          given: 'a headless installation configured with mode personal',
          should: 'enforce personal-ready rather than autonomous-ready',
          actual: [
            seenGates.length > 0 && seenGates.every((g) => g === 'personal-ready'),
            (await status(install)).event?.gate,
          ],
          expected: [true, 'personal-ready'],
        })
      },
      undefined,
      { headless: true },
    )
  },
)

test(
  'Headless autonomous mode uses autonomous-ready, records gate/runUrl, and manual apply escalates to personal-ready',
  { timeout: 30000 },
  async () => {
    await fixture(
      async (input) => {
        const { install, base } = input
        const { tools, target } = await setup(input)
        // Allow autonomous-ready to pass while personal-ready is still pending/failed.
        let personalStatus: CI = 'failed'
        let autoStatus: CI = 'pending'
        const gates: Array<CIGate | undefined> = []
        const makeScheduler = (minute: number): SchedulerTools => ({
          ...schedulerTools,
          ...tools,
          time: { now: () => at(`13:0${minute}`), idle: async () => null, started: async () => null },
          ci: async (_code, sha, options) => {
            gates.push(options?.gate)
            const gate = options?.gate ?? DEFAULT_CI_GATE
            return ciResult(gate === 'autonomous-ready' ? autoStatus : personalStatus, sha, gate)
          },
        })

        // Autonomous headless host: pending autonomous-ready defers with gate + runUrl.
        await setPolicy(install, { mode: 'autonomous', migrate: false })
        await tick(install, makeScheduler(0))
        const deferred = await status(install)

        // Failed autonomous-ready records failed event with gate + runUrl.
        autoStatus = 'failed'
        const failedError = await problem(tick(install, makeScheduler(1)))
        const failed = await status(install)

        // Write pending.json with an older gate, future retryAt, and waitingForCI=5 -> gate change must reset both!
        autoStatus = 'pending'
        await writeJson(path.join(install.state, 'pending.json'), {
          target,
          scope: 'app',
          gate: 'personal-ready',
          retryAt: at('15:00').epochMilliseconds,
          waitingForCI: 5,
        })
        await tick(install, makeScheduler(2))
        const afterGateReset = await readJson<{ gate?: CIGate; waitingForCI?: number; retryAt?: number }>(
          path.join(install.state, 'pending.json'),
        )

        // A manually reviewed plan still needs the full gate, independent of automatic permissions.
        const cachedPlanId = (await manual(install, { action: 'plan' }, tools))?.id

        // Manual execution (both rehearse and apply) MUST escalate to personal-ready (which fails here!).
        const manualTools: EngineTools = {
          ...tools,
          ci: async (_code, sha, options) => {
            const gate = options?.gate ?? DEFAULT_CI_GATE
            return ciResult(gate === 'autonomous-ready' ? 'passed' : personalStatus, sha, gate)
          },
        }
        const manualDenied = cachedPlanId
          ? await problem(manual(install, { action: 'apply', id: cachedPlanId }, manualTools))
          : ''
        const rehearseDenied = await problem(manual(install, { action: 'rehearse' }, manualTools))

        // Only the app should switch on autonomous-ready.
        autoStatus = 'passed'
        await tick(install, makeScheduler(3))
        const updated = await status(install)

        assert({
          given: 'a headless autonomous host with autonomous-ready passing and personal-ready failing',
          should:
            'defer/fail with gate+runUrl, reset pending backoff and waitingForCI on gate change, escalate manual apply/rehearse to personal-ready, and allow automatic headless install on autonomous-ready',
          actual: [
            deferred.event?.phase,
            deferred.event?.gate,
            deferred.event?.runUrl,
            failedError.includes('autonomous-ready'),
            failed.event?.phase,
            failed.event?.gate,
            failed.event?.runUrl,
            afterGateReset?.gate,
            afterGateReset?.waitingForCI,
            updated.event?.plan,
            !!cachedPlanId,
            manualDenied.includes('personal-ready'),
            rehearseDenied.includes('personal-ready'),
            gates.every((g) => g === 'autonomous-ready'),
            updated.event?.phase,
            updated.event?.gate,
            updated.event?.runUrl,
            await checkpoint(install),
            base !== target,
          ],
          expected: [
            'deferred',
            'autonomous-ready',
            RUN_URL,
            true,
            'failed',
            'autonomous-ready',
            RUN_URL,
            'autonomous-ready',
            1,
            undefined,
            true,
            true,
            true,
            true,
            'updated',
            'autonomous-ready',
            RUN_URL,
            base,
            true,
          ],
        })
      },
      undefined,
      { headless: true },
    )
  },
)

test('Mid-attempt policy drift aborts an autonomous-ready attempt before closeGate', { timeout: 30000 }, async () => {
  await fixture(
    async (input) => {
      const { install, base } = input
      const { tools } = await setup(input)
      await setPolicy(install, { mode: 'autonomous', migrate: true })
      const prepare = tools.builds.prepare
      tools.builds.prepare = async (candidate) => {
        await prepare(candidate)
        // Owner switches from autonomous to personal mid-rehearsal.
        await setPolicy(install, { mode: 'personal', migrate: true })
      }
      await tick(install, {
        ...schedulerTools,
        ...tools,
        time: { now: () => at('13:00'), idle: async () => null, started: async () => null },
      })
      assert({
        given: 'policy switches from autonomous to personal during headless rehearsal',
        should: 'defer before closing the gate and leave the live checkout untouched',
        actual: [
          (await status(install)).event?.phase,
          (await status(install)).event?.gate,
          await checkpoint(install),
          await gitText(install.code, 'rev-parse', 'HEAD'),
          paused(install.root),
        ],
        expected: ['deferred', 'autonomous-ready', base, base, false],
      })
    },
    undefined,
    { headless: true },
  )
})

test('status.report validates runUrl and includes gate and runUrl in history deduplication', async () => {
  await fixture(async ({ install, base }) => {
    await report(install, 'deferred', 'Waiting for CI.', base, undefined, {
      gate: 'autonomous-ready',
      runUrl: 'https://evil.example/skywrite/sky/actions/runs/1',
    })
    await report(install, 'deferred', 'Waiting for CI.', base, undefined, {
      gate: 'autonomous-ready',
      runUrl: 'https://github.com/skywrite/sky/actions/runs/1',
    })
    await report(install, 'deferred', 'Waiting for CI.', base, undefined, {
      gate: 'autonomous-ready',
      runUrl: 'https://github.com/skywrite/sky/actions/runs/1',
    })
    await report(install, 'deferred', 'Waiting for CI.', base, undefined, {
      gate: 'personal-ready',
      runUrl: 'https://github.com/skywrite/sky/actions/runs/1',
    })
    const entries = await history(install)
    assert({
      given: 'an invalid runUrl, two identical valid reports, and a gate change',
      should: 'strip untrusted runUrl, deduplicate identical events, and keep distinct gate/runUrl events',
      actual: [entries.length, entries.map((entry) => [entry.gate, entry.runUrl])],
      expected: [
        3,
        [
          ['personal-ready', 'https://github.com/skywrite/sky/actions/runs/1'],
          ['autonomous-ready', 'https://github.com/skywrite/sky/actions/runs/1'],
          ['autonomous-ready', undefined],
        ],
      ],
    })
  })
})
