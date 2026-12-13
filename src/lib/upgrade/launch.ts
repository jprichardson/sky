import { spawn } from 'node:child_process'
import * as path from 'node:path'
import { intervalMs, nextPoll } from './schedule.ts'
import { policy, type Installation } from './state.ts'

/** Supervise one independent updater at a time. A service restart cannot kill the
 * switch, and subsequent attempts always load the newly installed source. */
export function startScheduler(install: Installation, onError: (error: unknown) => void) {
  let running = false
  const launch = async () => {
    if (running) return
    running = true
    try {
      if (!(await nextPoll(install, await policy(install)))) return
      const child = spawn(process.execPath, ['--env-file=.env', 'run', 'lib/upgrade/tick.ts'], {
        cwd: path.join(install.code, 'src'),
        // The service owns this checkout and notebook. A config edit during
        // the night must not redirect its child to another installation.
        env: { ...process.env, SKY_CODE_DIR: install.code, SKY_DIR: install.notebook },
        stdio: 'ignore',
        detached: true,
      })
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error('Sky upgrade check failed. See sky upgrade:status.')),
        )
      })
    } catch (error) {
      onError(error)
    } finally {
      running = false
    }
  }
  void launch()
  const timer = setInterval(() => void launch(), intervalMs)
  return () => clearInterval(timer)
}
