import { setTimeout as delay } from 'node:timers/promises'
import { isProcessAlive } from '#lib/jobs/files.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { participate, paused, readPause, serviceReady } from '#lib/upgrade/gate.ts'
import { gitText } from '#lib/upgrade/git.ts'
import { exit } from '#shared/sys/mod.ts'
import { holding } from './activity.ts'
import { RELOAD_EXIT_CODE } from './reload.ts'

const install = currentInstallation()
const { root } = install
export const upgrading = () => paused(root)

/** A freshly launched process may have imported the old code just before a switch. Start
 * again after the pause so the new server and all its modules come from the same build. */
export async function enterService() {
  const pause = await readPause(root)
  if (pause && (!pause.test || !isProcessAlive(pause.owner))) {
    if (process.env.SKY_SUPERVISED !== '1') throw new Error('Check sky upgrade:status before starting the service.')
    while (upgrading() && isProcessAlive(pause.owner) && !(await readPause(root))?.test) await delay(250)
    exit(RELOAD_EXIT_CODE)
  }
  process.env.SKY_UPGRADE_ROOT = root
  await participate(root, 'service', process.env.SKY_SUPERVISED === '1')
  let checking = false
  let release: (() => void) | undefined
  setInterval(async () => {
    if (checking) return
    checking = true
    try {
      // Advertise in-process assignments to a standalone watcher as well. It can
      // defer without pausing HTTP for the duration of a long chat or import.
      const working = holding().some((label) => label !== 'web request')
      if (!working && release) {
        release()
        release = undefined
      }
      if (!upgrading()) {
        if (working && !release) release = await participate(root, 'service-work')
        return
      }
      if (holding().length) return
      const current = await readPause(root)
      if (current && !current.test && !holding().length) exit(RELOAD_EXIT_CODE)
    } catch (error) {
      // Admission can close between the fast check and the activity registration.
      // The in-memory holds remain authoritative for when this process may exit.
      if (!upgrading()) console.error('Could not register active Sky work.', error)
    } finally {
      checking = false
    }
  }, 250).unref()
}

export async function confirmService() {
  if (!upgrading()) return
  const head = await gitText(install.code, 'rev-parse', 'HEAD')
  await serviceReady(root, head)
  while (upgrading()) {
    const pause = await readPause(root)
    if (pause && (pause.test !== head || !isProcessAlive(pause.owner))) exit(RELOAD_EXIT_CODE)
    await delay(200)
  }
}

export async function failedService() {
  if (process.env.SKY_SUPERVISED !== '1') return
  const pause = await readPause(root)
  if (!pause?.test) return
  await serviceReady(root, pause.test, true)
  while (isProcessAlive(pause.owner) && (await readPause(root))?.test === pause.test) await delay(250)
  exit(RELOAD_EXIT_CODE)
}
