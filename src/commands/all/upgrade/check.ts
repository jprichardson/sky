import {
  Command,
  type CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { CIError, DEFAULT_CI_GATE, formatCIError, selectGate, verifyCI, type CI, type CIGate } from '#lib/upgrade/ci.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { discover } from '#lib/upgrade/discovery.ts'
import { ciCacheDir } from '#lib/upgrade/engine.ts'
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
      const gate = DEFAULT_CI_GATE
      const automaticGate =
        settings.mode === 'off'
          ? null
          : selectGate({ automatic: true, mode: settings.mode, headless: install.headless })
      let ci: CI | null = null
      let ciGate: CIGate | null = null
      let ciRunUrl: string | null = null
      let ciReason: string | null = null
      if (paused(install.root)) check.blocked.push('An upgrade is in progress. Check sky upgrade:status.')
      if (active.some((item) => item.kind === 'service' && !item.supervised))
        check.blocked.push('Stop the manually started Sky service before upgrading.')
      if (active.some((item) => item.kind !== 'service')) check.blocked.push('Waiting for active Sky work to finish.')
      if (!check.blocked.length && check.target && (check.needsReview || check.buildHead !== check.target)) {
        ciGate = gate
        try {
          const verified = await verifyCI(install.code, check.target, { gate, cacheDir: ciCacheDir(install) })
          ci = verified.status
          ciGate = verified.gate
          ciRunUrl = verified.runUrl ?? null
          ciReason = verified.reason
          if (verified.status !== 'passed') check.blocked.push(formatCIError(verified))
        } catch (error) {
          if (error instanceof CIError) {
            ciGate = error.gate
            ciRunUrl = error.runUrl ?? null
            ciReason = error.message
          }
          check.blocked.push(error instanceof Error ? error.message : 'Could not verify CI for this build.')
        }
      }
      const result = { ...check, ci, ciGate, ciRunUrl, ciReason, policy: settings }
      const info = [
        `Installed build  ${result.buildHead ?? 'unavailable'}`,
        `Notebook         ${result.lastMigratedHead ?? 'no verified baseline'}`,
        `Target           ${result.target ?? 'unavailable'}`,
        `Behind ${result.behind ?? '?'}   Ahead ${result.ahead ?? '?'}`,
        `Automatic updates  ${settings.mode}${automaticGate ? ` (${automaticGate})` : ''}   Notebook migrations  ${settings.migrate ? 'on' : 'off'}`,
        ...(ci
          ? [`CI  ${ci} (${ciGate ?? gate})${ciRunUrl ? `  ${ciRunUrl}` : ''}`]
          : ciRunUrl
            ? [`CI run  ${ciRunUrl}`]
            : []),
        ...result.blocked,
      ]
      if (!result.blocked.length)
        info.push(
          !result.needsReview
            ? 'Notebook verified at the target build.'
            : settings.mode !== 'off' && !settings.migrate
              ? 'Automatic updates install Sky only. The notebook checkpoint stays unchanged.'
              : 'Review the changes with sky upgrade:plan.',
        )
      return { value: result, text: info.join('\n') }
    })
  }
}
