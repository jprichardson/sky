import { existsSync } from 'node:fs'
import * as path from 'node:path'
import type { CommandsManifest } from '#commands/all/cli/_commandsManifest.ts'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { skyLocalDir } from '#shared/config/roots.ts'
import { build, verifyRecords } from './build.ts'
import {
  CIError,
  DEFAULT_CI_GATE,
  formatCIError,
  selectGate,
  validRunUrl,
  verifyCI,
  type CIGate,
  type CIResult,
} from './ci.ts'
import { discover, pinned, recheck } from './discovery.ts'
import { Busy, closeGate, drain, participants, readPause } from './gate.ts'
import { fingerprint, scan } from './notebook.ts'
import { buildTools, createPlan, readPlan, rehearse, type Rehearsal, type Update } from './plan.ts'
import type { Reviewer } from './review.ts'
import { prepareRescue, rescueFile, watchUpgrade } from './safety.ts'
import { snapshot } from './snapshot.ts'
import { policy, type Installation } from './state.ts'
import { exclusive, type Report } from './status.ts'
import { applySnapshot, reconcile, rollback } from './transaction.ts'

export interface EngineTools {
  ci: (
    code: string,
    target: string,
    options?: { gate?: CIGate; signal?: AbortSignal; cacheDir?: string },
  ) => Promise<CIResult>
  builds: typeof buildTools
  model?: Reviewer
}

export const production: EngineTools = { ci: verifyCI, builds: buildTools }

export class Deferred extends Error {
  readonly gate?: CIGate
  readonly runUrl?: string

  constructor(message: string, meta?: { gate?: CIGate; runUrl?: string }, options?: ErrorOptions) {
    super(message, options)
    this.gate = meta?.gate
    this.runUrl = validRunUrl(meta?.runUrl)
  }
}

export class WaitingForCI extends Deferred {
  readonly result: CIResult

  constructor(result: CIResult) {
    super(formatCIError(result), { gate: result.gate, runUrl: result.runUrl })
    this.result = result
  }
}

export const ciCacheDir = (install: Installation) => path.join(install.root, 'ci-cache')

export async function green(
  install: Installation,
  target: string,
  tools: EngineTools,
  gate: CIGate = DEFAULT_CI_GATE,
  signal?: AbortSignal,
): Promise<CIResult> {
  const result = await tools.ci(install.code, target, { gate, signal, cacheDir: ciCacheDir(install) })
  if (result.gate !== gate || result.target !== target) {
    throw new CIError(
      `Cannot verify CI gate ${gate} for ${target.slice(0, 8)}: CI result did not match the requested gate or commit.`,
      { gate, target, runUrl: result.runUrl },
    )
  }
  if (result.status === 'pending') throw new WaitingForCI(result)
  if (result.status !== 'passed') {
    throw new CIError(formatCIError(result), {
      gate: result.gate,
      target: result.target,
      runUrl: result.runUrl,
      result,
    })
  }
  return result
}

export interface Attempt {
  automatic: boolean
  gate?: CIGate
  signal?: AbortSignal
  /** Also called inside the write barrier immediately before the first live operation. */
  authorize: () => Promise<void>
}

async function verifyLive(install: Installation, verified: Rehearsal, tools: EngineTools) {
  const live = build(install, install.code, path.join(verified.scratch, 'live'), install.notebook)
  await tools.builds.smoke(live)
  if (verified.migration) {
    const records = await tools.builds.probe(live)
    await verifyRecords(install.notebook, verified.migration.records, records, [])
    if (fingerprint(await scan(install.notebook)) !== verified.migration.plan.after)
      throw new Error('The live notebook differs from the verified copy.')
  }
  // Reuse only the core commands from the isolated scan. User extensions are discovered
  // by the normal manifest builder on the next invocation when there is local configuration.
  const home = skyLocalDir(install.home)
  if (existsSync(path.join(home, 'config.jsonc')) || existsSync(path.join(home, 'extensions'))) return
  const manifest = await readJson<CommandsManifest>(path.join(skyLocalDir(live.home), 'sky.commands.json'))
  if (manifest) await writeJson(path.join(home, 'sky.commands.json'), manifest, 2)
}

export async function execute(
  install: Installation,
  update: Update,
  attempt: Attempt,
  tell: Report,
  tools = production,
) {
  const { target } = update.range
  const migration = 'assessment' in update ? update : undefined
  const id = migration?.id
  const { root } = install
  const { signal, automatic } = attempt
  const gate = attempt.gate ?? DEFAULT_CI_GATE
  const authorize = async () => {
    signal?.throwIfAborted()
    await attempt.authorize()
    if (automatic) {
      const settings = await policy(install)
      if (settings.mode === 'off' || settings.migrate !== !!migration)
        throw new Deferred('Automatic update settings changed.', { gate })
      if (
        gate === 'autonomous-ready' &&
        selectGate({ automatic: true, mode: settings.mode, headless: install.headless }) !== 'autonomous-ready'
      )
        throw new Deferred('Automatic update settings changed.', { gate })
    } else if (gate !== 'personal-ready') {
      throw new Error('Manual upgrades require the personal-ready CI gate.')
    }
  }
  await authorize()
  await tell('checking', `Checking CI gate ${gate} in GitHub Actions.`, target, id, { gate, runUrl: undefined })
  const initialCI = await green(install, target, tools, gate, signal)
  await tell(
    'rehearsing',
    migration ? 'Checking the candidate against a private notebook copy.' : 'Testing Sky in an isolated checkout.',
    target,
    id,
    {
      gate,
      runUrl: initialCI.runUrl,
    },
  )
  return rehearse(
    install,
    update,
    async (verified) => {
      await authorize()
      if (automatic && (await participants(root)).some((p) => p.kind !== 'service')) throw new Busy()
      await prepareRescue(root)
      const finalCI = await green(install, target, tools, gate, signal)
      await authorize()
      await tell('draining', 'Waiting for active work to finish.', target, id, { gate, runUrl: finalCI.runUrl })
      const pause = await closeGate(root, automatic)
      try {
        await watchUpgrade(root, pause)
        await drain(root, automatic ? 15_000 : 120_000, signal)
        await authorize()
        await recheck(install, update.range)
        const record = await snapshot(
          install,
          verified,
          async () => {
            await recheck(install, update.range)
            await authorize()
          },
          signal,
        )
        await authorize()
        await tell('applying', 'Applying the rehearsed changes.', target, id, { gate, runUrl: finalCI.runUrl })
        await applySnapshot(install, record, pause, async () => {
          await tell(
            'verifying',
            migration ? 'Verifying the notebook, CLI and service.' : 'Verifying the CLI, web app and service.',
            target,
            id,
            {
              gate,
              runUrl: finalCI.runUrl,
            },
          )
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
          const restored = migration ? 'the previous build and notebook' : 'the previous build'
          throw new Error(`${reason} Sky restored ${restored}.`, { cause: error })
        }
        if (outcome !== 'committed') throw error
      }
      await tell(
        'updated',
        migration
          ? `Verified Sky ${target.slice(0, 8)}. ${migration.edits.length} notebook files changed.`
          : `Updated Sky to ${target.slice(0, 8)}. Notebook migrations are off.`,
        target,
        id,
        { gate, runUrl: finalCI.runUrl },
      )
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
      await execute(install, plan, { automatic: false, authorize: async () => {} }, tell, tools)
      return plan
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
    let ci: CIResult | undefined
    if (request.action === 'rehearse') {
      await tell('checking', `Checking CI gate ${DEFAULT_CI_GATE} in GitHub Actions.`, range.target, plan.id, {
        gate: DEFAULT_CI_GATE,
        runUrl: undefined,
      })
      ci = await green(install, range.target, tools, DEFAULT_CI_GATE)
      await tell('rehearsing', 'Verifying a private copy.', range.target, plan.id, {
        gate: ci.gate,
        runUrl: ci.runUrl,
      })
      await rehearse(install, plan, async () => {}, undefined, tools.builds)
    }
    await tell(
      'prepared',
      request.action === 'rehearse' ? 'Rehearsal passed. No live changes.' : 'Dry run complete. No live changes.',
      range.target,
      plan.id,
      ci ? { gate: ci.gate, runUrl: ci.runUrl } : undefined,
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
