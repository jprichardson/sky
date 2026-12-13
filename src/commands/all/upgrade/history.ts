import {
  Command,
  type CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { history } from '#lib/upgrade/status.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { present } from './_run.ts'

const params = {
  json: Flag.bool('Print machine-readable JSON', { default: false }),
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
        text:
          value
            .map((item) => `${Instant.fromEpochMilliseconds(item.at).toString()}  ${item.phase}  ${item.message}`)
            .join('\n') || 'No upgrades recorded.',
      }
    })
  }
}
