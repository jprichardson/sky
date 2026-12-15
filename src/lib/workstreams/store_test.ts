import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { resolveWorkstreamDayItems } from './day.ts'
import { collidingWorkstreamId, readableWorkstreamId, workstreamIdentityTime } from './identities.ts'
import { CARD_HEIGHT, CARD_WIDTH, nextWorkstreamPosition } from './layout.ts'
import { WorkstreamStore, workstreamNow } from './store.ts'
import { ActivitySchema, Id, SkySchema } from './types.ts'

const NOW = '2025-03-15 12:00'
const ID_NOW = '2025-03-15 18:30'
const LOCAL = '2025-03-15 13:30:42'
const TITLE = 'Launch the Atlas Pilot'

async function withFixture(run: (f: { root: string; store: WorkstreamStore }) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workstream-store-'))
  try {
    await run({ root, store: new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root) })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const failed = (run: () => Promise<unknown>): Promise<boolean> =>
  run().then(
    () => false,
    () => true,
  )

async function status(run: () => Promise<unknown>): Promise<number | undefined> {
  try {
    await run()
    return undefined
  } catch (error) {
    return (error as { status?: number }).status
  }
}

test('workstreams survive restart, folder renaming and edits to human prose without requiring metadata', () =>
  withFixture(async (f) => {
    const work = await f.store.create(
      { title: 'Agree the Atlas pilot', notes: 'A rough intention.\n', extra: { keep: true } },
      NOW,
    )
    const folder = path.dirname(path.join(f.root, work.path))
    const moved = path.join(f.store.dir, 'atlas-pilot')
    await rename(folder, moved)
    const restarted = new WorkstreamStore(f.store.dir, f.store.stateDir, f.root)
    const current = (await restarted.get(work.id))!
    const changed = await restarted.put({ ...current, outcome: 'Agree a pilot scope.' }, current.revision)
    assert({
      given: 'a minimal workstream moved by its owner and reloaded in a new store',
      should: 'retain identity, prose, unknown metadata and empty optional lists',
      actual: {
        id: changed.id,
        notes: changed.notes.trim(),
        extra: changed.extra,
        people: changed.stakeholders,
        mode: (await restarted.getGrant(work.id)).mode,
      },
      expected: { id: work.id, notes: 'A rough intention.', extra: { keep: true }, people: [], mode: 'off' },
    })
  }))

test('stale writes and copied identities cannot overwrite work', () =>
  withFixture(async (f) => {
    const work = await f.store.create({ title: 'Atlas' }, NOW)
    await f.store.put({ ...work, outcome: 'A newer outcome.' }, work.revision)
    const stale = await failed(() => f.store.put({ ...work, outcome: 'Old edit.' }, work.revision))
    const copy = path.join(f.store.dir, 'copied', 'workstream.md')
    await mkdir(path.dirname(copy), { recursive: true })
    await writeFile(copy, await readFile(path.join(f.root, work.path), 'utf8'))
    const duplicate = await failed(() => f.store.get(work.id))
    assert({
      given: 'an outdated revision and a duplicated notebook identity',
      should: 'refuse both ambiguities',
      actual: [stale, duplicate, (await f.store.report()).items.length],
      expected: [true, true, 0],
    })
  }))

test('prerequisites and containment reject cycles but allow related work', () =>
  withFixture(async (f) => {
    const a = await f.store.create(
      { title: 'Atlas scope', activities: [ActivitySchema.parse({ id: 'scope', title: 'Agree scope' })] },
      NOW,
    )
    const b = await f.store.create(
      {
        title: 'Atlas launch',
        parentId: a.id,
        activities: [
          ActivitySchema.parse({
            id: 'launch',
            title: 'Launch',
            requires: [{ workstreamId: a.id, activityId: 'scope', result: 'Agreed scope' }],
          }),
        ],
      },
      NOW,
    )
    const containment = await failed(() => f.store.put({ ...a, parentId: b.id }, a.revision))
    const dependency = await failed(() =>
      f.store.put(
        {
          ...a,
          activities: [
            ActivitySchema.parse({ ...a.activities[0], requires: [{ workstreamId: b.id, activityId: 'launch' }] }),
          ],
        },
        a.revision,
      ),
    )
    const related = await f.store.put(
      { ...a, relations: [{ targetId: b.id, kind: 'related', reason: 'Contributes to the pilot.' }] },
      a.revision,
    )
    assert({
      given: 'a real prerequisite, hierarchy and a contribution',
      should: 'reject cycles and preserve ordinary relationships',
      actual: [containment, dependency, related.relations.length],
      expected: [true, true, 1],
    })
  }))

test('decision documents are canonical and edits invalidate the workstream revision', () =>
  withFixture(async (f) => {
    const work = await f.store.create(
      {
        title: 'Atlas',
        activities: [
          ActivitySchema.parse({
            id: 'scope',
            title: 'Which scope?',
            kind: 'decision',
            notes: 'Explain the tradeoff.',
          }),
        ],
      },
      NOW,
    )
    const file = path.join(f.root, work.activities[0].decisionPath!)
    const doc = Document.fromMarkdown(await readFile(file, 'utf8'))
    await writeFile(
      file,
      new Document(
        { ...doc.yaml, resolved: `${NOW} UTC`, result: 'Start with the smaller scope.' },
        doc.markdown,
      ).toMarkdown(),
    )
    const fresh = (await f.store.get(work.id))!
    assert({
      given: 'a decision resolved directly in its Markdown document',
      should: 'update the canonical work and invalidate older edits',
      actual: {
        state: fresh.activities[0].state,
        result: fresh.activities[0].result,
        changed: fresh.revision !== work.revision,
      },
      expected: { state: 'done', result: 'Start with the smaller scope.', changed: true },
    })
  }))

test('editing agent-visible prose cannot grant authority and revocation rejects a prepared effect', () =>
  withFixture(async (f) => {
    let work = await f.store.create({ title: 'Atlas', sky: SkySchema.parse({ mode: 'drive' }) }, NOW)
    const denied = (await f.store.getGrant(work.id)).mode
    work = await f.store.configureSky(work.id, SkySchema.parse({ mode: 'assist' }), work.revision)
    const grant = await f.store.getGrant(work.id)
    const revoked = await f.store.configureSky(work.id, SkySchema.parse({ mode: 'off' }), work.revision)
    const stale = await failed(() => f.store.commitRunEffect(work, work.revision, grant.revision))
    const manual = await f.store.commitRunEffect(
      { ...revoked, understanding: 'Prepared with one-shot permission.' },
      revoked.revision,
      (await f.store.getGrant(work.id)).revision,
      undefined,
      undefined,
      true,
    )
    assert({
      given: 'agent-visible settings, an explicit grant, revocation and one-shot help',
      should: 'enforce external authority while allowing explicit manual assistance',
      actual: [denied, stale, manual.understanding, (await f.store.getGrant(work.id)).mode],
      expected: ['off', true, 'Prepared with one-shot permission.', 'off'],
    })
  }))

test('symlinked workstream folders cannot redirect local agent effects or artifact reads', () =>
  withFixture(async (f) => {
    const outside = await mkdtemp(path.join(tmpdir(), 'sky-workstream-outside-'))
    try {
      await writeFile(path.join(outside, 'keep.txt'), 'Unrelated content')
      let work = await f.store.create({ title: 'Atlas' }, NOW)
      const folder = path.dirname(path.join(f.root, work.path))
      for (const name of ['artifacts', 'runs', 'decisions']) await symlink(outside, path.join(folder, name))
      await symlink(outside, path.join(f.store.dir, 'linked'))
      const artifact = {
        id: 'brief',
        title: 'Launch brief',
        path: path.join(path.dirname(work.path), 'artifacts', 'brief.md'),
        created: NOW,
        kind: 'draft' as const,
      }
      work = await f.store.put({ ...work, artifacts: [artifact] }, work.revision)
      const artifactWrite = await failed(() => f.store.writeArtifact(work.id, artifact, 'New brief'))
      const artifactRead = await failed(() => f.store.readArtifact(work.id, artifact.id))
      const runWrite = await failed(() =>
        f.store.putRun({
          id: 'run',
          workstreamId: work.id,
          status: 'running',
          trigger: 'manual',
          started: NOW,
          summary: '',
          artifactIds: [],
        }),
      )
      const decisionWrite = await failed(() =>
        f.store.put(
          {
            ...work,
            activities: [ActivitySchema.parse({ id: 'decision', title: 'Approve scope?', kind: 'decision' })],
          },
          work.revision,
        ),
      )
      const creation = await failed(() => f.store.create({ id: 'linked', title: 'A new workstream' }, NOW))
      assert({
        given: 'artifact, run, decision and new-workstream folders replaced by symbolic links',
        should: 'refuse every redirected effect and preserve unrelated files',
        actual: [
          artifactWrite,
          artifactRead,
          runWrite,
          decisionWrite,
          creation,
          await readdir(outside),
          await readFile(path.join(outside, 'keep.txt'), 'utf8'),
        ],
        expected: [true, true, true, true, true, ['keep.txt'], 'Unrelated content'],
      })
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  }))

test('canvas and Sky state changes retain the effective day’s snapshot after midnight', () =>
  withFixture(async (f) => {
    let effectiveDay = '2025-03-15'
    const store = new WorkstreamStore(f.store.dir, f.store.stateDir, f.root, () => effectiveDay)
    let work = await store.create(
      {
        title: 'Atlas',
        activities: [
          ActivitySchema.parse({
            id: 'brief',
            title: 'Prepare brief',
            participation: [{ day: effectiveDay, title: 'Prepare brief', state: 'ready' }],
          }),
        ],
      },
      NOW,
    )
    work = await store.put(
      {
        ...work,
        activities: work.activities.map((activity) => ({
          ...activity,
          state: 'done' as const,
          result: 'Owner approved the brief.',
        })),
      },
      work.revision,
    )
    const completed = work.activities[0].participation[0]
    effectiveDay = '2025-03-16'
    work = await store.put(
      {
        ...work,
        activities: work.activities.map((activity) => ({
          ...activity,
          state: 'ready' as const,
          participation: [
            ...activity.participation,
            { day: effectiveDay, title: activity.title, state: 'ready' as const },
          ],
        })),
      },
      work.revision,
    )
    const grant = await store.getGrant(work.id)
    work = await store.commitRunEffect(
      {
        ...work,
        updated: `${effectiveDay} 09:00`,
        activities: work.activities.map((activity) => ({
          ...activity,
          state: 'waiting' as const,
          waitingFor: 'Owner review.',
        })),
      },
      work.revision,
      grant.revision,
      undefined,
      undefined,
      true,
    )
    const row = {
      text: 'Prepare brief',
      raw: `[Prepare brief](/workstreams/${work.id}?activity=brief)`,
      link: null,
      done: false,
    }
    const yesterday = await resolveWorkstreamDayItems(store, '2025-03-15', effectiveDay, [row])
    assert({
      given: 'a canvas completion yesterday and a Sky result today',
      should: 'write the effective day’s state while preserving yesterday’s completion',
      actual: [
        completed.state,
        Boolean(completed.reportedAt),
        work.activities[0].participation.map((entry) => entry.state),
        yesterday[0].done,
      ],
      expected: ['done', true, ['done', 'waiting'], true],
    })
  }))

test('identity timestamps retain real seconds and the local calendar date', () => {
  assert({
    given: 'a UTC instant after midnight that falls on the previous day in the owner timezone',
    should: 'format the local date and time through exact seconds',
    actual: workstreamIdentityTime('America/Chicago', '2025-03-16T04:30:42.987Z'),
    expected: '2025-03-15T23:30:42',
  })
})

test('readable creation names preserve title case, seconds, word boundaries and valid folder identities', () => {
  const long = readableWorkstreamId({ title: 'A'.repeat(200) }, LOCAL)
  assert({
    given: 'mixed case, accented text, long intentions and a short title',
    should: 'use up to six title words without filler, transliterate accents, and stay inside the identity limit',
    actual: [
      readableWorkstreamId({ title: TITLE }, LOCAL),
      readableWorkstreamId({ title: 'Agree the Café Pilot Scope and Review Launch' }, LOCAL),
      readableWorkstreamId({ title: 'Atlas' }, ID_NOW),
      readableWorkstreamId({ title: '✨', intent: 'Prepare the Atlas Pilot' }, LOCAL),
      readableWorkstreamId({ title: '✨' }, LOCAL),
      long.length,
      Id.safeParse(long).success,
      Id.safeParse(collidingWorkstreamId(long, 100)).success,
      collidingWorkstreamId(readableWorkstreamId({ title: 'Launch_the-Atlas_Pilot' }, LOCAL), 2),
    ],
    expected: [
      '2025-03-15_13-30-42_Launch-the-Atlas-Pilot',
      '2025-03-15_13-30-42_Agree-the-Cafe-Pilot-Scope-and',
      '2025-03-15_18-30-00_Atlas',
      '2025-03-15_13-30-42_Prepare-the-Atlas-Pilot',
      '2025-03-15_13-30-42_Project',
      96,
      true,
      true,
      '2025-03-15_13-30-42_Launch-the-Atlas-Pilot-2',
    ],
  })
})

test('default store creation uses exact local time for names and UTC for metadata', () =>
  withFixture(async (f) => {
    const earliestId = readableWorkstreamId({ title: TITLE }, workstreamIdentityTime())
    const earliestCreated = workstreamNow()
    const work = await f.store.create({ title: TITLE })
    const latestId = readableWorkstreamId({ title: TITLE }, workstreamIdentityTime())
    const latestCreated = workstreamNow()
    assert({
      given: 'a direct store creation without an injected timestamp',
      should: 'name work with the actual local creation second while retaining UTC storage timestamps',
      actual: [
        work.id >= earliestId && work.id <= latestId,
        work.created >= earliestCreated && work.created <= latestCreated,
        work.created === work.updated,
      ],
      expected: [true, true, true],
    })
  }))

test('concurrent creation allocates numeric suffixes only when an identity or existing folder collides', () =>
  withFixture(async (f) => {
    const base = readableWorkstreamId({ title: TITLE }, LOCAL)
    await mkdir(path.join(f.store.dir, base), { recursive: true })
    const other = new WorkstreamStore(f.store.dir, f.store.stateDir, f.root)
    const [first, second] = await Promise.all([
      f.store.create({ title: TITLE }, ID_NOW, { identityTime: LOCAL }),
      other.create({ title: TITLE }, ID_NOW, { identityTime: LOCAL }),
    ])
    const ids = [first.id, second.id].sort()
    await f.store.delete(first.id, first.revision, ID_NOW)
    await rename(path.join(f.store.dir, first.id), path.join(f.store.dir, 'Moved-Pilot'))
    const next = await f.store.create({ title: TITLE }, ID_NOW, { identityTime: LOCAL })
    assert({
      given: 'an occupied folder, parallel requests and a moved tombstone',
      should: 'reserve every existing identity while keeping all newly created folders distinct',
      actual: [ids, next.id, (await f.store.list()).length, (await f.store.report()).deleted.length],
      expected: [[`${base}-2`, `${base}-3`], `${base}-4`, 2, 1],
    })
  }))

test('creation retries survive restart, edits and folder movement without recreating deleted work', () =>
  withFixture(async (f) => {
    const options = { identityTime: LOCAL, operationId: 'capture:synthetic-request' }
    const [created, retried] = await Promise.all([
      f.store.create({ title: TITLE }, ID_NOW, options),
      f.store.create({ title: TITLE }, ID_NOW, options),
    ])
    const edited = await f.store.put(
      { ...created, title: 'Prepare the Atlas Launch', creationOperationId: 'cannot-replace-original' },
      created.revision,
    )
    await rename(path.join(f.store.dir, created.id), path.join(f.store.dir, 'Moved-Pilot'))
    const restarted = new WorkstreamStore(f.store.dir, f.store.stateDir, f.root)
    const lateRetry = await restarted.create({ title: 'A different retry title' }, '2025-03-16 09:00', {
      identityTime: '2025-03-16 04:00:07',
      operationId: options.operationId,
    })
    const found = await restarted.getByCreationOperation(options.operationId)
    await restarted.delete(lateRetry.id, lateRetry.revision, ID_NOW)
    const deletedRetry = await status(() => restarted.create({ title: TITLE }, ID_NOW, options))
    assert({
      given: 'parallel retries, later title and time changes, a restarted store, a renamed folder and deletion',
      should: 'retain the first accepted identity and creation operation, and reject resurrection',
      actual: [
        created.id === retried.id,
        edited.id === created.id,
        lateRetry.id === created.id,
        lateRetry.title,
        lateRetry.created,
        lateRetry.creationOperationId,
        lateRetry.path,
        found?.id,
        deletedRetry,
        (await restarted.list()).length,
        (await restarted.report()).deleted.length,
      ],
      expected: [
        true,
        true,
        true,
        'Prepare the Atlas Launch',
        ID_NOW,
        options.operationId,
        path.join('workstreams', 'Moved-Pilot', 'workstream.md'),
        created.id,
        409,
        0,
        1,
      ],
    })
  }))

test('explicit imported identities remain supported and copied operation receipts refuse ambiguous retries', () =>
  withFixture(async (f) => {
    const original = await f.store.create({ id: 'Imported-Atlas', title: TITLE }, ID_NOW, {
      operationId: 'import-atlas',
    })
    const copy = path.join(f.store.dir, 'Copied-Atlas', 'workstream.md')
    await mkdir(path.dirname(copy), { recursive: true })
    await writeFile(copy, await readFile(path.join(f.root, original.path), 'utf8'))
    const retried = await status(() => f.store.create({ title: TITLE }, ID_NOW, { operationId: 'import-atlas' }))
    assert({
      given: 'an explicit imported identity whose complete file was copied',
      should: 'retain the explicit ID and prevent a duplicate retry from choosing or replacing either copy',
      actual: [original.id, retried, (await f.store.report()).errors.length],
      expected: ['Imported-Atlas', 409, 4],
    })
  }))

test('new work follows a moved group rather than the origin or a distant outlier', () => {
  const group = [
    { x: -8000, y: 5000 },
    { x: -7440, y: 5000 },
    { x: -8000, y: 5179 },
  ]
  const occupied = [...group, { x: 40000, y: -30000 }]
  const position = nextWorkstreamPosition(occupied)
  assert({
    given: 'three arranged cards far from the origin and one distant outlier',
    should: 'stay aligned beside the nearby group without overlapping any existing card',
    actual: [
      group.some(
        (point) =>
          (position.x === point.x && Math.abs(position.y - point.y) === CARD_HEIGHT + 75) ||
          (position.y === point.y && Math.abs(position.x - point.x) === CARD_WIDTH + 80),
      ),
      occupied.every(
        (point) => Math.abs(point.x - position.x) >= CARD_WIDTH || Math.abs(point.y - position.y) >= CARD_HEIGHT,
      ),
    ],
    expected: [true, true],
  })
})

test('new work finds free space around a densely arranged group', () => {
  const occupied = Array.from({ length: 25 }, (_, index) => ({ x: (index % 5) * 500, y: Math.floor(index / 5) * 120 }))
  const before = JSON.stringify(occupied)
  const position = nextWorkstreamPosition(occupied)
  assert({
    given: 'a group with less clearance between its cards than new placements use',
    should: 'find an outside neighbor with clearance without moving existing cards',
    actual: [
      occupied.every(
        (point) =>
          Math.abs(point.x - position.x) >= CARD_WIDTH + 40 || Math.abs(point.y - position.y) >= CARD_HEIGHT + 40,
      ),
      JSON.stringify(occupied) === before,
      position.x >= -560 && position.x <= 2560 && position.y >= -179 && position.y <= 659,
    ],
    expected: [true, true, true],
  })
})

test('a child stays near its parent while still avoiding the other work', () => {
  const parent = { x: 9000, y: -4000 }
  const group = [{ x: 0, y: 0 }, { x: 560, y: 0 }, { x: 0, y: 179 }, parent]
  assert({
    given: 'a parent separated from the general group',
    should: 'put its child in the adjacent free slot',
    actual: nextWorkstreamPosition(group, [parent]),
    expected: { x: 9560, y: -4000 },
  })
})

test('the first workstream starts at the origin', () => {
  assert({
    given: 'no existing work',
    should: 'start a new group',
    actual: nextWorkstreamPosition([]),
    expected: { x: 0, y: 0 },
  })
})
