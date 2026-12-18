import { access, lstat, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import * as path from 'node:path'
import type { agentRoots } from '#config'
import { getCommandPath, runCommand } from '#lib/sys/command.ts'
import type { AgentIdentity } from '#shared/config/types.ts'
import { portraitPath, readPortrait } from './portrait.ts'
import type { AgentAction } from './types.ts'

export type Roots = ReturnType<typeof agentRoots>
export interface Operation {
  action: AgentAction
  roots: Roots
  port: number
  timezone: string
  agent: AgentIdentity
}

export async function findSmolvm() {
  const file = (await getCommandPath('smolvm')) || path.join(homedir(), '.local/bin/smolvm')
  if (!path.isAbsolute(file)) return null
  return access(file, 1).then(
    () => file,
    () => null,
  )
}

export async function checkFolder(dir: string) {
  if (!(await lstat(dir)).isDirectory())
    throw new Error('An agent folder is no longer a regular directory. Restore the original folder before starting.')
}

/** Only the two private subdirectories may reach virtiofs. Never follow a replaced agent folder. */
export async function mountPaths(roots: Roots) {
  return Promise.all(
    [roots.DIR_BASE, roots.DIR_USER_DATA].map(async (dir) => {
      await checkFolder(path.dirname(dir))
      await checkFolder(dir)
      const resolved = await realpath(dir)
      if (resolved.includes(':')) throw new Error('SmolVM cannot mount an agent folder with a colon in its path.')
      return resolved
    }),
  )
}

export const guestPort = 18332
export const vmName = 'sky-agent'
export const stateDir = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'vm')
export const stageFile = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'stage.json')

export function createArgs(port: number, [notebook, data]: string[]) {
  return [
    'create',
    '--name',
    vmName,
    '--image',
    'ubuntu:24.04',
    '--cpus',
    '2',
    '--mem',
    '4096',
    '--storage',
    '24',
    '--overlay',
    '8',
    '--net-backend',
    'virtio-net',
    '--block-private',
    '--no-workspace',
    '--volume',
    notebook + ':/home/sky/Sky:rw',
    '--volume',
    data + ':/home/sky/Sky-Data:rw',
    '--port',
    port + ':' + guestPort,
    '--',
    '/bin/sh',
    '-c',
    'if [ -x /usr/local/bin/sky-boot ]; then exec /usr/local/bin/sky-boot; else exec sleep infinity; fi',
  ]
}

export interface MachineInfo {
  credentials?: unknown[]
  name: string
  state: string
  port_mappings: { host: number; guest: number }[]
  shared_folders: { host: string; guest: string; mode: string }[]
}

export function checkMachine(current: MachineInfo, port: number, mounts: string[]) {
  const ports = current.port_mappings
  if (ports.length !== 1 || ports[0]?.host !== port || ports[0]?.guest !== guestPort)
    throw new Error('The saved machine has different port mappings. Restore its original port before starting.')
  const shares = current.shared_folders
  if (
    shares.length !== 2 ||
    !['/home/sky/Sky', '/home/sky/Sky-Data'].every((guest, i) =>
      shares.some((f) => f.guest === guest && f.host === mounts[i] && f.mode === 'rw'),
    )
  )
    throw new Error('The workspace folders have changed. Restore the original agent folders before starting.')
}

export function machine(binary: string, roots: Roots) {
  const command = async (args: string[], timeout = 30_000) => {
    const result = await runCommand(binary, ['--state-dir', stateDir(roots), 'machine', ...args], {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    })
    if (!result.success) {
      const detail = (result.stderr.trim() || result.stdout.trim())
        .split('\n')
        .filter(Boolean)
        .slice(-3)
        .join(' ')
        .slice(-450)
      throw new Error(detail || 'SmolVM did not finish. Check available disk space and retry.')
    }
    return result.stdout
  }
  return {
    command,
    async inspect() {
      await checkFolder(stateDir(roots))
      const machines: MachineInfo[] = JSON.parse(await command(['ls', '--json']))
      return machines.find((x) => x.name === vmName)
    },
    async install(step: string, timezone: string, agent?: AgentIdentity) {
      const script = await readFile(new URL('./guest.sh', import.meta.url), 'utf8')
      const args = [
        'exec',
        '--name',
        vmName,
        '--timeout',
        '18m',
        '--',
        '/bin/bash',
        '-euc',
        script,
        'sky-setup',
        step,
        timezone,
      ]
      if (agent) {
        // Pass data as an argument, never as part of the shell program or a new mount.
        args.push(JSON.stringify({ name: agent.name, role: agent.role }))
        if (await readPortrait(roots.DIR_SKY_LOCAL)) {
          await command([
            'cp',
            '--mode',
            '644',
            portraitPath(roots.DIR_SKY_LOCAL),
            vmName + ':/home/sky/.sky/portrait.png',
          ])
        }
      }
      await command(args, 1_100_000)
    },
  }
}

export async function health(port: number) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/health', {
      signal: AbortSignal.timeout(2500),
      redirect: 'error',
    })
    const result = (await response.json()) as { status?: string }
    if (response.ok && result.status === 'healthy') return 'running'
    if (response.status === 503 && result.status === 'degraded') return 'degraded'
  } catch {
    // The forwarded port comes up before the service.
  }
  return null
}
