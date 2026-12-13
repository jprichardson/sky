import {
  Command,
  type CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { manualRollback } from '#lib/upgrade/engine.ts'
import { present } from './_run.ts'

const params = {
  json: Flag.bool('Print machine-readable JSON', { default: false }),
  execute: Flag.bool('Restore the verified snapshot or finish interrupted recovery', { default: false }),
}

export default class RollbackTask extends Command {
  static override description: CommandDescription = {
    name: 'upgrade:rollback',
    description: 'Check for conflicts or restore the previous Sky build and notebook together',
    params,
  }

  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    return present(context, args.json, async () => {
      const value = await manualRollback(currentInstallation(), args.execute)
      return {
        value,
        text: [
          JSON.stringify(value, null, 2),
          args.execute ? 'Recovery complete.' : 'No changes made. Use sky upgrade:rollback --execute to restore.',
        ].join('\n'),
      }
    })
  }
}
