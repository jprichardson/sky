import * as path from 'node:path'
import { Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { createDayFile } from '#lib/nbfs/createDayFile.ts'
import { planSections, type PlanBlock } from '#lib/nbfs/listBlocks.ts'
import { writePlanningChanges } from '#lib/nbfs/planningChanges.ts'
import { normalizeReminderKey, updateReminderState } from '#lib/nbfs/reminderState.ts'
import { dayStateDir, inlineTaskNotes, isTaskList, saveTaskNotes, type DayState } from '#lib/nbfs/taskNotes.ts'
import withDayWrite from '#lib/nbfs/withDayWrite.ts'
import withScheduleWrite from '#lib/nbfs/withScheduleWrite.ts'
import { hash, notebookFile, readOptional } from '#lib/outbox/files.ts'
import { walk } from '#shared/fs/mod.ts'
import { configured, FILE_DAY, layoutByPattern } from '#shared/nbfs/layout/mod.ts'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

const params = { execute: Flag.bool('Back up and migrate the files shown by the preview', { default: false }) }
type Params = InferParams<typeof params>
type Result = { files: number; items: number; sources: number; skipped: number; executed: boolean }

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'day:items:migrate-notes': { params: Params; result: Result }
  }
}

async function backupFile(config: DayState, file: string, content: string) {
  const relative = path.relative(config.DIR_BASE, file)
  await notebookFile(config.DIR_BASE, relative)
  const backup = path.join(dayStateDir(config), 'backups', hash(content), relative)
  await createDayFile(backup, content)
  if ((await readOptional(backup)) !== content)
    throw new Error(`Could not verify the backup of ${relative}. File unchanged.`)
}

export default class MigrateTaskNotes extends Command {
  static override description: CommandDescription = {
    name: 'day:items:migrate-notes',
    description: 'Preview moving inline task notes and chat sources from days and schedules to day state.',
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { config, output } = context
    const result: Result = { files: 0, items: 0, sources: 0, skipped: 0, executed: args.execute }
    const visit = async (file: string, scheduled: boolean) => {
      const before = await readOptional(file)
      if (!before) return
      const relative = path.relative(config.DIR_BASE, file)
      const changes: { title: string; row: PlanBlock; attached: NonNullable<ReturnType<typeof inlineTaskNotes>> }[] = []
      for (const { title, rows } of planSections(before)) {
        if (!(scheduled ? /^\d{4}-\d{2}-\d{2}$/.test(title) : isTaskList(title))) continue
        for (const row of rows) {
          const attached = inlineTaskNotes(row)
          if (attached === null) {
            result.skipped++
            output.log(
              `Skipped ${relative}:${before.slice(0, row.from).split('\n').length}. Check indentation or mixed task references.`,
            )
          } else if (attached) changes.push({ title, row, attached })
        }
      }
      if (!changes.length) return
      if (args.execute) {
        await backupFile(config, file, before)
        let after = before
        const reminderKeys = new Map<string, string>()
        for (const { title, row, attached } of changes.toReversed()) {
          const ref = await saveTaskNotes(config, file, before, row.raw, attached)
          if (!ref) throw new Error(`Missing note for ${relative}. File unchanged.`)
          const eol = row.block.includes('\r\n') ? '\r\n' : '\n'
          const block = attached.head + eol + attached.indent + ref
          after = after.slice(0, row.from) + block + after.slice(row.to)
          if (title === 'Reminders') reminderKeys.set(normalizeReminderKey(block), normalizeReminderKey(row.block))
        }
        const titles = (content: string) => planSections(content).map((s) => [s.title, s.rows.map((r) => r.raw)])
        if (JSON.stringify(titles(before)) !== JSON.stringify(titles(after)))
          throw new Error(`Task boundaries changed in ${relative}. File unchanged. Check list indentation.`)
        // Preserve expiry across the change of reminder key. Keep the old key for older copies and recovery.
        if (reminderKeys.size)
          await updateReminderState(config.DIR_STATE, ZonedDateTime.now().timezone, (state) => {
            let dirty = false
            for (const [next, old] of reminderKeys) {
              if (state.items[old] && !state.items[next]) {
                state.items[next] = state.items[old]
                dirty = true
              }
            }
            return { result: undefined, dirty }
          })
        await writePlanningChanges([{ file, before, after }])
      }
      result.files++
      result.items += changes.length
      result.sources += changes.filter(({ attached }) => attached.sourceChat).length
      output.log(`${relative} — ${changes.length}`)
    }
    const layout = layoutByPattern(config.NBFS_LAYOUT) ?? configured
    const maxDepth = layout.dayFile(PlainDate.today()).split(path.sep).length - 1
    for await (const { path: file, name } of walk(config.DIR_TIME, { includeDirs: false, maxDepth, exts: ['.md'] })) {
      if (name !== FILE_DAY) continue
      const relative = path.relative(config.DIR_TIME, file)
      const info = layout.parseTimePath(path.join('time', relative))
      if (info?.kind !== 'day' || relative !== layout.dayFile(info.date)) continue
      if (args.execute) await withDayWrite(config, info.date.ymd, () => visit(file, false))
      else await visit(file, false)
    }
    for (const file of new Set([config.FILE_SCHEDULE_PERSONAL, config.FILE_SCHEDULE_PROFESSIONAL])) {
      if (args.execute) await withScheduleWrite(config, () => visit(file, true))
      else await visit(file, true)
    }
    output.log(
      `${args.execute ? 'Migrated' : 'Preview'} — ${result.items} tasks in ${result.files} files, ${result.sources} chat sources, ${result.skipped} skipped.`,
    )
    if (!args.execute) output.log('No files changed. To migrate, run sky day:items:migrate-notes --execute')
    else if (result.files) output.log(`Originals saved under ${path.join(dayStateDir(config), 'backups')}`)
    return CommandResult.success(result)
  }
}
