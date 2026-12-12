import * as path from 'node:path'
import { Command, CommandResult, dayArg, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { missing, withProcessLock } from '#lib/jobs/files.ts'
import { startOfCalendarDay } from '#lib/nbfs/calendarStart.ts'
import { ensureDay, withDayWrite } from '#lib/nbfs/mod.ts'
import { rolloverReminders } from '#lib/nbfs/reminderRollover.ts'
import { loadStreaks, stampStreaksList } from '#lib/streaks/mod.ts'
import { loadSkyConfig, remindersConfig } from '#shared/config/loader.ts'
import { readDay, writeDay } from '#shared/nbfs/mod.ts'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

/**
 * Stamp active streaks when the day starts, including on a day prepared by a task move.
 */
async function reconcileStreaks(targetDay: PlainDate, timeDir: string, streaksDir: string) {
  const active = (await loadStreaks('active', streaksDir)).map((loaded) => loaded.streak)
  if (active.length === 0) return

  const dayModel = await readDay(targetDay, timeDir)
  const stamped = stampStreaksList(dayModel, active, targetDay)
  if (stamped !== dayModel) await writeDay(stamped, timeDir)
}

const params = {
  day: dayArg(),
  journal: Flag.bool('Create journal files for the day', { short: 'j', default: false }),
  tz: Flag.string('IANA timezone (e.g., America/New_York)', { optional: true }),
  startedAt: Flag.zonedDateTime('Effective start time for an unstarted day, with timezone', { optional: true }),
  ifUnstarted: Flag.bool('Run only if the day has never started', { optional: true }),
  skipLocation: Flag.bool('Skip setting location on the day', { default: false }),
}

type Params = InferParams<typeof params>
type StartArgs = Pick<Params, 'day' | 'journal' | 'tz' | 'skipLocation'> & Partial<Params>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    // Startup failures preserve the child command's data.
    'day:start': { params: Params; result: unknown }
  }
}

export default class DayStartTask extends Command {
  static override description: CommandDescription = {
    name: 'day:start',
    description: 'Run tasks for start of the day.',
    params,
  }

  async run(commandArgs: CommandArgs<StartArgs>): Promise<CommandResult> {
    const { tasks, args, context } = commandArgs
    const { config } = context
    const { journal, tz, day, skipLocation, ifUnstarted } = args
    const targetDate =
      day ??
      args.startedAt?.plainDateTime.plainDate ??
      (tz ? new PlainDate(ZonedDateTime.now().inTimeZone(tz).date) : new PlainDate())
    const startedAt =
      args.startedAt ??
      (config.HEADLESS ? startOfCalendarDay(targetDate.ymd, tz ?? context.systemNow.timezone) : undefined)
    if (startedAt && startedAt.date !== targetDate.ymd)
      return CommandResult.fail(`The effective start time must be on ${targetDate.ymd}.`)
    const preserveStart = Boolean(startedAt || ifUnstarted)

    // Serialize the whole startup across the CLI, the day and week pages, and the idle monitor.
    return withProcessLock(path.join(config.DIR_STATE, 'day-start', `${targetDate.ymd}.lock`), async () => {
      if (preserveStart) {
        const existing = await readDay(targetDate, config.DIR_TIME).catch((error: unknown) => {
          if (!missing(error)) throw error
          return undefined
        })
        if (existing?.started) return CommandResult.success()
      }

      // Wake the heartbeat in case it's sleeping (best-effort)
      fetch(`http://localhost:${config.PORT_SERVER}/heartbeat/wake`, { method: 'POST' }).catch(() => {})

      // Yesterday's meetings, checked before today starts: amending is cheapest now
      await tasks.run('day:meeting:check', { day: targetDate.addDays(-1) })

      await ensureDay(targetDate, config.DIR_TIME)

      // Wait for every startup writer before returning, including when one fails.
      const startResults = await Promise.allSettled(
        config.DAY_START_COMMANDS.map((cmd) => tasks.run(cmd, { day: targetDate })),
      )
      for (const result of startResults) {
        if (result.status === 'rejected') {
          return CommandResult.error(result.reason instanceof Error ? result.reason : String(result.reason))
        }
        if (!result.value.ok) return result.value
      }

      // Take the normal day write lock only around the stamp and streak update.
      const started = await withDayWrite(config, targetDate.ymd, async () => {
        const doc = await readDay(targetDate, config.DIR_TIME)
        if (preserveStart && doc.started) return false
        const when = startedAt ?? (tz ? ZonedDateTime.now().inTimeZone(tz) : undefined)
        await writeDay(when ? doc.setStarted(when).setTimezone(when.timezone) : doc.setStarted(), config.DIR_TIME)
        try {
          await reconcileStreaks(targetDate, config.DIR_TIME, config.DIR_STREAKS)
        } catch (err) {
          console.warn(`  [day:start] streaks: ${(err as Error).message}`)
        }
        return true
      })
      if (!started) return CommandResult.success()

      // Roll unfinished reminders forward and expire stale ones (best-effort, owns its own day locks).
      try {
        const settings = remindersConfig(loadSkyConfig())
        await rolloverReminders({
          config,
          targetDay: targetDate,
          autoRollover: settings.autoRollover,
          expireDays: settings.expireDays,
        })
      } catch (err) {
        console.warn(`  [day:start] reminders: ${(err as Error).message}`)
      }

      // Set location on day document
      if (tasks && !skipLocation && !config.HEADLESS) {
        await tasks.run('day:location', { day: targetDate }).catch(() => {})
      }

      // The effective start already supplies the zone in which it occurred.
      if (!tz && !startedAt) {
        await tasks.run('day:timezone').catch(() => {})
      }

      // Create journal files if requested
      if (journal && tasks) {
        const journalResult = await tasks.run('journal:new', { all: true })
        if (!journalResult.ok) return journalResult
      }

      return CommandResult.success()
    })
  }
}
