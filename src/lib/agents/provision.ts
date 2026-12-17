import { mkdir } from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import {
  checkFolder,
  createArgs,
  findSmolvm,
  checkMachine,
  health,
  machine,
  mountPaths,
  stageFile,
  stateDir,
  vmName,
  type Operation,
} from './runtime.ts'

const steps = [
  ['system', 'Installing Linux tools'],
  ['sky', 'Installing Sky and Bun'],
  ['browser', 'Installing headless Chromium'],
  ['service', 'Configuring service supervision'],
] as const

/** Long downloads continue through host service restarts. Resume at the first unfinished step. */
export default async function provision(
  { roots, action, port, timezone, agent }: Operation,
  runtime = { findSmolvm, machine, health },
) {
  const binary = await runtime.findSmolvm()
  if (!binary) throw new Error('Install SmolVM on the host, then retry.')
  const stage = (message: string) => writeJson(stageFile(roots), message)
  await checkFolder(path.dirname(roots.DIR_SKY_LOCAL))
  await checkFolder(roots.DIR_SKY_LOCAL)
  await mkdir(stateDir(roots), { recursive: true, mode: 0o700 })
  await checkFolder(stateDir(roots))
  const vm = runtime.machine(binary, roots)
  await stage(action === 'stop' ? 'Stopping the virtual machine' : 'Checking the workspace')
  const current = await vm.inspect()
  if (action === 'stop') {
    if (current && current.state !== 'stopped') await vm.command(['stop', '--name', vmName], 90_000)
    return
  }
  const mounts = await mountPaths(roots)
  const marker = path.join(roots.DIR_SKY_LOCAL, 'install.json')
  let installed = (await readJson<number>(marker)) ?? 0
  if (!current) {
    if (installed)
      throw new Error('The virtual machine is missing. Restore its local runtime to reconnect the notebook.')
    await stage('Creating the virtual machine')
    await vm.command(createArgs(port, mounts), 120_000)
  } else checkMachine(current, port, mounts)
  if (current?.state !== 'running') {
    await stage('Starting Ubuntu')
    await vm.command(['start', '--name', vmName], 240_000)
  }
  const firstBoot = installed < steps.length
  while (installed < steps.length) {
    const [step, label] = steps[installed]!
    await stage(label)
    await vm.install(step, timezone)
    installed++
    if (installed < steps.length) await writeJson(marker, installed)
  }
  // Run outside the numbered install steps so previously provisioned machines get an identity too.
  await stage('Setting up the agent profile')
  await vm.install('identity', timezone, agent)
  await stage('Waiting for Sky to answer')
  if (firstBoot) {
    // A stopped VM launches the installed supervisor automatically. The initial installation runs
    // inside an already-booted machine, so it needs an explicit launch before setup can be complete.
    await vm.command([
      'exec',
      '--name',
      vmName,
      '--detach',
      '--',
      '/bin/sh',
      '-c',
      'if ! kill -0 "$(cat /run/sky-agent.pid 2>/dev/null)" 2>/dev/null; then exec /usr/local/bin/sky-boot; fi',
    ])
    await writeJson(marker, installed)
  }
  for (let i = 0; i < 60; i++) {
    if (await runtime.health(port)) return
    await delay(1000)
  }
  throw new Error(
    'The VM started, but Sky did not answer. Stop and start it again, or check /var/log/sky/service.log in the guest.',
  )
}
