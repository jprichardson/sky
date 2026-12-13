// This entry point is bundled into the machine's private upgrade directory BEFORE the
// switch. It must keep working with no checkout dependencies and a broken candidate CLI.
import { spawn, type ChildProcess } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { isProcessAlive } from '#lib/jobs/files.ts'
import { readPause } from './gate.ts'
import { report } from './status.ts'
import { journal, reconcile } from './transaction.ts'
import { reclaim } from './workspace.ts'

/** The launcher reaches this before loading the checkout or node_modules. A reboot
 * may have killed both the updater and its watcher. Restore independently so the
 * recovery process can still ask this launcher to boot the restored service. */
async function beforeBoot(root: string) {
  let rescue: ChildProcess | undefined
  for (;;) {
    const pause = await readPause(root)
    if (!pause) return
    if (!isProcessAlive(pause.owner)) {
      if (!rescue) {
        rescue = spawn(process.execPath, ['--no-env-file', import.meta.path], {
          cwd: root,
          detached: true,
          stdio: ['ignore', 'ignore', 'inherit'],
        })
        rescue.unref()
      } else if (rescue.exitCode !== null || rescue.signalCode !== null) {
        throw new Error(`Recovery needs attention. Check sky upgrade:status or run bun "${import.meta.path}".`)
      }
    } else if (pause.test) return
    await delay(200)
  }
}

if (import.meta.main) {
  const root = import.meta.dirname
  if (process.argv[2] === '--service') {
    await beforeBoot(root)
    process.exit(0)
  }
  const watch = process.argv[2] === '--watch'
  if (watch) {
    const id = process.argv[3]
    for (;;) {
      const pause = await readPause(root)
      if (!pause || pause.id !== id) process.exit(0)
      if (!isProcessAlive(pause.owner)) break
      await delay(500)
    }
  }
  const interrupted = await journal(root)
  if (await reconcile(root)) {
    if (interrupted && interrupted.install.root === root) {
      const complete = interrupted.step === 'committed'
      await report(
        interrupted.install,
        complete ? 'updated' : 'restored',
        complete
          ? 'Sky finished reopening the verified build after an interruption.'
          : 'Sky recovered the previous build and notebook after an interruption.',
      )
      // The next exclusive attempt also reclaims dead worktrees. Cleanup must
      // never conceal a successful recovery from the owner.
      await reclaim(interrupted.install).catch(() => {})
    }
    console.log('Sky reconciled the interrupted upgrade.')
  }
}
