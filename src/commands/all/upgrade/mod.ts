import {
  Command,
  CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { manual } from '#lib/upgrade/engine.ts'
import { present, planOutput } from './_run.ts'

const params = {
  json: Flag.bool('Print machine-readable JSON', { default: false }),
  plan: Flag.string('Exact plan ID approved for execution'),
  execute: Flag.bool('Apply this plan after rehearsal', { default: false }),
}

export default class UpgradeTask extends Command {
  static override description: CommandDescription = {
    name: 'upgrade',
    description: 'Rehearse an upgrade or execute the reviewed plan',
    params,
  }

  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    if (args.execute && !args.plan)
      return CommandResult.fail('Run sky upgrade:plan, review its changes, then use sky upgrade --execute --plan <id>.')
    if (args.plan && !args.execute) return CommandResult.fail('Use sky upgrade:plan --id <id> to review a saved plan.')
    return present(context, args.json, async () => {
      const result = await manual(
        currentInstallation(),
        args.execute ? { action: 'apply', id: args.plan! } : { action: 'rehearse' },
      )
      return planOutput(result, args.execute)
    })
  }
}
