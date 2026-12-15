import { mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { readOptional } from '#lib/outbox/files.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { finishWorkstreamPurge, planWorkstreamPurge, readWorkstreamPurges, writeWorkstreamPurge } from './purge.ts'
import { runWorkstream } from './runner.ts'
import { WorkstreamStore } from './store.ts'
import { ActivitySchema, SkySchema, type WorkstreamRecord } from './types.ts'

const NOW = '2025-03-15 12:00'

async function withFixture(run: (f: { root: string; store: WorkstreamStore }) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workstream-deletion-'))
  try {
    await run({ root, store: new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root) })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function status(run: () => Promise<unknown>): Promise<number | undefined> {
  try {
    await run()
    return undefined
  } catch (error) {
    return (error as { status?: number }).status
  }
}

function draftArtifact(work: Pick<WorkstreamRecord, 'path'>, id: string, title: string) {
  return {
    id,
    title,
    kind: 'draft' as const,
    created: NOW,
    path: `${path.dirname(work.path)}/artifacts/${id}.md`,
  }
}

test('deleting work preserves notebook evidence and restores its identity after restart with Sky off', () =>
  withFixture(async (f) => {
    let work = await f.store.create(
      {
        title: 'Atlas launch',
        notes: 'The original owner notes.',
        extra: { retained: true },
        state: 'paused',
        activities: [
          ActivitySchema.parse({
            id: 'scope',
            title: 'Approve scope',
            kind: 'decision',
            notes: 'Compare the options.',
            outboxId: 'outbox-item',
            participation: [{ day: '2025-03-15', title: 'Approve scope', state: 'ready' }],
          }),
        ],
      },
      NOW,
    )
    const artifact = draftArtifact(work, 'brief', 'Atlas brief')
    await f.store.writeArtifact(work.id, artifact, 'The saved brief.')
    work = await f.store.put({ ...work, artifacts: [artifact] }, work.revision)
    work = await f.store.configureSky(work.id, SkySchema.parse({ mode: 'assist' }), work.revision)
    const oldGrant = await f.store.getGrant(work.id)
    const layoutFile = path.join(f.store.stateDir, 'layout.json')
    await writeFile(layoutFile, JSON.stringify({ [work.id]: { x: 320, y: -80, order: 2 } }))
    const dayFile = path.join(f.root, 'day-evidence.md'),
      outboxFile = path.join(f.root, 'outbox-evidence.md')
    await writeFile(dayFile, `[Approve scope](/workstreams/${work.id}?activity=scope)`)
    await writeFile(outboxFile, 'Reviewed message retained as historical evidence.')
    const evidence = [
      path.join(f.root, artifact.path),
      path.join(f.root, work.activities[0].decisionPath!),
      dayFile,
      outboxFile,
      layoutFile,
    ]
    const before = await Promise.all(evidence.map((file) => readFile(file, 'utf8')))
    const receipt = await f.store.delete(work.id, work.revision, NOW)
    const restarted = new WorkstreamStore(f.store.dir, f.store.stateDir, f.root)
    const report = await restarted.report()
    const restored = await restarted.restore(work.id, receipt.revision, NOW)
    assert({
      given: 'a delegated workstream with decisions, artifacts, daily evidence and a saved canvas position',
      should: 'hide it durably without removing evidence and restore the same work with ongoing authority revoked',
      actual: [
        report.items.length,
        report.deleted,
        restored.id,
        restored.notes.trim(),
        restored.extra,
        restored.state,
        restored.activities[0].participation,
        restored.sky.mode,
        (await restarted.getGrant(work.id)).mode,
        (await restarted.getGrant(work.id)).revision !== oldGrant.revision,
        await Promise.all(evidence.map((file) => readFile(file, 'utf8'))),
      ],
      expected: [
        0,
        [receipt],
        work.id,
        'The original owner notes.',
        { retained: true },
        'paused',
        work.activities[0].participation,
        'off',
        'off',
        true,
        before,
      ],
    })
  }))

test('delete and Undo retries are idempotent while stale tokens cannot affect a later deletion', () =>
  withFixture(async (f) => {
    const initial = await f.store.create({ title: 'Atlas' }, NOW)
    const updated = await f.store.put({ ...initial, outcome: 'A newer outcome.' }, initial.revision)
    const staleDelete = await status(() => f.store.delete(initial.id, initial.revision, NOW))
    const [receipt, retried] = await Promise.all([
      f.store.delete(updated.id, updated.revision, NOW),
      f.store.delete(updated.id, updated.revision, NOW),
    ])
    const hidden = await f.store.get(updated.id)
    const [restored, restoredRetry] = await Promise.all([
      f.store.restore(updated.id, receipt.revision, NOW),
      f.store.restore(updated.id, receipt.revision, NOW),
    ])
    const edited = await f.store.put({ ...restored, notes: 'A new owner edit after Undo.' }, restored.revision)
    const retryAfterEdit = await f.store.restore(updated.id, receipt.revision, NOW)
    const second = await f.store.delete(edited.id, edited.revision, NOW)
    const oldUndo = await status(() => f.store.restore(edited.id, receipt.revision, NOW))
    const secondRestored = await f.store.restore(edited.id, second.revision, NOW)
    const oldUndoAfterRestore = await status(() => f.store.restore(edited.id, receipt.revision, NOW))
    assert({
      given: 'stale edits, concurrent network retries, newer owner edits and a second deletion event',
      should: 'apply each delete/restore once, preserve newer words and reject obsolete Undo tokens',
      actual: [
        staleDelete,
        receipt.revision === retried.revision,
        hidden,
        restored.revision === restoredRetry.revision,
        retryAfterEdit.notes.trim(),
        oldUndo,
        oldUndoAfterRestore,
        secondRestored.history.filter((entry) => entry.kind === 'deleted').length,
        secondRestored.history.filter((entry) => entry.kind === 'restored').length,
      ],
      expected: [409, true, null, true, 'A new owner edit after Undo.', 409, 409, 2, 2],
    })
  }))

test('normal writes and stale execution cannot resurrect a deleted identity even after its folder moves', () =>
  withFixture(async (f) => {
    let work = await f.store.create({ title: 'Atlas' }, NOW)
    work = await f.store.configureSky(work.id, SkySchema.parse({ mode: 'drive' }), work.revision)
    const grant = await f.store.getGrant(work.id)
    const receipt = await f.store.delete(work.id, work.revision, NOW)
    const artifact = draftArtifact(work, 'late', 'Late proposal')
    const deletedWrite = await status(() => f.store.put({ ...work, notes: 'An obsolete edit.' }, work.revision))
    const staleEffect = await status(() =>
      f.store.commitRunEffect(work, work.revision, grant.revision, artifact, 'Obsolete content'),
    )
    const artifactExists = await readOptional(path.join(f.root, artifact.path))
    await rename(path.join(f.root, path.dirname(work.path)), path.join(f.store.dir, 'moved-atlas'))
    const reusedIdentity = await status(() =>
      f.store.create({ id: work.id, title: 'A conflicting new workstream' }, NOW),
    )
    const restored = await f.store.restore(work.id, receipt.revision, NOW)
    const forgedDeletion = { id: 'forged', at: NOW, previousRevision: restored.revision }
    const ordinaryTombstone = await status(() =>
      f.store.put({ ...restored, deletion: forgedDeletion }, restored.revision),
    )
    const newTombstone = await status(() =>
      f.store.create({ title: 'Another workstream', deletion: forgedDeletion }, NOW),
    )
    const staleAfterUndo = await status(() =>
      f.store.commitRunEffect(work, work.revision, grant.revision, artifact, 'Obsolete content', true),
    )
    assert({
      given: 'prepared model work, ordinary writes, folder movement and attempts to reuse a deleted identity',
      should: 'reject resurrection and stale effects while preserving the original recoverable identity',
      actual: [
        deletedWrite,
        staleEffect,
        artifactExists,
        reusedIdentity,
        ordinaryTombstone,
        newTombstone,
        staleAfterUndo,
        restored.path,
        (await f.store.list()).length,
      ],
      expected: [404, 404, undefined, 409, 400, 400, 409, path.join('workstreams', 'moved-atlas', 'workstream.md'), 1],
    })
  }))

test('deleting a completed prerequisite preserves linked work but makes the dependent action ineligible', () =>
  withFixture(async (f) => {
    const parent = await f.store.create(
      {
        title: 'Atlas scope',
        activities: [
          ActivitySchema.parse({ id: 'scope', title: 'Agree scope', state: 'done', result: 'Scope agreed.' }),
        ],
      },
      NOW,
    )
    let child = await f.store.create(
      {
        title: 'Atlas launch',
        parentId: parent.id,
        relations: [{ targetId: parent.id, kind: 'related', reason: 'Uses the agreed scope.' }],
        activities: [
          ActivitySchema.parse({
            id: 'launch',
            title: 'Prepare launch',
            executor: 'sky',
            requires: [{ workstreamId: parent.id, activityId: 'scope', result: 'Scope agreed.' }],
          }),
        ],
      },
      NOW,
    )
    child = await f.store.configureSky(child.id, SkySchema.parse({ mode: 'assist' }), child.revision)
    await f.store.delete(parent.id, parent.revision, NOW)
    child = await f.store.put({ ...child, notes: 'Waiting for the required work to be restored.' }, child.revision)
    let eligible: unknown
    const result = await runWorkstream({
      store: f.store,
      id: child.id,
      now: NOW,
      propose: async (context) => {
        eligible = context.eligibleActivityIds
        return {
          summary: 'Prepared launch work.',
          understanding: '',
          unknowns: [],
          outcomeSuggestion: '',
          activities: [],
          decisions: [],
          relationships: [],
          suggestions: [],
          subworkstreams: [],
          artifact: { activityId: 'launch', title: 'Launch plan', body: 'Must remain blocked.' },
          communication: null,
          waitingFor: '',
          nextCheckMinutes: 60,
        }
      },
    })
    const fresh = (await f.store.get(child.id))!
    const newChild = await status(() => f.store.create({ title: 'New child', parentId: parent.id }, NOW))
    assert({
      given: 'a deleted parent whose prerequisite activity had already been completed',
      should:
        'keep the child editable with its historical links, but block new dependent execution and new containment',
      actual: [
        (await f.store.list()).map((item) => item.id),
        fresh.parentId,
        fresh.relations.length,
        fresh.activities[0].requires.length,
        eligible,
        result.status,
        fresh.artifacts.length,
        newChild,
      ],
      expected: [[child.id], parent.id, 1, 1, [], 'failed', 0, 400],
    })
  }))

test('canonical decision edits while deleted survive Undo without rewriting the decision document', () =>
  withFixture(async (f) => {
    const work = await f.store.create(
      { title: 'Atlas', activities: [ActivitySchema.parse({ id: 'scope', title: 'Choose scope', kind: 'decision' })] },
      NOW,
    )
    const receipt = await f.store.delete(work.id, work.revision, NOW)
    const file = path.join(f.root, work.activities[0].decisionPath!)
    const document = Document.fromMarkdown(await readFile(file, 'utf8'))
    const changed = new Document(
      { ...document.yaml, resolved: `${NOW} UTC`, result: 'The owner chose the smaller scope.' },
      'Owner context recorded while hidden.',
    ).toMarkdown()
    await writeFile(file, changed)
    const restored = await f.store.restore(work.id, receipt.revision, NOW)
    assert({
      given: 'a canonical decision updated outside the canvas while its workstream is deleted',
      should: 'restore current decision facts and preserve the document byte-for-byte',
      actual: [
        restored.activities[0].state,
        restored.activities[0].result,
        restored.activities[0].notes.trim(),
        await readFile(file, 'utf8'),
      ],
      expected: ['done', 'The owner chose the smaller scope.', 'Owner context recorded while hidden.', changed],
    })
  }))

test('permanent deletion removes owned content and authority but retains only retry protection', () =>
  withFixture(async (f) => {
    const operationId = 'capture:atlas-pilot'
    let work = await f.store.create(
      {
        title: 'Atlas pilot',
        notes: 'Original private notes.',
        activities: [ActivitySchema.parse({ id: 'scope', title: 'Choose scope', kind: 'decision' })],
      },
      NOW,
      { operationId },
    )
    work = await f.store.configureSky(
      work.id,
      SkySchema.parse({ mode: 'assist', instruction: 'Prepare the pilot.' }),
      work.revision,
    )
    const folder = path.join(f.root, path.dirname(work.path))
    const artifact = draftArtifact(work, 'brief', 'Pilot brief')
    await f.store.writeArtifact(work.id, artifact, 'Prepared brief.')
    await f.store.putRun({
      id: 'review',
      workstreamId: work.id,
      status: 'completed',
      trigger: 'manual',
      started: NOW,
      summary: 'Prepared a brief.',
      artifactIds: ['brief'],
    })
    await mkdir(path.join(folder, 'deliveries'))
    await writeFile(
      path.join(folder, 'deliveries', 'report.md'),
      new Document({ id: 'report', workstreamId: work.id }, 'Report copy.').toMarkdown(),
    )
    const grantFile = path.join(f.store.stateDir, 'permissions', `report-${work.id}-team.json`)
    await writeFile(
      grantFile,
      JSON.stringify({ workstreamId: work.id, reportingId: 'team', mode: 'send', target: 'Synthetic target' }),
    )
    await writeFile(path.join(f.store.stateDir, `${work.id}.review.json`), '{}')
    const active = await status(() => f.store.purge(work.id, work.revision))
    const receipt = await f.store.delete(work.id, work.revision, NOW)
    const wrong = await status(() => f.store.purge(work.id, 'wrong-deletion'))
    const result = await f.store.purge(work.id, receipt.revision)
    const restarted = new WorkstreamStore(f.store.dir, f.store.stateDir, f.root)
    const replay = await restarted.purge(work.id, receipt.revision)
    const report = await restarted.report()
    const forbidden = await Promise.all([
      status(() => restarted.restore(work.id, receipt.revision)),
      status(() => restarted.create({ title: 'Retried title' }, NOW, { operationId })),
      status(() => restarted.create({ id: work.id, title: 'Reused identity' }, NOW)),
      status(() =>
        restarted.putRun({
          id: 'late',
          workstreamId: work.id,
          status: 'failed',
          trigger: 'manual',
          started: NOW,
          summary: 'Late result.',
          artifactIds: [],
        }),
      ),
    ])
    const next = await restarted.create({ title: work.title }, NOW)
    assert({
      given: 'a workstream with decisions, artifacts, runs, deliveries, authority and a creation operation',
      should: 'remove its owned content, support retry after restart, and prevent Undo or obsolete creation',
      actual: [
        active,
        wrong,
        result,
        replay,
        report,
        forbidden,
        await readOptional(path.join(folder, 'workstream.md')),
        await readOptional(path.join(f.root, artifact.path)),
        await readOptional(path.join(f.root, work.activities[0].decisionPath!)),
        await readOptional(path.join(folder, 'runs', 'review.md')),
        await readOptional(path.join(folder, 'deliveries', 'report.md')),
        await readOptional(grantFile),
        (await restarted.getGrant(work.id)).mode,
        next.id === `${work.id}-2`,
        Object.keys((await readWorkstreamPurges(f.root, f.store.dir))[0]).sort(),
      ],
      expected: [
        409,
        409,
        { id: work.id, revision: receipt.revision },
        { id: work.id, revision: receipt.revision },
        { items: [], deleted: [], errors: [] },
        [409, 409, 409, 404],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        'off',
        true,
        ['creationOperationHash', 'id', 'revision'],
      ],
    })
  }))

test('purging a moved parent preserves nested work, shared files and unrelated content without following links', () =>
  withFixture(async (f) => {
    const parent = await f.store.create(
      {
        title: 'Atlas parent',
        activities: [ActivitySchema.parse({ id: 'scope', title: 'Agree scope', state: 'done' })],
      },
      NOW,
    )
    const folder = path.join(f.root, path.dirname(parent.path))
    const artifact = draftArtifact(parent, 'shared', 'Shared brief')
    await f.store.writeArtifact(parent.id, artifact, 'Shared source material.')
    let child = await f.store.create(
      {
        title: 'Atlas child',
        parentId: parent.id,
        sources: [{ id: 'brief', path: artifact.path, label: 'Shared brief', sensitive: false }],
        relations: [{ targetId: parent.id, kind: 'related', reason: 'Uses the scope.' }],
        activities: [
          ActivitySchema.parse({
            id: 'launch',
            title: 'Prepare launch',
            requires: [{ workstreamId: parent.id, activityId: 'scope', result: 'Agreed scope' }],
          }),
        ],
      },
      NOW,
    )
    const outside = path.join(f.root, 'shared.md')
    await writeFile(outside, 'External source and historical evidence.')
    await symlink(outside, path.join(folder, 'artifacts', 'linked.md'))
    await writeFile(path.join(folder, 'notes.md'), 'Unrelated notes.')
    await rename(path.join(f.root, path.dirname(child.path)), path.join(folder, 'child'))
    const receipt = await f.store.delete(parent.id, parent.revision, NOW)
    await f.store.purge(parent.id, receipt.revision)
    child = (await f.store.get(child.id))!
    const edited = await f.store.put({ ...child, notes: 'Proceed with independent work.' }, child.revision)
    const newLink = await status(() => f.store.create({ title: 'New child', parentId: parent.id }, NOW))
    const newDependency = await status(() =>
      f.store.put(
        {
          ...edited,
          activities: [
            ...edited.activities,
            ActivitySchema.parse({
              id: 'another',
              title: 'Another action',
              requires: [{ workstreamId: parent.id, activityId: 'scope', result: 'Agreed scope' }],
            }),
          ],
        },
        edited.revision,
      ),
    )
    assert({
      given: 'a parent with a physically nested child, existing dependencies, a shared artifact and a symlink',
      should: 'keep surviving work editable and preserve files that are not exclusively owned by the deleted work',
      actual: [
        edited.parentId,
        edited.relations.length,
        edited.activities[0].requires.length,
        edited.notes.trim(),
        (await f.store.list()).map((entry) => entry.id),
        await readFile(outside, 'utf8'),
        await readFile(path.join(folder, 'notes.md'), 'utf8'),
        (await readFile(path.join(f.root, artifact.path), 'utf8')).includes('Shared source material.'),
        newLink,
        newDependency,
      ],
      expected: [
        parent.id,
        1,
        1,
        'Proceed with independent work.',
        [child.id],
        'External source and historical evidence.',
        'Unrelated notes.',
        true,
        400,
        400,
      ],
    })
  }))

test('a stale permanent-delete receipt cannot remove restored or subsequently deleted work', () =>
  withFixture(async (f) => {
    let work = await f.store.create({ title: 'Atlas' }, NOW)
    const first = await f.store.delete(work.id, work.revision, NOW)
    work = await f.store.restore(work.id, first.revision, NOW)
    const restored = await status(() => f.store.purge(work.id, first.revision))
    const latest = await f.store.delete(work.id, work.revision, NOW)
    const old = await status(() => f.store.purge(work.id, first.revision))
    assert({
      given: 'a stale confirmation after Undo and a later deletion',
      should: 'reject both stale attempts and retain the latest recoverable work',
      actual: [restored, old, (await f.store.report()).deleted],
      expected: [409, 409, [latest]],
    })
  }))

test('an interrupted permanent deletion resumes cleanup without reactivating work or deleting changed files', () =>
  withFixture(async (f) => {
    const work = await f.store.create({ title: 'Atlas' }, NOW, { operationId: 'capture:interrupted' })
    const artifact = draftArtifact(work, 'brief', 'Brief')
    await f.store.writeArtifact(work.id, artifact, 'Prepared brief.')
    const receipt = await f.store.delete(work.id, work.revision, NOW)
    const tombstone = { ...work, deletion: { id: receipt.revision, at: NOW, previousRevision: work.revision } }
    const plan = await planWorkstreamPurge(f.root, f.store.stateDir, tombstone, [])
    await writeWorkstreamPurge(f.root, f.store.dir, plan)
    const file = path.join(f.root, artifact.path)
    const original = await readFile(file, 'utf8')
    await writeFile(file, 'A newer file must survive.')
    const changed = await status(() => finishWorkstreamPurge(f.root, f.store.dir, f.store.stateDir, plan))
    const preserved = await readFile(file, 'utf8')
    const pending = (await f.store.report()).deleted
    const cannotUndo = await status(() => f.store.restore(work.id, receipt.revision))
    await writeFile(file, original)
    await unlink(file)
    const resumed = await f.store.purge(work.id, receipt.revision)
    assert({
      given: 'a persisted deletion plan, a changed file and partially removed content',
      should: 'preserve changed content and safely resume once the conflict is repaired',
      actual: [
        changed,
        preserved,
        pending,
        cannotUndo,
        resumed,
        await f.store.get(work.id),
        (await f.store.report()).deleted,
      ],
      expected: [
        409,
        'A newer file must survive.',
        [{ ...receipt, purging: true }],
        409,
        { id: work.id, revision: receipt.revision },
        null,
        [],
      ],
    })
  }))

test('resuming a purge preserves files newly shared with surviving work and refuses an incomplete peer inventory', () =>
  withFixture(async (f) => {
    const work = await f.store.create({ title: 'Atlas' }, NOW)
    const artifact = draftArtifact(work, 'brief', 'Brief')
    await f.store.writeArtifact(work.id, artifact, 'Source used by later work.')
    const receipt = await f.store.delete(work.id, work.revision, NOW)
    const tombstone = { ...work, deletion: { id: receipt.revision, at: NOW, previousRevision: work.revision } }
    const plan = await planWorkstreamPurge(f.root, f.store.stateDir, tombstone, [])
    await writeWorkstreamPurge(f.root, f.store.dir, plan)
    const peer = await f.store.create(
      {
        title: 'Later pilot',
        sources: [{ id: 'brief', path: artifact.path, label: 'Saved source', sensitive: false }],
      },
      NOW,
    )
    const peerFile = path.join(f.root, peer.path)
    const originalPeer = await readFile(peerFile, 'utf8')
    await writeFile(peerFile, 'Invalid workstream metadata.')
    const blocked = await status(() => f.store.purge(work.id, receipt.revision))
    await writeFile(peerFile, originalPeer)
    await f.store.purge(work.id, receipt.revision)
    assert({
      given: 'another workstream referring to an artifact after a deletion was interrupted',
      should: 'require a readable peer inventory and preserve the newly shared source on retry',
      actual: [
        blocked,
        (await readFile(path.join(f.root, artifact.path), 'utf8')).includes('Source used by later work.'),
        (await f.store.list()).map((entry) => entry.id),
        (await f.store.report()).deleted,
      ],
      expected: [409, true, [peer.id], []],
    })
  }))
