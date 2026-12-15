import { access, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import Automation from '#shared/models/Automation/mod.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { resolveWorkstreamFile } from './files.ts'
import { planWorkstreamPurge, writeWorkstreamPurge } from './purge.ts'
import { setupWorkstreams, workstreamsCharter } from './setup.ts'
import { createWorkstreamStorage } from './storage.ts'
import { WorkstreamStore } from './store.ts'
import { ActivitySchema, SkySchema } from './types.ts'

const NOW = '2025-03-15 12:00'
const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  )
const rejected = (run: () => Promise<unknown>): Promise<boolean> =>
  run().then(
    () => false,
    () => true,
  )

async function withTempDir(prefix: string, run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), prefix))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function withStorageFixture(
  run: (f: {
    root: string
    config: { DIR_BASE: string; DIR_STATE: string }
    storage: ReturnType<typeof createWorkstreamStorage>
    legacy: WorkstreamStore
    current: WorkstreamStore
  }) => Promise<void>,
): Promise<void> {
  await withTempDir('sky-workstream-storage-', async (root) => {
    const config = { DIR_BASE: path.join(root, 'Notebook #1'), DIR_STATE: path.join(root, 'state') }
    const storage = createWorkstreamStorage(config)
    const legacy = new WorkstreamStore(storage.legacyDir, storage.stateDir, config.DIR_BASE)
    const current = new WorkstreamStore(
      storage.dir,
      storage.stateDir,
      config.DIR_BASE,
      () => '2025-03-15',
      storage.contentRoot,
      storage.initialize,
    )
    await run({ root, config, storage, legacy, current })
  })
}

async function withContentFixture(
  run: (f: {
    root: string
    notebook: string
    state: string
    content: string
    store: WorkstreamStore
    restart: () => WorkstreamStore
  }) => Promise<void>,
): Promise<void> {
  await withTempDir('sky-workstream-content-', async (root) => {
    const notebook = path.join(root, 'notebook')
    const state = path.join(root, 'state')
    const content = path.join(state, 'content')
    await mkdir(path.join(notebook, 'time'), { recursive: true })
    await writeFile(path.join(notebook, 'time', 'pilot.md'), 'The original pilot source.')
    const restart = () =>
      new WorkstreamStore(path.join(content, 'workstreams'), state, notebook, () => NOW.slice(0, 10), content)
    await run({ root, notebook, state, content, store: restart(), restart })
  })
}

test('workstream storage moves the complete file tree and its charter while retaining logical paths and permissions', () =>
  withStorageFixture(async (f) => {
    const work = await f.legacy.create(
      {
        id: 'atlas-pilot',
        title: 'Atlas pilot',
        outcome: 'Launch the pilot.',
        activities: [ActivitySchema.parse({ id: 'scope', kind: 'decision', title: 'Choose the scope' })],
      },
      NOW,
    )
    const owned = [
      work.path,
      work.activities[0]!.decisionPath!,
      'workstreams/atlas-pilot/runs/mock-run.md',
      'workstreams/atlas-pilot/artifacts/notes.txt',
      'workstreams/atlas-pilot/deliveries/mock-delivery.md',
      'workstreams/.purged/mock-removed.json',
      'workstreams/atlas-pilot/.private-sidecar',
    ]
    for (const relative of owned.slice(2))
      await atomicWrite(path.join(f.config.DIR_BASE, relative), `Retain bytes for ${relative}.\n`)
    // The hidden receipt is copied as opaque content, even when it is not a readable domain record.
    await atomicWrite(
      path.join(f.config.DIR_BASE, 'automations', 'Review-Ongoing-Work.md'),
      '---\nrun: workstreams:scan\nevery: 17m\nstatus: paused\n---\nKeep this schedule.\n',
    )
    await atomicWrite(
      path.join(f.config.DIR_BASE, 'automations', 'daily-summary.md'),
      '---\nrun: day:summarize\nevery: 1d\n---\nKeep in the notebook.\n',
    )
    await atomicWrite(path.join(f.storage.stateDir, 'layout.json'), '{"atlas-pilot":{"x":900,"y":200}}')
    await atomicWrite(path.join(f.storage.stateDir, 'permissions', 'atlas-pilot.json'), '{"mode":"off"}')
    const before = await Promise.all(
      owned.map(async (relative) => hash(await readFile(path.join(f.config.DIR_BASE, relative)))),
    )
    await Promise.all([f.storage.initialize(), f.storage.initialize()])
    const after = await Promise.all(
      owned.map(async (relative) => hash(await readFile(path.join(f.storage.contentRoot, relative)))),
    )
    assert({
      given:
        'records, decisions, run history, artifacts, delivery receipts, hidden sidecars and a renamed paused charter',
      should: 'move every owned file byte-for-byte while retaining machine state and unrelated notebook automations',
      actual: [
        after,
        await exists(f.storage.legacyDir),
        await exists(path.join(f.config.DIR_BASE, 'automations', 'Review-Ongoing-Work.md')),
        await exists(path.join(f.storage.automationsDir, 'Review-Ongoing-Work.md')),
        await exists(path.join(f.config.DIR_BASE, 'automations', 'daily-summary.md')),
        await readFile(path.join(f.storage.stateDir, 'layout.json'), 'utf8'),
        await readFile(path.join(f.storage.stateDir, 'permissions', 'atlas-pilot.json'), 'utf8'),
      ],
      expected: [before, false, false, true, true, '{"atlas-pilot":{"x":900,"y":200}}', '{"mode":"off"}'],
    })
    await createWorkstreamStorage(f.config).initialize()
  }))

test('the state-backed store initializes migration before reading or writing and retains the record revision', () =>
  withStorageFixture(async (f) => {
    const original = await f.legacy.create(
      {
        id: 'atlas-pilot',
        title: 'Atlas pilot',
        activities: [ActivitySchema.parse({ id: 'scope', kind: 'decision', title: 'Choose the scope' })],
      },
      NOW,
    )
    const migrated = await f.current.get(original.id)
    const created = await f.current.create({ id: 'widget-launch', title: 'Widget launch' }, NOW)
    assert({
      given: 'a first read followed by a creation with records still in the notebook',
      should: 'migrate before taking writer locks, preserve existing identity and revision, and create only in state',
      actual: [
        migrated,
        await exists(path.join(f.storage.contentRoot, created.path)),
        await exists(f.storage.legacyDir),
      ],
      expected: [original, true, false],
    })
  }))

test('workstream migration refuses conflicting copies before removing any original and retries after repair', () =>
  withStorageFixture(async (f) => {
    const source = path.join(f.storage.legacyDir, 'atlas', 'workstream.md')
    const target = path.join(f.storage.dir, 'atlas', 'workstream.md')
    await atomicWrite(source, 'Original notes.\n')
    await atomicWrite(target, 'Different notes.\n')
    assert({
      given: 'different existing source and destination content',
      should: 'keep both versions without overwriting either',
      actual: [
        await rejected(() => f.storage.initialize()),
        await readFile(source, 'utf8'),
        await readFile(target, 'utf8'),
      ],
      expected: [true, 'Original notes.\n', 'Different notes.\n'],
    })
    await writeFile(target, 'Original notes.\n')
    await f.storage.initialize()
    assert({
      given: 'the conflict repaired to identical bytes',
      should: 'resume safely and remove only the identical original',
      actual: [await exists(f.storage.legacyDir), await readFile(target, 'utf8')],
      expected: [false, 'Original notes.\n'],
    })
  }))

test('workstream migration refuses a symlink without touching its target', () =>
  withStorageFixture(async (f) => {
    const external = path.join(f.root, 'external.md')
    await writeFile(external, 'Shared source.\n')
    await mkdir(f.storage.legacyDir, { recursive: true })
    await symlink(external, path.join(f.storage.legacyDir, 'linked.md'))
    assert({
      given: 'a symlink inside the collection',
      should: 'leave the source and link untouched instead of moving external content',
      actual: [
        await rejected(() => f.storage.initialize()),
        await exists(f.storage.legacyDir),
        await readFile(external, 'utf8'),
      ],
      expected: [true, true, 'Shared source.\n'],
    })
  }))

test('migration preserves both files when a canonical decision was relocated outside the collection', () =>
  withStorageFixture(async (f) => {
    await atomicWrite(
      path.join(f.config.DIR_BASE, 'decisions/atlas-scope.md'),
      '---\nworkstream: atlas-pilot\nactivity: scope\n---\n',
    )
    const original = await f.legacy.create(
      {
        id: 'atlas-pilot',
        title: 'Atlas pilot',
        activities: [
          ActivitySchema.parse({
            id: 'scope',
            kind: 'decision',
            title: 'Choose the scope',
            decisionPath: 'workstreams/../decisions/atlas-scope.md',
          }),
        ],
      },
      NOW,
    )
    assert({
      given: 'a legacy decision document outside workstreams/',
      should: 'stop before moving its record and losing the decision reference',
      actual: [
        await rejected(() => f.storage.initialize()),
        await exists(path.join(f.config.DIR_BASE, original.path)),
        await exists(path.join(f.config.DIR_BASE, 'decisions/atlas-scope.md')),
        await exists(f.storage.dir),
      ],
      expected: [true, true, true, false],
    })
  }))

test('migration does not silently leave behind duplicate Workstreams automation charters', () =>
  withStorageFixture(async (f) => {
    const charter = '---\nrun: workstreams:scan\nevery: 5m\n---\nReview work.\n'
    const first = path.join(f.config.DIR_BASE, 'automations', 'workstreams.md')
    const second = path.join(f.config.DIR_BASE, 'automations', 'nested', 'workstreams.md')
    await atomicWrite(first, charter)
    await atomicWrite(second, charter)
    assert({
      given: 'two Workstreams charters with the same scheduler name',
      should: 'stop instead of reporting success with owned files still in the notebook',
      actual: [
        await rejected(() => f.storage.initialize()),
        await exists(first),
        await exists(second),
        await exists(f.storage.automationsDir),
      ],
      expected: [true, true, true, false],
    })
  }))

test('separate content storage keeps records, canonical decisions, artifacts and runs out of the notebook', () =>
  withContentFixture(async (f) => {
    let work = await f.store.create(
      {
        id: 'atlas',
        title: 'Atlas pilot',
        notes: 'Coordinate the pilot.',
        sources: [{ id: 'pilot', path: 'time/pilot.md', label: 'Pilot notes', sensitive: false }],
        activities: [ActivitySchema.parse({ id: 'scope', title: 'Agree scope', kind: 'decision' })],
      },
      NOW,
    )
    const initial = work
    const decisionPath = work.activities[0]!.decisionPath!
    const decisionFile = path.join(f.content, decisionPath)
    const decision = Document.fromMarkdown(await readFile(decisionFile, 'utf8'))
    await writeFile(
      decisionFile,
      new Document({ ...decision.yaml, summary: 'Agree a smaller scope' }, 'Owner context.').toMarkdown(),
    )
    work = (await f.store.get(work.id))!
    const artifact = {
      id: 'brief',
      title: 'Pilot brief',
      kind: 'draft' as const,
      created: NOW,
      path: 'workstreams/atlas/artifacts/brief.md',
    }
    await f.store.writeArtifact(work.id, artifact, 'Prepared brief.')
    work = await f.store.put({ ...work, artifacts: [artifact] }, work.revision)
    await f.store.putRun({
      id: 'review',
      workstreamId: work.id,
      status: 'completed',
      trigger: 'manual',
      started: NOW,
      summary: 'Prepared a brief.',
      artifactIds: [artifact.id],
    })
    work = await f.store.configureSky(work.id, SkySchema.parse({ mode: 'assist' }), work.revision)
    const restarted = f.restart()
    const saved = (await restarted.get(work.id))!
    assert({
      given: 'state-backed work with an editable decision, generated brief, run and notebook source',
      should: 'retain logical references and restart behavior while leaving the notebook untouched',
      actual: [
        saved.path,
        decisionPath,
        initial.revision !== saved.revision,
        saved.activities[0]!.title,
        saved.activities[0]!.notes.trim(),
        (await restarted.readArtifact(work.id, artifact.id)).content.trim(),
        (await restarted.runs(work.id)).map((run) => run.id),
        await restarted.resolveFile(saved.path),
        await restarted.resolveFile('time/pilot.md'),
        await readdir(f.notebook),
        await readFile(path.join(f.notebook, 'time', 'pilot.md'), 'utf8'),
      ],
      expected: [
        'workstreams/atlas/workstream.md',
        'workstreams/atlas/decisions/scope.md',
        true,
        'Agree a smaller scope',
        'Owner context.',
        'Prepared brief.',
        ['review'],
        path.join(f.content, saved.path),
        path.join(f.notebook, 'time', 'pilot.md'),
        ['time'],
        'The original pilot source.',
      ],
    })
  }))

test('logical references choose one storage root and reject traversal or symlink escape without notebook fallback', () =>
  withContentFixture(async (f) => {
    const work = await f.store.create({ id: 'atlas', title: 'Atlas pilot' }, NOW)
    await mkdir(path.join(f.notebook, 'workstreams', 'atlas'), { recursive: true })
    await writeFile(path.join(f.notebook, work.path), 'A stale notebook copy.')
    await writeFile(path.join(f.notebook, 'workstreams', 'atlas', 'only-notebook.md'), 'Do not fall back here.')
    await symlink(path.join(f.notebook, 'time', 'pilot.md'), path.join(f.content, 'workstreams', 'atlas', 'linked.md'))
    await symlink(path.join(f.content, work.path), path.join(f.notebook, 'time', 'linked.md'))
    const forbidden = [
      '../state/content/workstreams/atlas/workstream.md',
      'workstreams/../../notebook/time/pilot.md',
      'time/../workstreams/atlas/workstream.md',
      path.join(f.content, work.path),
      'workstreams/atlas/only-notebook.md',
      'workstreams/atlas/linked.md',
      'time/linked.md',
    ]
    assert({
      given: 'a stale notebook copy, notebook-only owned path, traversal attempts and cross-root symlinks',
      should: 'resolve owned paths only in content storage and reject every escape or fallback',
      actual: [
        await resolveWorkstreamFile(f.notebook, f.content, `./${work.path}`),
        await Promise.all(forbidden.map((relative) => rejected(() => f.store.resolveFile(relative)))),
        await readFile(path.join(f.notebook, work.path), 'utf8'),
      ],
      expected: [path.join(f.content, work.path), forbidden.map(() => true), 'A stale notebook copy.'],
    })
  }))

test('state-backed delete, restore and purge preserve notebook evidence and shared owned sources', () =>
  withContentFixture(async (f) => {
    const parent = await f.store.create(
      {
        id: 'atlas',
        title: 'Atlas pilot',
        activities: [ActivitySchema.parse({ id: 'scope', title: 'Agree scope', kind: 'decision' })],
      },
      NOW,
    )
    const artifact = {
      id: 'brief',
      title: 'Shared brief',
      kind: 'draft' as const,
      created: NOW,
      path: 'workstreams/atlas/artifacts/brief.md',
    }
    await f.store.writeArtifact(parent.id, artifact, 'Shared evidence.')
    const child = await f.store.create(
      {
        id: 'widget',
        title: 'Widget launch',
        sources: [
          { id: 'brief', path: artifact.path, label: 'Shared brief', sensitive: false },
          { id: 'pilot', path: 'time/pilot.md', label: 'Pilot notes', sensitive: false },
        ],
      },
      NOW,
    )
    const first = await f.store.delete(parent.id, parent.revision, NOW)
    const restored = await f.restart().restore(parent.id, first.revision, NOW)
    const receipt = await f.store.delete(parent.id, restored.revision, NOW)
    const plan = await planWorkstreamPurge(
      f.content,
      f.state,
      {
        ...restored,
        deletion: { id: receipt.revision, at: NOW, previousRevision: restored.revision },
      },
      [child],
      f.notebook,
    )
    await writeWorkstreamPurge(f.content, f.store.dir, {
      ...plan,
      pending: {
        ...plan.pending!,
        files: plan.pending!.files.map((file) => ({ ...file, area: file.area === 'content' ? 'notebook' : file.area })),
      },
    })
    await f.restart().purge(parent.id, receipt.revision)
    assert({
      given: 'a restored workstream with a shared source and a pending purge that uses the old notebook-area label',
      should:
        'remove exclusively owned content while keeping shared evidence, notebook notes and purge retry protection',
      actual: [
        await readOptional(path.join(f.content, parent.path)),
        await readOptional(path.join(f.content, parent.activities[0]!.decisionPath!)),
        (await readFile(await f.store.resolveFile(artifact.path), 'utf8')).includes('Shared evidence.'),
        (await f.restart().list()).map((item) => item.id),
        await f.restart().purge(parent.id, receipt.revision),
        await readdir(f.notebook),
        await readFile(path.join(f.notebook, 'time', 'pilot.md'), 'utf8'),
      ],
      expected: [
        undefined,
        undefined,
        true,
        [child.id],
        { id: parent.id, revision: receipt.revision },
        ['time'],
        'The original pilot source.',
      ],
    })
  }))

test('the store initializes storage before entering its own writer lock', () =>
  withContentFixture(async (f) => {
    let initialized: Promise<void> | undefined
    let prepared = false
    const initialize = () =>
      (initialized ??= withLock(path.join(f.state, 'write.lock'), async () => {
        prepared = true
      }))
    const store = new WorkstreamStore(f.store.dir, f.state, f.notebook, () => NOW.slice(0, 10), f.content, initialize)
    const work = await store.create({ id: 'atlas', title: 'Atlas pilot' }, NOW)
    const found = await store.getByCreationOperation('missing')
    assert({
      given: 'an initializer that must acquire the same writer lock used by creation',
      should: 'complete initialization before writing and keep later reads usable without deadlocking',
      actual: [prepared, work.path, (await store.list()).length, found],
      expected: [true, 'workstreams/atlas/workstream.md', 1, null],
    })
  }))

test('workstream setup uses the existing scheduler and preserves an existing pause', () =>
  withTempDir('sky-workstreams-setup-', async (root) => {
    const dir = path.join(root, 'automations')
    const state = path.join(root, 'state')
    const first = await setupWorkstreams(dir, state, '2025-03-15')
    const file = path.join(state, 'automations', 'workstreams.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('status: active', 'status: paused'))
    const second = await setupWorkstreams(dir, state, '2025-03-16')
    const charter = Automation.fromMarkdown(await readFile(file, 'utf8'), 'workstreams')
    assert({
      given: 'setup called twice with a user pause in between',
      should: 'preserve the ordinary system charter and its pause',
      actual: [
        first.created,
        second.created,
        charter.run,
        charter.kind,
        charter.status,
        charter.unknownKeys,
        await readOptional(path.join(dir, 'workstreams.md')),
      ],
      expected: [true, false, 'workstreams:scan', 'system', 'paused', [], undefined],
    })
  }))

test('workstream setup discovers a renamed paused legacy charter during migration without creating another', () =>
  withTempDir('sky-workstreams-setup-', async (root) => {
    const dir = path.join(root, 'notebook', 'automations')
    const state = path.join(root, 'state')
    await mkdir(path.join(dir, 'system'), { recursive: true })
    const contents = workstreamsCharter('2025-03-15').replace('status: active', 'status: paused')
    const file = path.join(dir, 'system', 'review-work.md')
    await writeFile(file, contents)
    const result = await setupWorkstreams(dir, state, '2025-03-16')
    assert({
      given: 'an existing renamed workstream charter paused in the notebook',
      should: 'preserve its identity and exact contents instead of enabling a replacement',
      actual: [
        result,
        await readFile(file, 'utf8'),
        await readOptional(path.join(state, 'automations', 'workstreams.md')),
      ],
      expected: [{ created: false, name: 'review-work' }, contents, undefined],
    })
  }))
