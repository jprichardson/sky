import * as path from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { build, prepare, probe, smoke, verifyRecords, withCandidate, type Build } from './build.ts'
import { recheck, type Range } from './discovery.ts'
import { gitText } from './git.ts'
import { fingerprint, NotebookChanged, scan, type Edit, type NotebookFile } from './notebook.ts'
import type { ReadRecord } from './probe.ts'
import { review, type Review, type Reviewer } from './review.ts'
import { digest, type Installation } from './state.ts'
import { transform } from './transform.ts'
import { temporary } from './workspace.ts'

export interface UpgradePlan extends Review {
  id: string
  range: Range
  before: string
  after: string
  edits: Edit[]
}

export function expectedFiles(files: NotebookFile[], edits: Edit[]) {
  const changes = new Map(edits.map((edit) => [edit.from, edit]))
  return files
    .map((file) => {
      const edit = changes.get(file.name)
      return edit ? { name: edit.to, hash: edit.after, mode: edit.mode } : file
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

export async function createPlan(
  install: Installation,
  range: Range,
  model?: Reviewer,
  signal?: AbortSignal,
): Promise<UpgradePlan> {
  await recheck(install, range)
  return temporary(install, async (dir) => {
    const copy = path.join(dir, 'book')
    const files = await scan(install.notebook, copy, signal)
    const before = fingerprint(files)
    const report = await review(install.code, range, copy, files, model, signal)
    let edits: Edit[] = []
    let after = before
    if (!report.assessment.decisions.length) {
      try {
        edits = await transform(copy, files, report.assessment.changes, signal)
        after = fingerprint(await scan(copy, undefined, signal))
        if (after !== fingerprint(expectedFiles(files, edits)))
          throw new Error('Unrelated files changed during the dry run.')
      } catch (error) {
        signal?.throwIfAborted()
        report.assessment.decisions.push(
          error instanceof Error ? error.message : 'Review the proposed changes manually.',
        )
      }
    }
    const data = { range, ...report, before, after, edits }
    const id = digest(JSON.stringify(data))
    const plan = { id, ...data }
    await writeJson(path.join(install.state, 'plans', id + '.json'), plan)
    return plan
  })
}

export async function readPlan(install: Installation, id: string) {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Use the full plan ID from sky upgrade:plan.')
  const saved = await readJson<UpgradePlan>(path.join(install.state, 'plans', id + '.json'))
  if (!saved) throw new Error('No plan with this ID exists for this notebook. Run sky upgrade:plan.')
  const { id: recorded, ...data } = saved
  if (recorded !== id || digest(JSON.stringify(data)) !== id)
    throw new Error('This plan changed. Run sky upgrade:plan again.')
  return saved
}

/** An app-only update carries a pinned Git range and no notebook plan or approval ID. */
export type Update = UpgradePlan | { range: Range }

export interface Rehearsal {
  candidate: Build
  range: Range
  scratch: string
  migration?: { plan: UpgradePlan; records: ReadRecord[] }
}

export const buildTools = { prepare, smoke, probe }

export async function rehearse<T>(
  install: Installation,
  update: Update,
  run: (verified: Rehearsal) => Promise<T>,
  signal?: AbortSignal,
  tools = buildTools,
) {
  const { range } = update
  const plan = 'assessment' in update ? update : undefined
  if (plan && (!plan.assessment.complete || plan.assessment.decisions.length))
    throw new Error('This plan needs an owner decision before it can run.')
  await recheck(install, range)
  return temporary(install, async (scratch) =>
    withCandidate(
      install,
      range.target,
      scratch,
      async (code) => {
        const book = path.join(scratch, 'book')
        const candidate = build(install, code, path.join(scratch, 'new'), book)
        await tools.prepare(candidate, signal)
        const verified: Rehearsal = { candidate, range, scratch }
        if (plan) {
          const original = build(install, install.code, path.join(scratch, 'old'), book)
          const files = await scan(install.notebook, book, signal)
          if (fingerprint(files) !== plan.before) throw new NotebookChanged()
          const before = await tools.probe(original, signal)
          const edits = await transform(book, files, plan.assessment.changes, signal)
          if (JSON.stringify(edits) !== JSON.stringify(plan.edits))
            throw new Error('The rehearsed edits differ from the authorized plan.')
          await tools.smoke(candidate, signal)
          const records = await tools.probe(candidate, signal)
          await verifyRecords(book, before, records, edits)
          if (fingerprint(await scan(book, undefined, signal)) !== plan.after)
            throw new Error('The rehearsal changed unrelated content.')
          verified.migration = { plan, records }
        } else {
          await tools.smoke(candidate, signal)
        }
        if (await gitText(code, 'status', '--porcelain'))
          throw new Error('The candidate changed its source or lockfiles.')
        signal?.throwIfAborted()
        return run(verified)
      },
      signal,
    ),
  )
}
