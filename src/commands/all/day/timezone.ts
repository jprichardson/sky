import type { CommandArgs, CommandDescription } from '#commands/lib/commands.d.ts'
import { Command, CommandResult } from '#commands/mod.ts'
import { ensureDay } from '#lib/nbfs/mod.ts'
import { readDay, writeDay } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

// we don't pass a date arg since the historical timezone
// is dependent upon location

export default class DayTimezoneTask extends Command {
  static override description: CommandDescription = {
    name: 'day:timezone',
    description: 'Set the timezone in the current day file.',
  }

  async run({ context, tasks }: CommandArgs): Promise<CommandResult> {
    const { output } = context
    const timeDir = context.config?.DIR_TIME
    const now = new PlainDate()

    // Today may have no day file yet
    await ensureDay(now, timeDir)
    let dayModel = await readDay(now, timeDir)

    const tzResult = await tasks.run('util:timezone')
    const tzIANA = tzResult.data?.iana
    if (!tzIANA) return CommandResult.fail('Unable to detect the current timezone.')

    dayModel = dayModel.setTimezone(tzIANA)

    await writeDay(dayModel, timeDir)

    output.log(`\n  Set timezone:\n`)
    output.log(`    IANA: ${tzIANA}\n`)

    return CommandResult.success()
  }
}
