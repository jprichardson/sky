import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { CaptureRequest, CaptureResponse } from '#lib/workstreams/captureTypes.ts'
import { CARD_HEIGHT, CARD_WIDTH, defaultWorkstreamPosition } from '#lib/workstreams/layout.ts'
import { syncNotebookProjects } from '#lib/workstreams/notebookProjects.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import {
  ActivitySchema,
  SkySchema,
  type WorkstreamDeletionReceipt,
  type WorkstreamRecord,
  type WorkstreamReport,
} from '#lib/workstreams/types.ts'
import { assert, test } from '#test'
import { createWorkstreamRoutes, type WorkstreamsRoutesOptions } from './mod.ts'

const NOW = '2025-03-15 12:00'
type Created = WorkstreamRecord & { position: WorkstreamReport['layout'][string] }

interface FixtureOptions {
  capture?: WorkstreamsRoutesOptions['capture']
  syncProjects?: (store: WorkstreamStore, projectsDir: string) => Promise<never>
  withProjectsDir?: boolean
}

async function fixture(options: FixtureOptions = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-route-'))
  const notebook = options.withProjectsDir ? path.join(root, 'notebook') : root
  const projectsDir = path.join(notebook, 'projects')
  const store = options.withProjectsDir
    ? new WorkstreamStore(
        path.join(root, 'state', 'content', 'workstreams'),
        path.join(root, 'state'),
        notebook,
        undefined,
        path.join(root, 'state', 'content'),
      )
    : new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root)

  const makeApp = () =>
    createWorkstreamRoutes({
      store,
      now: () => NOW,
      today: () => NOW.slice(0, 10),
      capture: options.capture,
      automation: async () => null,
      setup: async () => ({}),
      draft: async () => ({ title: 'Atlas pilot' }),
      run: async (id) => ({
        id: 'run',
        workstreamId: id,
        status: 'nothing',
        trigger: 'manual',
        started: NOW,
        summary: '',
        artifactIds: [],
      }),
      planDay: async (id) => (await store.get(id))!,
      ...(options.withProjectsDir
        ? {
            syncProjects: (place) =>
              options.syncProjects
                ? options.syncProjects(store, projectsDir)
                : syncNotebookProjects({ store, projectsDir, now: () => NOW, place }),
          }
        : {}),
    })
  const app = makeApp()
  const send = (
    url: string,
    data: unknown,
    {
      method = 'POST',
      origin,
      signal,
      json = true,
    }: { method?: string; origin?: string; signal?: AbortSignal; json?: boolean } = {},
  ) =>
    app.request(url, {
      method,
      headers: {
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(origin ? { Origin: origin } : {}),
      },
      body: JSON.stringify(data),
      signal,
    })
  const create = async (body: unknown): Promise<Created> => {
    const response = await send('/create', body)
    if (response.status !== 201 && response.status !== 200) throw new Error(await response.text())
    return response.json()
  }
  const report = async () => (await (await makeApp().request('/status')).json()) as WorkstreamReport
  return {
    root,
    projectsDir,
    store,
    app,
    send,
    create,
    report,
    clean: () => rm(root, { recursive: true, force: true }),
  }
}

test('partial edits retain activities and layout/color updates validate input without changing work revision', async () => {
  const f = await fixture()
  try {
    const work = await f.store.create(
      {
        title: 'Atlas',
        outcome: 'Agree scope',
        state: 'active',
        activities: [ActivitySchema.parse({ id: 'scope', title: 'Prepare scope' })],
      },
      NOW,
    )
    const unplaced = await f.store.create({ title: 'Widget scope' }, NOW)
    const edited = await f.send(
      `/${work.id}`,
      { revision: work.revision, patch: { title: 'Atlas pilot' } },
      { method: 'PUT' },
    )
    const updated = (await edited.json()) as WorkstreamRecord
    await f.send('/layout', { id: work.id, x: 20, y: 40, order: 2, color: 'mint' }, { method: 'PUT' })
    const moved = await f.send('/layout', { id: work.id, x: 120, y: -80 }, { method: 'PUT' })
    const recolored = await f.send('/layout', { id: work.id, color: 'violet' }, { method: 'PUT' })
    const layoutText = await readFile(path.join(f.store.stateDir, 'layout.json'), 'utf8')
    const invalidColor = await f.send('/layout', { id: work.id, color: 'chartreuse' }, { method: 'PUT' })
    const missingPos = await f.send('/layout', { id: unplaced.id, color: 'orange' }, { method: 'PUT' })
    const missingWork = await f.send('/layout', { id: 'missing', x: 0, y: 0, color: 'yellow' }, { method: 'PUT' })
    const after = (await f.store.get(work.id))!
    assert({
      given: 'a partial title edit followed by valid and invalid layout/color writes',
      should:
        'keep omitted work and layout fields intact, reject invalid writes before mutating disk, and keep revision unchanged',
      actual: [
        edited.status,
        updated.outcome,
        updated.activities.length,
        moved.status,
        recolored.status,
        after.revision === updated.revision,
        (await f.report()).layout[work.id],
        invalidColor.status,
        missingPos.status,
        missingWork.status,
        (await readFile(path.join(f.store.stateDir, 'layout.json'), 'utf8')) === layoutText,
      ],
      expected: [
        200,
        'Agree scope',
        1,
        200,
        200,
        true,
        { x: 120, y: -80, order: 2, color: 'violet' },
        400,
        400,
        404,
        true,
      ],
    })
  } finally {
    await f.clean()
  }
})

test('context updates are idempotent across sequential and concurrent retries while rejecting altered or stale writes', async () => {
  const f = await fixture()
  try {
    const work = await f.store.create({ title: 'Atlas', notes: 'Initial intention.' }, NOW)
    const body = { revision: work.revision, text: '  The pilot scope is approved.\n', operationId: 'context-update' }
    const [first, concurrent] = await Promise.all([
      f.send(`/${work.id}/context`, body),
      f.send(`/${work.id}/context`, body),
    ])
    const saved = (await f.store.get(work.id))!
    const later = await f.store.put({ ...saved, outcome: 'Complete the smaller pilot.' }, saved.revision)
    const retried = await f.send(`/${work.id}/context`, { ...body, text: body.text.trim() })
    const replay = (await retried.json()) as WorkstreamRecord
    const altered = await f.send(`/${work.id}/context`, { ...body, revision: later.revision, text: 'Rejected.' })
    const staleNew = await f.send(`/${work.id}/context`, { ...body, operationId: 'another-update' })
    const legacyStale = await f.send(`/${work.id}/context`, { revision: work.revision, text: body.text })
    const current = (await f.store.get(work.id))!
    assert({
      given: 'simultaneous and later retries of one context operation alongside altered and stale requests',
      should:
        'persist the note once, return the latest work on replay, and reject altered or unrelated stale writes with 409',
      actual: [
        [first.status, concurrent.status, retried.status],
        replay.revision === later.revision,
        replay.outcome,
        [altered.status, staleNew.status, legacyStale.status],
        current.revision === later.revision,
        current.notes.trim(),
        current.history
          .filter((entry) => entry.kind === 'context')
          .map(({ operationId, summary }) => ({ operationId, summary })),
      ],
      expected: [
        [200, 200, 200],
        true,
        'Complete the smaller pilot.',
        [409, 409, 409],
        true,
        'Initial intention.\n\nThe pilot scope is approved.',
        [{ operationId: 'context-update', summary: 'The pilot scope is approved.' }],
      ],
    })
  } finally {
    await f.clean()
  }
})

test('routes reject foreign origins and stale decision resolutions', async () => {
  const f = await fixture()
  try {
    const work = await f.store.create(
      { title: 'Atlas', activities: [ActivitySchema.parse({ id: 'choose', title: 'Choose scope', kind: 'decision' })] },
      NOW,
    )
    const foreign = await f.send('/create', { title: 'Uninvited work' }, { origin: 'https://example.com' })
    const stale = await f.send(`/${work.id}/activities/choose/resolve`, { revision: 'stale', result: 'Small scope' })
    const good = await f.send(`/${work.id}/activities/choose/resolve`, {
      revision: work.revision,
      result: 'Small scope',
    })
    assert({
      given: 'a foreign origin, a stale revision, and a current decision resolution',
      should: 'reject foreign (403) and stale (409) requests and persist only the valid resolution',
      actual: [foreign.status, stale.status, good.status, (await f.store.get(work.id))!.activities[0].result],
      expected: [403, 409, 200, 'Small scope'],
    })
  } finally {
    await f.clean()
  }
})

test('capture validates input before AI, forwards cancellation read-only, and reports failures honestly', async () => {
  const preview: CaptureResponse = {
    title: 'Expand the Atlas pilot',
    outcome: 'Bring more customers into the pilot.',
    understanding: 'Two customers are evaluating the pilot.',
    horizon: 'few-weeks',
    horizonLabel: 'A few weeks',
    question: null,
    sources: [{ id: 'context-123', path: 'time/pilot-notes.md', label: 'Pilot notes' }],
    contextLimited: false,
  }
  let calls = 0
  let received: CaptureRequest | undefined
  let aborted = false
  const outcomes: Array<CaptureResponse | Error | DOMException> = [
    preview,
    preview,
    new Error('Connect a model account to continue.'),
    new DOMException('Timed out', 'TimeoutError'),
    { ...preview, title: '' },
  ]
  const f = await fixture({
    capture: async (input, signal) => {
      calls++
      received = input
      aborted = signal?.aborted ?? false
      const next = outcomes.shift()
      if (next instanceof Error || next instanceof DOMException) throw next
      return next ?? preview
    },
  })
  const unavailable = await fixture()
  try {
    const answer = { field: 'timing', question: 'When?', answer: 'A few weeks' }
    const rejected = await Promise.all([
      f.send('/capture', { intent: 'Atlas' }, { origin: 'https://example.com' }),
      f.send('/capture', { intent: 'Atlas' }, { json: false }),
      f.send('/capture', { intent: '  ' }),
      f.send('/capture', { intent: 'Atlas', horizon: 'next-year' }),
      f.send('/capture', { intent: 'Atlas', answers: [answer, answer, answer, answer] }),
      f.send('/capture', { intent: 'Atlas', answers: [{ ...answer, field: 'tasks' }] }),
    ])
    const rejectedCalls = calls

    const ok = await f.send('/capture', { intent: '  Expand the Atlas pilot.  ', horizon: 'few-weeks' })
    const controller = new AbortController()
    controller.abort()
    await f.send('/capture', { intent: 'Canceled.' }, { signal: controller.signal })
    const canceledReceived = received
    const canceledAborted = aborted
    const providerErr = await f.send('/capture', { intent: 'Atlas' })
    const timeoutErr = await f.send('/capture', { intent: 'Atlas' })
    const badModel = await f.send('/capture', { intent: 'Atlas' })
    const noHandler = await unavailable.send('/capture', { intent: 'Atlas' })

    assert({
      given:
        'invalid capture payloads, a valid + canceled call, provider/timeout/invalid-model failures, and no handler',
      should:
        'block bad payloads before AI, forward AbortSignal read-only, and return honest 503 messages without saving work',
      actual: [
        rejected.map((r) => r.status),
        rejectedCalls,
        ok.status,
        await ok.json(),
        canceledReceived,
        canceledAborted,
        [providerErr.status, timeoutErr.status, badModel.status, noHandler.status],
        ((await providerErr.json()) as { message: string }).message,
        ((await timeoutErr.json()) as { message: string }).message.includes('has not been saved'),
        ((await badModel.json()) as { message: string }).message.includes('has not been saved'),
        (await f.store.list()).length,
      ],
      expected: [
        [403, 400, 400, 400, 400, 400],
        0,
        200,
        preview,
        { intent: 'Canceled.', answers: [] },
        true,
        [503, 503, 503, 503],
        'Connect a model account to continue.',
        true,
        true,
        0,
      ],
    })
  } finally {
    await f.clean()
    await unavailable.clean()
  }
})

test('deletion, undo, and purge enforce origin/revision checks and idempotent retries', async () => {
  const f = await fixture()
  try {
    let work = await f.store.create({ title: 'Atlas launch' }, NOW)
    work = await f.store.configureSky(work.id, SkySchema.parse({ mode: 'assist' }), work.revision)
    await f.send('/layout', { id: work.id, x: 120, y: -40, order: 3 }, { method: 'PUT' })

    const foreignDel = await f.send(
      `/${work.id}/delete`,
      { revision: work.revision },
      { origin: 'https://example.com' },
    )
    const badDel = await f.send(`/${work.id}/delete`, {}, { json: false })
    const staleDel = await f.send(`/${work.id}/delete`, { revision: 'stale' })
    const removed = await f.send(`/${work.id}/delete`, { revision: work.revision })
    const receipt = (await removed.json()) as WorkstreamDeletionReceipt
    const retryDel = await f.send(`/${work.id}/delete`, { revision: work.revision })
    const hidden = await f.app.request(`/${work.id}`)
    const wrongUndo = await f.send(`/${work.id}/restore`, { revision: 'other' })
    const restoredResp = await f.send(`/${work.id}/restore`, { revision: receipt.revision })
    const restored = (await restoredResp.json()) as WorkstreamRecord
    const restoredReport = await f.report()

    const activePurge = await f.send(`/${work.id}/purge`, { revision: receipt.revision })
    const deletedAgain = (await (
      await f.send(`/${work.id}/delete`, { revision: restored.revision })
    ).json()) as WorkstreamDeletionReceipt
    const foreignPurge = await f.send(
      `/${work.id}/purge`,
      { revision: deletedAgain.revision },
      { origin: 'https://example.com' },
    )
    const stalePurge = await f.send(`/${work.id}/purge`, { revision: receipt.revision })
    const badPurge = await f.send(`/${work.id}/purge`, {})
    const purged = await f.send(`/${work.id}/purge`, { revision: deletedAgain.revision })
    const retryPurge = await f.send(`/${work.id}/purge`, { revision: deletedAgain.revision })
    const undoAfterPurge = await f.send(`/${work.id}/restore`, { revision: deletedAgain.revision })
    const purgedReport = await f.report()

    assert({
      given: 'delete, undo, and permanent purge flows with origin, schema, revision, and retry cases',
      should: 'guard writes, restore layout with Sky off on undo, and remove undo while keeping purge idempotent',
      actual: [
        [foreignDel.status, badDel.status, staleDel.status, removed.status, hidden.status],
        await retryDel.json(),
        [wrongUndo.status, restoredResp.status, restored.sky.mode, restoredReport.layout[work.id]],
        [
          activePurge.status,
          foreignPurge.status,
          stalePurge.status,
          badPurge.status,
          purged.status,
          retryPurge.status,
          undoAfterPurge.status,
        ],
        await purged.json(),
        await retryPurge.json(),
        [purgedReport.items.length, purgedReport.deleted?.length ?? 0],
      ],
      expected: [
        [403, 400, 409, 200, 404],
        receipt,
        [409, 200, 'off', { x: 120, y: -40, order: 3 }],
        [409, 403, 409, 400, 200, 200, 409],
        { id: work.id, revision: deletedAgain.revision },
        { id: work.id, revision: deletedAgain.revision },
        [0, 0],
      ],
    })
  } finally {
    await f.clean()
  }
})

test('creation persists adjacent placement, freezes legacy fallback slots, deduplicates concurrent creates, and recovers missing layout', async () => {
  const f = await fixture()
  try {
    const legacyA = await f.store.create({ id: 'legacy-atlas', title: 'Atlas pilot' }, NOW)
    const legacyB = await f.store.create({ id: 'legacy-widget', title: 'Widget launch' }, NOW)
    const first = await f.create({ title: 'A new pilot', requestId: 'req-first' })
    const afterLegacy = await f.report()

    const moved = { x: 12000, y: -4000, color: 'violet' as const, order: -2 }
    await f.send('/layout', { id: first.id, ...moved }, { method: 'PUT' })
    const body = { title: 'Concurrent pilot', requestId: 'req-concurrent' }
    const [a, b, dup] = await Promise.all([
      f.create(body),
      f.create({ title: 'Other launch', requestId: 'req-other' }),
      f.create(body),
    ])
    const retryMoved = await f.create({ title: 'A new pilot', requestId: 'req-first' })

    // Missing layout.json recovery on retry
    await unlink(path.join(f.store.stateDir, 'layout.json'))
    const recovered = await f.create(body)
    const finalReport = await f.report()

    assert({
      given: 'legacy unplaced items, concurrent creates with a duplicate, and a deleted layout.json before retry',
      should:
        'freeze legacy slots, reserve non-overlapping slots once, preserve moved layout, and recover placement on retry',
      actual: [
        first.id.localeCompare(legacyA.id) < 0,
        afterLegacy.layout[legacyA.id],
        afterLegacy.layout[legacyB.id],
        dup.id === a.id,
        Math.abs(a.position.x - b.position.x) >= CARD_WIDTH || Math.abs(a.position.y - b.position.y) >= CARD_HEIGHT,
        retryMoved.position,
        recovered.id === a.id && recovered.revision === a.revision,
        finalReport.layout[a.id] !== undefined,
        (await f.store.list()).length,
      ],
      expected: [true, defaultWorkstreamPosition(0), defaultWorkstreamPosition(1), true, true, moved, true, true, 5],
    })
  } finally {
    await f.clean()
  }
})

test('notebook project folders list on status, refuse folder-defined edits and deletes, and degrade gracefully on read errors', async () => {
  const f = await fixture({ withProjectsDir: true })
  const broken = await fixture({
    withProjectsDir: true,
    syncProjects: () => Promise.reject(new Error('The projects folder could not be opened.')),
  })
  try {
    await mkdir(path.join(f.projectsDir, 'open', 'Atlas', '_project'), { recursive: true })
    await writeFile(
      path.join(f.projectsDir, 'open', 'Atlas', '_project', 'overview.md'),
      '---\nname: Atlas\n---\n\n# Atlas\n\n## What does "done" look like?\n\nThe pilot is live.\n',
    )
    const first = await f.report()
    const work = first.items[0]!
    const patch = (fields: Record<string, unknown>, revision = work.revision) =>
      f.send(`/${work.id}`, { revision, patch: fields }, { method: 'PUT' })

    const [renamed, reworded, closed] = await Promise.all([
      patch({ title: 'Atlas pilot' }),
      patch({ outcome: 'Something else.' }),
      patch({ state: 'completed' }),
    ])
    const understood = await patch({
      title: work.title,
      outcome: work.outcome,
      state: work.state,
      understanding: 'The partner wants a smaller scope.',
      due: '2025-06-30',
    })
    const saved = (await understood.json()) as WorkstreamRecord
    const removed = await f.send(`/${work.id}/delete`, { revision: saved.revision })

    const plain = await broken.store.create({ title: 'Agree the Atlas pilot' }, NOW)
    const brokenReport = await broken.report()

    assert({
      given: 'an open notebook project folder and a separate broken projects directory',
      should:
        'refuse folder-defined edits/delete with 400, save other fields, and still list plain work on project sync errors',
      actual: [
        first.items.map((i) => [i.id, i.project, i.outcome, i.state]),
        Object.keys(first.layout),
        [renamed.status, reworded.status, closed.status, removed.status],
        [understood.status, saved.understanding, saved.due],
        brokenReport.items.map((i) => i.id),
        brokenReport.errors,
      ],
      expected: [
        [['Atlas', 'Atlas', 'The pilot is live.', 'active']],
        ['Atlas'],
        [400, 400, 400, 400],
        [200, 'The partner wants a smaller scope.', '2025-06-30'],
        [plain.id],
        [{ path: 'projects', message: 'The projects folder could not be opened.' }],
      ],
    })
  } finally {
    await f.clean()
    await broken.clean()
  }
})
