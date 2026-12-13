import { CommandResult, type CommandContext } from '#commands/mod.ts'
import type { UpgradePlan } from '#lib/upgrade/plan.ts'

export function planOutput(value: UpgradePlan | null, applied: boolean) {
  if (!value) return { value, text: 'Sky and this notebook are up to date.' }
  const { assessment, range, commits, edits, id } = value
  const lines = [
    `${range.lastMigratedHead ?? range.reviewFrom ?? 'Unverified notebook'} → ${range.target} (${commits} commits)`,
    `Plan  ${id}`,
    assessment.summary,
    ...assessment.dependencies,
    ...assessment.compatibility,
    ...assessment.verification,
    ...assessment.changes.map((rule) => {
      const scope = rule.within ? ` in ${rule.within}` : ''
      return `${rule.kind}  ${rule.from} → ${rule.to}${scope}  ${rule.evidence}`
    }),
    ...edits.map((edit) => (edit.from === edit.to ? `Edit  ${edit.to}` : `Move  ${edit.from} → ${edit.to}`)),
    ...assessment.decisions,
  ]
  if (applied) lines.push('Upgrade complete. The notebook and installed build were verified.')
  else if (!assessment.decisions.length)
    lines.push(`No changes applied. To approve this plan, run sky upgrade --execute --plan ${id}`)
  else lines.push('Owner review required. No changes applied.')
  return { value, text: lines.join('\n') }
}

export async function present(
  context: CommandContext,
  json: boolean,
  run: () => Promise<{ value: unknown; text: string }>,
) {
  try {
    const { value, text } = await run()
    context.output.log(json ? JSON.stringify(value) : text)
    return CommandResult.success(value)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not complete this upgrade operation.'
    if (json) context.output.log(JSON.stringify({ error: message }))
    return CommandResult.fail(message)
  }
}
