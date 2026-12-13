import { existsSync } from 'node:fs'
import * as path from 'node:path'
import type { CommandsManifest } from '#commands/all/cli/_commandsManifest.ts'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { build, verifyRecords } from './build.ts'
import { verifyCI } from './ci.ts'
import { discover, pinned, recheck } from './discovery.ts'
import { Busy, closeGate, drain, participants, readPause } from './gate.ts'
import { fingerprint, scan } from './notebook.ts'
import { buildTools, createPlan, readPlan, rehearse, type Rehearsal, type UpgradePlan } from './plan.ts'
import type { Reviewer } from './review.ts'
import { prepareRescue, rescueFile, watchUpgrade } from './safety.ts'
import { snapshot } from './snapshot.ts'
import { policy, type Installation } from './state.ts'
import { exclusive, type Report } from './status.ts'
import { applySnapshot, reconcile, rollback } from './transaction.ts'

export interface EngineTools {
  ci: typeof verifyCI
  builds: typeof buildTools
  model?: Reviewer
}

export const production: EngineTools = { ci: verifyCI, builds: buildTools }

export class Deferred extends Error {}
export class WaitingForCI extends Deferred {}

export async function green(install: Installation, target: string, tools: EngineTools, signal?: AbortSignal) {
  const result = await tools.ci(install.code, target, signal)
  if (result === 'pending') throw new WaitingForCI(`Waiting for ${target.slice(0, 8)} to pass CI.`)
  if (result !== 'passed')
    throw new Error(`CI failed for ${target.slice(0, 8)}. The installed version was left in place.`)
}

export interface Attempt {
  automatic: boolean
  signal?: AbortSignal
  /** Also called inside the write barrier immediately before the first live operation. */
  authorize: () => Promise<void>
}

async function verifyLive(install: Installation, verified: Rehearsal, tools: EngineTools) {
  const live = build(install, install.code, path.join(verified.scratch, 'live'), install.notebook)
  await tools.builds.smoke(live)
  const records = await tools.builds.probe(live)
  await verifyRecords(install.notebook, verified.records, records, [])
  if (fingerprint(await scan(install.notebook)) !== verified.plan.after)
    throw new Error('The live notebook differs from the verified copy.')
  // Reuse only the core commands from the isolated scan. User extensions are discovered
  // by the normal manifest builder on the next invocation when there is local configuration.
  const home = path.join(install.home, '.sky')
  if (existsSync(path.join(home, 'config.jsonc')) || existsSync(path.join(home, 'extensions'))) return
  const manifest = await readJson<CommandsManifest>(path.join(live.home, '.sky', 'sky.commands.json'))
  if (manifest) await writeJson(path.join(home, 'sky.commands.json'), manifest, 2)
}

export async function execute(
  install: Installation,
  plan: UpgradePlan,
  attempt: Attempt,
  tell: Report,
  tools = production,
) {
  const {
    range: { target },
    id,
  } = plan
  const { root } = install
  const { signal, automatic } = attempt
  const authorize = async () => {
    signal?.throwIfAborted()
    await attempt.authorize()
    if (automatic) {
      const settings = await policy(install)
      if (settings.mode === 'off' || (plan.edits.length && !settings.migrate))
        throw new Deferred('Notebook changes need owner authorization.')
    }
  }
  await authorize()
  await tell('checking', 'Checking the candidate build in GitHub Actions.', target, id)
  await green(install, target, tools, signal)
  await tell('rehearsing', 'Checking the candidate against a private notebook copy.', target, id)
  return rehearse(
    install,
    plan,
    async (verified) => {
      await authorize()
      if (automatic && (await participants(root)).some((p) => p.kind !== 'service')) throw new Busy()
      await prepareRescue(root)
      await green(install, target, tools, signal)
      await authorize()
      await tell('draining', 'Waiting for active work to finish.', target, id)
      const pause = await closeGate(root, automatic)
      try {
        await watchUpgrade(root, pause)
        await drain(root, automatic ? 15_000 : 120_000, signal)
        await authorize()
        await recheck(install, plan.range)
        const record = await snapshot(
          install,
          verified,
          async () => {
            await recheck(install, plan.range)
            await authorize()
          },
          signal,
        )
        await authorize()
        await tell('applying', 'Applying the rehearsed changes.', target, id)
        await applySnapshot(install, record, pause, async () => {
          await tell('verifying', 'Verifying the notebook, CLI and service.', target, id)
          await verifyLive(install, verified, tools)
        })
      } catch (error) {
        let outcome
        try {
          outcome = await reconcile(root, true)
        } catch (recovery) {
          throw new Error(
            `Upgrade stopped. ${String(recovery)} Writes remain paused. Inspect sky upgrade:status and run bun "${rescueFile(root)}" to retry recovery.`,
          )
        }
        if (outcome === 'restored') {
          const reason = error instanceof Error ? error.message : 'Live verification failed.'
          throw new Error(`${reason} Sky restored the previous build and notebook.`, { cause: error })
        }
        if (outcome !== 'committed') throw error
      }
      await tell(
        'updated',
        `Verified Sky ${target.slice(0, 8)}. ${plan.edits.length} notebook files changed.`,
        target,
        id,
      )
      return plan
    },
    signal,
    tools.builds,
  )
}

export type Manual = { action: 'plan' | 'rehearse'; from?: string } | { action: 'apply'; id: string }

export async function manual(install: Installation, request: Manual, tools = production) {
  return exclusive(install, async (tell) => {
    if (await readPause(install.root))
      throw new Error('An upgrade is paused. Inspect sky upgrade:status before continuing.')
    if (request.action === 'apply') {
      const plan = await readPlan(install, request.id)
      return execute(install, plan, { automatic: false, authorize: async () => {} }, tell, tools)
    }
    await tell('checking', 'Checking origin/main.')
    const range = pinned(await discover(install))
    if (request.from !== undefined) {
      range.reviewFrom = request.from
      await recheck(install, range)
    }
    if (range.buildHead === range.target && range.lastMigratedHead === range.target) {
      await tell('current', 'Sky and this notebook are up to date.', range.target)
      return null
    }
    await tell('planning', 'Reviewing source and notebook structure.', range.target)
    const plan = await createPlan(install, range, tools.model)
    if (plan.assessment.decisions.length) {
      await tell('blocked', plan.assessment.decisions.join(' '), range.target, plan.id)
      return plan
    }
    if (request.action === 'rehearse') {
      await green(install, range.target, tools)
      await tell('rehearsing', 'Verifying a private copy.', range.target, plan.id)
      await rehearse(install, plan, async () => {}, undefined, tools.builds)
    }
    await tell(
      'prepared',
      request.action === 'rehearse' ? 'Rehearsal passed. No live changes.' : 'Dry run complete. No live changes.',
      range.target,
      plan.id,
    )
    return plan
  })
}

export async function manualRollback(install: Installation, execute: boolean) {
  return exclusive(install, async (tell) => {
    const pause = await readPause(install.root)
    if (pause) {
      if (!execute) return { interrupted: true, recovery: rescueFile(install.root) }
      await reconcile(install.root)
      await tell('restored', 'Reconciled the interrupted upgrade.')
      return { interrupted: true, reconciled: true }
    }
    if (execute) {
      await prepareRescue(install.root)
      await tell('restoring', 'Restoring the previous Sky build and notebook.')
    }
    const result = await rollback(install, execute)
    if (execute)
      await tell(
        'restored',
        `Restored Sky ${result.range.buildHead.slice(0, 8)} and the previous notebook checkpoint.`,
        result.range.buildHead,
      )
    return result
  })
}
