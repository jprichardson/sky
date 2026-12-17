import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { Command, CommandResult, dayArg } from '#commands/mod.ts'
import { expandTaskNotes, newTaskItem } from '#lib/nbfs/taskNotes.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import { exists } from '#shared/fs/mod.ts'
import ListDocument from '#shared/models/Markdown/ListDocument/mod.ts'
import { readDay, writeDay } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import extractDayItems from '../_extractDayItems.ts'

const params = { day: dayArg() }
type Params = InferParams<typeof params>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'day:reminders:update': { params: Params; result: undefined }
  }
}

export default class DayRemindersUpdateTask extends Command {
  static override description: CommandDescription = {
    name: 'day:reminders:update',
    description: 'Extract recurring reminders into day.',
    params,
  }

  async run({ context, args }: CommandArgs<Params>): Promise<CommandResult> {
    const { config, output } = context
    const plainDate = args.day ?? PlainDate.today()

    const remindersFile = config.FILE_REMINDERS as string
    if (!remindersFile) {
      return CommandResult.fail('FILE_REMINDERS not configured')
    }

    // Check if reminders file exists
    if (!(await exists(remindersFile))) {
      output.log('No reminders.md file found, skipping')
      return CommandResult.success()
    }

    const remindersMarkdown = await readTextFile(remindersFile)
    const remindersDoc = ListDocument.fromMarkdown(remindersMarkdown)

    // Match reminders against the requested day.
    const reminderItems = extractDayItems(remindersDoc, plainDate)

    if (reminderItems.length === 0) {
      output.log(`No reminders match ${plainDate.ymd}`)
      return CommandResult.success()
    }

    // Read the requested day's file.
    let dayObj = await readDay(plainDate, config.DIR_TIME)

    // Compare in the template's directory so a relative link and a saved reference still match on retry.
    const expanded = await expandTaskNotes(config, remindersFile, dayObj.toMarkdown())
    const existingReminders =
      ListDocument.fromMarkdown(expanded).lists.find((l) => l.title === 'Reminders')?.items ?? []
    const comparable = (item: string) => item.replace(/\n+/, '\n')
    const present = new Set(existingReminders.map(comparable))

    // Add each reminder (addReminderItem handles list creation)
    for (const item of reminderItems) {
      if (!present.has(comparable(item))) {
        dayObj = dayObj.addReminderItem(await newTaskItem(config, remindersFile, remindersMarkdown, item))
      }
    }

    await writeDay(dayObj, config.DIR_TIME)

    output.log(`Added ${reminderItems.length} reminders`)
    return CommandResult.success()
  }
}
