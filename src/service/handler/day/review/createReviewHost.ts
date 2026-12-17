import * as path from 'node:path'
import { getManifest } from '#commands/all/cli/_commandsManifest.ts'
import { findRecapFile } from '#commands/all/recap/lib/writeRecapFile.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import { CalendarStart } from '#lib/nbfs/calendarStart.ts'
import { getDarwinIdleMs, getDarwinWakeMs, isCommandAvailable, runCommand } from '#lib/sys/mod.ts'
import type * as ConfigModule from '#shared/config.ts'
import { loadSkyConfig } from '#shared/config/loader.ts'
import { exists } from '#shared/fs/mod.ts'
import { dayDir, fetchNow } from '#shared/nbfs/mod.ts'
import { Instant, instantNow, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import currentTimezoneIANA from '#universal/dates/timezones/currentTimezoneIANA.ts'
import { hold } from '../../../activity.ts'
import { ReviewIdle } from './idle.ts'
import { installedRecaps } from './recaps.ts'
import type { ReviewRuntime } from './types.ts'

export function createReviewRuntime(
  config: typeof ConfigModule,
  env: Record<string, string>,
): ReviewRuntime & { monitor(): void } {
  const run = async (command: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    const tasks = new CommandService(CommandContext.server(config, env))
    const result = await (signal ? tasks.withSignal(signal) : tasks).run(command, args)
    if (result.status !== 'success') throw new Error(result.message ?? `${command} did not finish.`)
  }
  const unavailableRecapSource = async (id: string) => {
    if (id === 'codex') {
      const codexDir = env.CODEX_HOME || path.join(config.DIR_HOME, '.codex')
      if (!(await exists(path.join(codexDir, 'sessions'))) && !(await exists(path.join(codexDir, 'archived_sessions'))))
        return 'No Codex sessions on this computer.'
    }
    if (id === 'claude-code' && !(await exists(path.join(config.DIR_HOME, '.claude', 'projects'))))
      return 'No Claude Code sessions on this computer.'
    if (id === 'github') {
      if (!(await isCommandAvailable('gh'))) return 'Install the GitHub CLI to read GitHub activity.'
      if (!(await runCommand('gh', ['auth', 'status'])).success)
        return 'Sign in with gh auth login to read GitHub activity.'
    }
  }
  const idle = new ReviewIdle(path.join(config.DIR_USER_DATA, 'state/day-review'), (startedAt) =>
    run('day:start', { day: startedAt.plainDateTime.plainDate, startedAt }),
  )
  const calendar = new CalendarStart(async (startedAt) => {
    const release = hold('starting the day')
    try {
      await run('day:start', {
        day: startedAt.plainDateTime.plainDate,
        startedAt,
        ifUnstarted: true,
        skipLocation: true,
      })
    } finally {
      release()
    }
  })
  let sampling = false
  const sample = async () => {
    if (sampling) return
    sampling = true
    try {
      if (config.HEADLESS) {
        await calendar.sample(new ZonedDateTime())
        return
      }
      // The clock is read first: readings the Mac slept between then make the idle timer look older, never newer.
      const now = Instant.from(instantNow()).epochMilliseconds
      const [idleMs, wokeAt, clock] = await Promise.all([
        getDarwinIdleMs(),
        getDarwinWakeMs(),
        fetchNow({ timeDir: config.DIR_TIME }).catch(() => null),
      ])
      const back = await idle.sample({
        now,
        idleMs,
        notebookDay: clock?.date ?? null,
        timezone: currentTimezoneIANA(),
        hours: loadSkyConfig().dayReview?.idleHours ?? 5,
        wokeAt,
      })
      // One line a morning: what the check measured, for the day a prompt is missed or unexpected.
      if (back) {
        const hours = (back.awayMs / 3_600_000).toFixed(1)
        console.log(
          `Day review: back after ${hours} hours away; ${back.offered ? `offering ${back.offered}` : 'no day to offer'}`,
        )
      }
    } catch (error) {
      console.warn(
        config.HEADLESS ? 'Could not start today. Retrying in 30 seconds.' : 'Day review idle check:',
        (error as Error).message,
      )
    } finally {
      sampling = false
    }
  }
  return {
    monitor() {
      void sample()
      setInterval(() => {
        void sample()
      }, 30_000).unref()
    },
    status: async () =>
      config.HEADLESS
        ? { pending: null, supported: false, startedDay: calendar.startedDay }
        : {
            ...(await idle.status()),
            ...(loadSkyConfig().dayReview?.idleHours === 0 ? { pending: null } : {}),
          },
    acknowledge: (day) => idle.acknowledge(day),
    startStatus: (day) => (config.HEADLESS ? Promise.resolve(null) : idle.startStatus(day)),
    startAgain: (day) => {
      if (config.HEADLESS)
        throw new Error('Headless Sky starts today automatically and retries failed starts every 30 seconds.')
      if (loadSkyConfig().dayReview?.idleHours === 0)
        throw new Error('Automatic day start is off. Use Start on the day page.')
      return idle.startAgain(day)
    },
    lastLeft: () => (config.HEADLESS ? Promise.resolve(null) : idle.lastLeft()),
    recaps: async (ymd) => {
      const day = new PlainDate(ymd)
      return Promise.all(
        installedRecaps(await getManifest()).map(async (recap) => ({
          ...recap,
          saved: Boolean(await findRecapFile(day, recap.id, config.DIR_TIME)),
        })),
      )
    },
    recap: async (id, ymd, options) => {
      const day = new PlainDate(ymd)
      const existing = await findRecapFile(day, id, config.DIR_TIME)
      if (existing && !options?.force) return 'Already saved.'
      const unavailable = await unavailableRecapSource(id)
      if (unavailable) {
        if (existing) throw new Error(unavailable)
        return unavailable
      }
      await run(`recap:${id}`, { day, noEditor: true })
      // A quiet day writes no file, and the row should say so rather than show missing with no reason.
      if (!(await findRecapFile(day, id, config.DIR_TIME))) return 'Nothing to recap for this day.'
    },
    summarize: async (ymd, signal, options) => {
      const day = new PlainDate(ymd)
      if (!options?.force && (await exists(path.join(config.DIR_TIME, dayDir(day), 'summary.md')))) return
      await run('summary:day', { day, open: false, ...(options?.force ? { force: true } : {}) }, signal)
    },
  }
}
