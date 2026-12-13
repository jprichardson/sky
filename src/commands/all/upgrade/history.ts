import {
  Command,
  type CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { validRunUrl } from '#lib/upgrade/ci.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { history, type UpdateEvent } from '#lib/upgrade/status.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { present } from './_run.ts'

const params = {
  json: Flag.bool('Print machine-readable JSON', { default: false }),
}

function formatEntry(item: UpdateEvent): string {
  const parts = [Instant.fromEpochMilliseconds(item.at).toString(), item.phase]
  if (item.gate) parts.push(`[${item.gate}]`)
  parts.push(item.message)
  const runUrl = validRunUrl(item.runUrl)
  if (runUrl && !item.message.includes(runUrl)) parts.push(runUrl)
  return parts.join('  ')
}

export default class HistoryTask extends Command {
  static override description: CommandDescription = {
    name: 'upgrade:history',
    description: 'List recent upgrade results, newest first',
    params,
  }

  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    return present(context, args.json, async () => {
      const value = await history(currentInstallation())
      return {
        value,
        text: value.map(formatEntry).join('\n') || 'No upgrades recorded.',
      }
    })
  }
}
