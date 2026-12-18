import {
  Command,
  type CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { policy, setPolicy, validPolicy } from '#lib/upgrade/state.ts'
import { present } from './_run.ts'

const params = {
  json: Flag.bool('Print machine-readable JSON', { default: false }),
  mode: Flag.string('off, personal (overnight) or autonomous (every minute)'),
  migrate: Flag.bool('Enable model review and reversible notebook migrations during automatic updates', {
    default: false,
  }),
}

export default class SettingsTask extends Command {
  static override description: CommandDescription = {
    name: 'upgrade:settings',
    description: 'Inspect or authorize automatic updates for this installation',
    params,
  }

  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    return present(context, args.json, async () => {
      const install = currentInstallation()
      if (args.migrate && (!args.mode || args.mode === 'off'))
        throw new Error('Choose an automatic mode with --migrate.')
      if (args.mode) {
        const value = { mode: args.mode, migrate: args.migrate }
        if (!validPolicy(value)) throw new Error('Choose --mode off, personal or autonomous.')
        await setPolicy(install, value)
      }
      const value = await policy(install)
      return { value, text: JSON.stringify(value, null, 2) }
    })
  }
}
