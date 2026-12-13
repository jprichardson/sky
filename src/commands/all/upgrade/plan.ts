import {
  Command,
  type CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { manual } from '#lib/upgrade/engine.ts'
import { readPlan } from '#lib/upgrade/plan.ts'
import { present, planOutput } from './_run.ts'

const params = {
  json: Flag.bool('Print machine-readable JSON', { default: false }),
  id: Flag.string('Inspect an existing plan without contacting Git or the model'),
  from: Flag.string('Include source changes since this Git SHA when first adopting the updater'),
}

export default class PlanTask extends Command {
  static override description: CommandDescription = {
    name: 'upgrade:plan',
    description: 'Review source changes and preview the exact notebook edits',
    params,
  }

  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    return present(context, args.json, async () => {
      const install = currentInstallation()
      if (args.id && args.from) throw new Error('Choose a saved --id or make a new plan with --from.')
      const result = args.id
        ? await readPlan(install, args.id)
        : await manual(install, { action: 'plan', from: args.from })
      return planOutput(result, false)
    })
  }
}
