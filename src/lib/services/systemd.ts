import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { DIR_CODE, DIR_USER_SERVICES } from '#config'
import { runCommand } from '#lib/sys/mod.ts'
import { exists } from '#shared/fs/mod.ts'
import type { ServiceStatus } from './types.ts'

const label = 'sky-service'
const unit = `${label}.service`
const unitPath = path.join(DIR_USER_SERVICES, unit)
export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload' | 'load' | 'unload'

/** The service manager runs the launcher directly, without a login shell. */
export function systemdUnit(codeDir: string, bun: string): string {
  const quote = (s: string) => JSON.stringify(s.replaceAll('%', '%%'))
  const launcher = path.join(codeDir, 'bin', 'sky-service')
  return `[Unit]
Description=Sky notebook service

[Service]
Environment=${quote(`SKY_BUN=${bun}`)}
ExecStart=${quote(launcher.replaceAll('$', '$$$$'))}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`
}

export async function installSystemdUnit() {
  await mkdir(DIR_USER_SERVICES, { recursive: true })
  try {
    await writeFile(unitPath, systemdUnit(DIR_CODE, process.execPath), { flag: 'wx' })
  } catch (error) {
    // An administrator may already have configured this unit.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  return unitPath
}

async function systemctl(...args: string[]) {
  const result = await runCommand('systemctl', ['--user', ...args])
  if (!result.success)
    throw new Error(
      `Could not manage ${unit}: ${result.stderr.trim() || 'systemctl failed'}. Check your systemd user session or run ${path.join(DIR_CODE, 'bin', 'sky-service')} in the foreground.`,
    )
  return result.stdout
}

export async function systemdStatus(): Promise<ServiceStatus> {
  const installed = await exists(unitPath)
  const text = installed ? await systemctl('show', unit, '--property=UnitFileState,ActiveState,MainPID') : ''
  const fields = Object.fromEntries(
    text
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  )
  return {
    label,
    installed,
    loaded: fields.UnitFileState === 'enabled' || fields.UnitFileState === 'enabled-runtime',
    running: fields.ActiveState === 'active',
    pid: fields.MainPID && fields.MainPID !== '0' ? fields.MainPID : '-',
    lastError: fields.ActiveState === 'failed',
  }
}

export async function manageSystemd(service: string, action: ServiceAction) {
  if (![label, unit, `local.${label}`].includes(service))
    throw new Error(`Unknown Sky service "${service}". Use ${label}.`)
  if (action === 'load') await installSystemdUnit()
  else if (!(await exists(unitPath)))
    throw new Error(`${unit} is missing. Run sky services sky-service --load to install it.`)
  if (action === 'load' || action === 'reload') await systemctl('daemon-reload')
  if (action === 'load') await systemctl('enable', '--now', unit)
  else if (action === 'unload') await systemctl('disable', '--now', unit)
  else await systemctl(action === 'reload' ? 'restart' : action, unit)
}
