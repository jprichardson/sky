import {
  Command,
  CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { startScheduler } from '#lib/upgrade/launch.ts'
import { tick } from '#lib/upgrade/schedule.ts'
import { policy } from '#lib/upgrade/state.ts'
import { status } from '#lib/upgrade/status.ts'

const params = {
  once: Flag.bool('Run one scheduled check if due, then exit', { default: false }),
}

export default class WatchTask extends Command {
  static override description: CommandDescription = {
    name: 'upgrade:watch',
    description: 'Run the automatic update scheduler without the Sky service',
    params,
  }
  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    const install = currentInstallation()
    if ((await policy(install)).mode === 'off')
      return CommandResult.fail('Automatic updates are off. Choose a mode with sky upgrade:settings.')
    if (args.once) {
      await tick(install)
      const result = await status(install)
      context.output.log(JSON.stringify(result))
      return CommandResult.success(result)
    }
    await new Promise<void>((resolve) => {
      const stop = startScheduler(install, (error) => context.output.error(String(error)))
      const finish = () => {
        stop()
        resolve()
      }
      process.once('SIGINT', finish)
      process.once('SIGTERM', finish)
    })
    return CommandResult.success()
  }
}
