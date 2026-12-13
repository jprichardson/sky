import {
  Command,
  type CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { status } from '#lib/upgrade/status.ts'
import { present } from './_run.ts'

const params = {
  json: Flag.bool('Print machine-readable JSON', { default: false }),
}

export default class StatusTask extends Command {
  static override description: CommandDescription = {
    name: 'upgrade:status',
    description: 'Show the updater’s progress, authorization and recovery state',
    params,
  }

  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    return present(context, args.json, async () => {
      const value = await status(currentInstallation())
      return { value, text: JSON.stringify(value, null, 2) }
    })
  }
}
