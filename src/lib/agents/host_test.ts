import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { createAgentsHost } from './host.ts'
import provision from './provision.ts'
import { guestPort, vmName, type MachineInfo, type Operation } from './runtime.ts'
import { pressRelations } from './types.ts'

async function fixture() {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-agents-test-')))
  const local = path.join(dir, 'runtime')
  const config = {
    DIR_SKY_LOCAL: local,
    TIMEZONE: 'UTC',
    agentRoots: (key: string) => ({
      DIR_BASE: path.join(dir, 'notes', 'agents', key),
      DIR_USER_DATA: path.join(dir, 'data', 'agents', key),
      DIR_SKY_LOCAL: path.join(local, 'agents', key),
    }),
  }
  const operations: Operation[] = []
  const runtime = {
    findSmolvm: async () => '/mock/smolvm',
    lifecycle: () => ({
      status: async () => null,
      start: async (input: Operation) => {
        operations.push(input)
        return { status: 'running' as const, id: 'test', input, owner: 1 }
      },
      wait: async () => {},
    }),
    machine: () => ({ inspect: async () => undefined, command: async () => '', install: async () => {} }),
    health: async () => null,
  }
  return {
    config,
    operations,
    runtime,
    host: createAgentsHost(config, runtime),
    close: () => rm(dir, { recursive: true, force: true }),
  }
}

async function failure(run: () => Promise<unknown>) {
  try {
    await run()
    return ''
  } catch (error) {
    return String(error)
  }
}

test('one private notebook per agent with a durable start and stop target', async () => {
  const { host, operations, config, runtime, close } = await fixture()
  try {
    const brief = { ...pressRelations, name: 'Press Desk' }
    const results = await Promise.allSettled([host.create(brief), host.create({ ...brief, name: 'press-desk' })])
    const roots = config.agentRoots('press-desk')
    const profile = await readFile(path.join(roots.DIR_BASE, 'me/about.md'), 'utf8')
    const reopened = createAgentsHost(config, runtime)
    const report = await reopened.list()
    await reopened.control('press-desk', 'stop')
    assert({
      given: 'concurrent creation requests, a new host process and a stop request',
      should: 'reserve the normalized name once, initialize a Markdown profile and reuse the same port',
      actual: [
        results.filter((x) => x.status === 'fulfilled').length,
        operations.map((x) => x.action),
        operations[0]?.roots,
        operations[0]?.agent,
        operations[0]?.port === operations[1]?.port,
        [brief.personality, brief.success, brief.responsibilities].every((s) => profile.includes(s)),
        report.agents.map((a) => [a.role, a.timezone]),
        await readdir(roots.DIR_USER_DATA),
      ],
      expected: [
        1,
        ['start', 'stop'],
        roots,
        { name: report.agents[0]?.name, role: brief.role },
        true,
        true,
        [[brief.role, 'UTC']],
        [],
      ],
    })
  } finally {
    await close()
  }
})

test('agent portraits come only from the host registration', async () => {
  const { host, config, close } = await fixture()
  try {
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const other = await host.create({ ...pressRelations, name: 'Studio' })
    const roots = config.agentRoots(key)
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    )
    const photo = path.join(roots.DIR_SKY_LOCAL, 'portrait.png')
    await writeFile(path.join(roots.DIR_USER_DATA, 'portrait.png'), image)
    const before = await host.portrait(key)
    await writeFile(photo, 'not an image')
    const invalid = await host.portrait(key)
    await writeFile(photo, image)
    await symlink(photo, path.join(config.agentRoots(other.key).DIR_SKY_LOCAL, 'portrait.png'))
    const report = await host.list()
    assert({
      given: 'a guest file, invalid bytes, a local portrait and another registration with a symlink',
      should: 'serve only the registered PNG without following links or accepting paths',
      actual: [
        before,
        invalid,
        (await host.portrait(key))?.equals(image),
        await host.portrait(other.key),
        await host.portrait('../atlas'),
        report.agents.filter((a) => a.portraitVersion !== undefined).map((a) => a.key),
      ],
      expected: [null, null, true, null, null, [key]],
    })
  } finally {
    await close()
  }
})

test('agent creation never adopts existing files or follows a linked folder', async () => {
  const { config, host, operations, close } = await fixture()
  try {
    const roots = config.agentRoots('studio')
    await mkdir(roots.DIR_BASE, { recursive: true })
    const note = path.join(roots.DIR_BASE, 'a.md')
    await writeFile(note, 'Keep this')
    const occupied = await failure(() => host.create({ ...pressRelations, name: 'Studio' }))
    const data = config.agentRoots('desk').DIR_USER_DATA
    await mkdir(path.dirname(path.dirname(data)), { recursive: true })
    await symlink(roots.DIR_BASE, path.dirname(data))
    const linked = await failure(() => host.create({ ...pressRelations, name: 'Desk' }))
    const escape = await failure(() => host.control('../studio', 'start'))
    assert({
      given: 'an existing notebook, a linked data parent and an invalid control request',
      should: 'leave all existing data alone and launch no jobs',
      actual: [
        !!occupied,
        !!linked,
        !!escape,
        operations.length,
        await readFile(note, 'utf8'),
        await readdir(roots.DIR_BASE),
      ],
      expected: [true, true, true, 0, 'Keep this', ['a.md']],
    })
  } finally {
    await close()
  }
})

test('provisioning limits mounts to the two folders, resumes interrupted installs and checks saved mappings', async () => {
  const { host, runtime, operations, close } = await fixture()
  try {
    await host.create({ ...pressRelations, name: 'Atlas' })
    const op = operations[0]!
    const { DIR_BASE, DIR_USER_DATA } = op.roots
    const commands: string[][] = [],
      steps: string[] = []
    const identities: Operation['agent'][] = []
    const shared_folders = [
      { host: DIR_BASE, guest: '/home/sky/Sky', mode: 'rw' },
      { host: DIR_USER_DATA, guest: '/home/sky/Sky-Data', mode: 'rw' },
    ]
    let current: MachineInfo | undefined
    let interrupt = true
    const vm = {
      inspect: async () => current,
      command: async (args: string[]) => {
        commands.push(args)
        if (args[0] === 'start')
          current = {
            name: vmName,
            state: 'running',
            shared_folders,
            port_mappings: [{ host: op.port, guest: guestPort }],
          }
        return ''
      },
      install: async (step: string, _timezone: string, agent?: Operation['agent']) => {
        steps.push(step)
        if (step === 'identity' && agent) identities.push(agent)
        if (step === 'browser' && interrupt) {
          interrupt = false
          throw new Error('Download interrupted')
        }
      },
    }
    const runner = { ...runtime, machine: () => vm, health: async () => 'running' as const }
    const problem = await failure(() => provision(op, runner))
    await provision(op, runner)
    const updated = { ...op.agent, role: 'Research' }
    await provision({ ...op, agent: updated }, runner)
    const create = commands[0]!
    shared_folders.push({ host: '/unexpected', guest: '/extra', mode: 'rw' })
    const unsafe = await failure(() => provision(op, runner))
    assert({
      given: 'a failed download, retry, later start and an unexpected third share',
      should: 'resume setup, refresh the identity without reinstalling Sky and refuse the altered machine',
      actual: [
        problem.includes('interrupted'),
        steps,
        identities,
        commands.map((c) => c[0]),
        create.filter((_, i) => create[i - 1] === '--volume'),
        create.includes('--block-private'),
        create.includes('--no-workspace'),
        create.includes('--ssh-agent'),
        unsafe.includes('folders have changed'),
      ],
      expected: [
        true,
        ['system', 'sky', 'browser', 'browser', 'service', 'identity', 'identity'],
        [op.agent, updated],
        ['create', 'start', 'exec'],
        [DIR_BASE + ':/home/sky/Sky:rw', DIR_USER_DATA + ':/home/sky/Sky-Data:rw'],
        true,
        true,
        false,
        true,
      ],
    })
  } finally {
    await close()
  }
})
