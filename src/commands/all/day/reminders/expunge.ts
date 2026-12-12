import { Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { expungeReminders, readReviewLastInputMs, type ReminderExpungeResult } from '#lib/nbfs/reminderExpunge.ts'
import { getDarwinIdleMs, getDarwinWakeMs } from '#lib/sys/mod.ts'
import { loadSkyConfig, remindersConfig } from '#shared/config/loader.ts'
import { fetchNow } from '#shared/nbfs/mod.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

const params = {
  force: Flag.bool('Bypass day-match, quiet-hour, idle, and 6-hour grace guards', { default: false }),
}

type Params = InferParams<typeof params>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'day:reminders:expunge': { params: Params; result: ReminderExpungeResult }
  }
}

export default class DayRemindersExpungeTask extends Command {
  static override description: CommandDescription = {
    name: 'day:reminders:expunge',
    description: 'Expunge stale ad-hoc reminders whose grace window has elapsed during active daytime hours.',
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<ReminderExpungeResult>> {
    const { config, output } = context
    const settings = remindersConfig(loadSkyConfig())
    const now = context.systemNow ?? new ZonedDateTime()

    const [clock, idleMs, wokeAt, lastInputMs] = await Promise.all([
      fetchNow({ timeDir: config.DIR_TIME, headless: config.HEADLESS, now }).catch(() => null),
      config.HEADLESS ? null : getDarwinIdleMs(),
      config.HEADLESS ? null : getDarwinWakeMs(),
      config.HEADLESS ? null : readReviewLastInputMs(config.DIR_USER_DATA),
    ])

    const result = await expungeReminders({
      config,
      now,
      autoRollover: settings.autoRollover,
      expireDays: settings.expireDays,
      notebookDay: clock?.plainDateTime.plainDate ?? null,
      idleMs,
      wokeAt,
      lastInputMs,
      force: args.force,
    })

    if (result.outcome === 'acted') {
      const noun = result.expunged.length === 1 ? 'reminder' : 'reminders'
      const summary = `Expunged ${result.expunged.length} ${noun}: ${result.expunged.join(', ')}`
      output.log(summary)
      return CommandResult.success(result, summary)
    }

    const detail = result.skippedReason ?? 'No reminders ready to expunge.'
    output.log(detail)
    return CommandResult.success(result, detail)
  }
}
