import {
  Command,
  type CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { verifyCI, type CI } from '#lib/upgrade/ci.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { discover } from '#lib/upgrade/discovery.ts'
import { participants, paused } from '#lib/upgrade/gate.ts'
import { policy } from '#lib/upgrade/state.ts'
import { present } from './_run.ts'

const params = {
  json: Flag.bool('Print machine-readable JSON', { default: false }),
}

export default class CheckTask extends Command {
  static override description: CommandDescription = {
    name: 'upgrade:check',
    description: 'Compare the installed build and notebook checkpoint with origin/main',
    params,
  }

  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    return present(context, args.json, async () => {
      const install = currentInstallation()
      const check = await discover(install)
      const settings = await policy(install)
      const active = await participants(install.root)
      let ci: CI | null = null
      if (paused(install.root)) check.blocked.push('An upgrade is in progress. Check sky upgrade:status.')
      if (active.some((item) => item.kind === 'service' && !item.supervised))
        check.blocked.push('Stop the manually started Sky service before upgrading.')
      if (active.some((item) => item.kind !== 'service')) check.blocked.push('Waiting for active Sky work to finish.')
      if (!check.blocked.length && check.target && (check.needsReview || check.buildHead !== check.target)) {
        try {
          ci = await verifyCI(install.code, check.target)
          if (ci !== 'passed')
            check.blocked.push(ci === 'pending' ? 'Waiting for this commit to pass CI.' : 'CI failed for this commit.')
        } catch (error) {
          check.blocked.push(error instanceof Error ? error.message : 'Could not verify CI for this build.')
        }
      }
      const result = { ...check, ci, policy: settings }
      const info = [
        `Installed build  ${result.buildHead ?? 'unavailable'}`,
        `Notebook         ${result.lastMigratedHead ?? 'no verified baseline'}`,
        `Target           ${result.target ?? 'unavailable'}`,
        `Behind ${result.behind ?? '?'}   Ahead ${result.ahead ?? '?'}`,
        `Automatic updates  ${settings.mode}   Notebook changes  ${settings.migrate ? 'allowed' : 'ask first'}`,
        ...(ci ? [`CI  ${ci}`] : []),
        ...result.blocked,
      ]
      if (!result.blocked.length)
        info.push(
          result.needsReview ? 'Review the changes with sky upgrade:plan.' : 'Notebook verified at the target build.',
        )
      return { value: result, text: info.join('\n') }
    })
  }
}
