import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import * as config from '#config'
import { createProcessJob, type JobRecord } from '#lib/jobs/mod.ts'
import AutomationStateStore from '#shared/models/Automation/state.ts'
import { assert, test } from '#test'
import { createCheckProcess } from './checkProcess.ts'
import { createComposeProcess, type ComposeProcessInput } from './composeProcess.ts'
import { readScanProgress } from './progress.ts'
import { OutboxReview } from './review.ts'
import { createOutboxRuntime } from './runtime.ts'
import { setupOutbox } from './setup.ts'
import { SavedMessages } from './sources.ts'
import { outboxStateDir } from './storage.ts'
import { OutboxStore } from './store.ts'
import type { OutboxRecord } from './types.ts'

const NOW = '2025-03-15 12:00'
const ID = '2025-03-15_1200_Clarify-the-draft'
const moduleUrl = (file: string) => JSON.stringify(new URL(file, import.meta.url).href)

async function until<T>(read: () => Promise<T | null>): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await read()
    if (result !== null) return result
    await delay(25)
  }
  throw new Error('Timed out waiting for the revision worker.')
}

const untilFile = (file: string) =>
  until(() =>
    access(file).then(
      () => true,
      () => null,
    ),
  )

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-compose-process-test-'))
  const overrides = {
    DIR_BASE: path.join(root, 'notebook'),
    DIR_USER_DATA: path.join(root, 'data'),
    DIR_STATE: path.join(root, 'data', 'state'),
    DIR_INPUT: path.join(root, 'input'),
    DIR_OUTPUT: path.join(root, 'output'),
  }
  const local = { ...config, ...overrides }
  const state = outboxStateDir(local)
  const store = new OutboxStore(state, state)
  const env = { HOME: root, ENV_FILE_LOADED: '1', SKY_COMPOSE_TEST_ROOT: root, SKY_COMPOSE_TEST_STATE: state }
  const review = new OutboxReview(
    store,
    new SavedMessages(local.DIR_BASE, { Slack: [], Email: [] }),
    async () => {
      throw new Error('Revision must never place a native draft.')
    },
    () => NOW,
  )
  const item = await store.put(
    {
      id: ID,
      created: NOW,
      updated: NOW,
      status: 'needs_review',
      origin: 'followup',
      conversation: {
        key: 'synthetic',
        version: 'source-v1',
        medium: 'Slack',
        sources: [],
        target: null,
        limitations: [],
      },
      title: 'Clarify the draft',
      situation: 'A reply needs clearer wording.',
      reasoning: 'The owner supplied the meaning.',
      questions: [],
      draft: 'The original draft.',
      originalDraft: 'The original draft.',
      edited: false,
      stale: false,
      reviews: [],
      native: null,
      placementError: null,
    },
    null,
  )
  const module = path.join(root, 'compose.ts')
  await writeFile(
    module,
    `import { access, appendFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { OutboxStore } from ${moduleUrl('./store.ts')}
import { SavedMessages } from ${moduleUrl('./sources.ts')}
import { OutboxReview } from ${moduleUrl('./review.ts')}
export default async (input) => {
  const root = process.env.SKY_COMPOSE_TEST_ROOT
  const store = new OutboxStore(process.env.SKY_COMPOSE_TEST_STATE, process.env.SKY_COMPOSE_TEST_STATE)
  const review = new OutboxReview(store, new SavedMessages(process.env.SKY_DIR, { Slack: [], Email: [] }), async () => { throw new Error('Unexpected native write') }, () => ${JSON.stringify(NOW)}, undefined, undefined, async ({ draft, instruction }) => {
    await appendFile(root + '/executions', 'started\\n')
    await writeFile(root + '/started', JSON.stringify({ draft, instruction, saved: (await store.get(input.id)).draft }))
    while (!(await access(root + '/release').then(() => true, () => false))) await delay(20)
    if (instruction === 'Fail this revision.') throw new Error('Synthetic writing failure.')
    return { action: 'draft', title: 'Revised reply', situation: 'Clearer wording.', reasoning: 'Owner direction.', questions: [], draft: 'The revised draft.' }
  })
  return review.composePrepared(input.id, input.revision, input.instruction, input.reviewedChanges)
}
`,
  )
  const client = () => createComposeProcess(local, env, store, (...args) => review.prepareCompose(...args), { module })
  const jobDir = path.join(state, 'compose-jobs', ID)
  const execution = createProcessJob<ComposeProcessInput, OutboxRecord>({ dir: jobDir, module })
  const children: ChildProcess[] = []

  // In-process job adapter for state/decoration invariants that do not need a detached Bun process.
  let seq = 0
  let currentJob: JobRecord<OutboxRecord, ComposeProcessInput> | null = null
  let pendingRun: Promise<void> | null = null
  let startedResolve: (() => void) | undefined
  let releaseResolve: (() => void) | undefined
  const startedPromise = new Promise<void>((resolve) => {
    startedResolve = resolve
  })
  const releasePromise = new Promise<void>((resolve) => {
    releaseResolve = resolve
  })
  let inlineError: string | undefined
  const inlineReview = new OutboxReview(
    store,
    new SavedMessages(local.DIR_BASE, { Slack: [], Email: [] }),
    async () => {
      throw new Error('Unexpected native write')
    },
    () => NOW,
    undefined,
    undefined,
    async ({ instruction }) => {
      startedResolve?.()
      await releasePromise
      if (instruction === 'Fail this revision.') throw new Error('Synthetic writing failure.')
      return {
        action: 'draft',
        title: 'Revised reply',
        situation: 'Clearer wording.',
        reasoning: 'Owner direction.',
        questions: [],
        draft: 'The revised draft.',
      }
    },
  )
  const inlineClient = () =>
    createComposeProcess(local, env, store, (...args) => review.prepareCompose(...args), {
      createJob: () => ({
        status: async () => currentJob,
        start: async (input) => {
          currentJob = { id: `inline-${++seq}`, status: 'running', owner: process.pid, input }
          pendingRun = (async () => {
            try {
              if (inlineError) throw new Error(inlineError)
              const result = await inlineReview.composePrepared(
                input.id,
                input.revision,
                input.instruction,
                input.reviewedChanges,
              )
              currentJob = { ...currentJob!, status: 'complete', result }
            } catch (error) {
              currentJob = {
                ...currentJob!,
                status: 'failed',
                error: error instanceof Error ? error.message : String(error),
              }
            }
          })()
          return currentJob
        },
      }),
    })
  return {
    root,
    local,
    env,
    review,
    store,
    item,
    module,
    client,
    inlineClient,
    inlineStarted: startedPromise,
    inlineRelease: async () => {
      releaseResolve?.()
      await pendingRun
    },
    setInlineError: (message: string) => {
      inlineError = message
    },
    execution,
    release: () => writeFile(path.join(root, 'release'), ''),
    launch: async () => {
      const launcher = path.join(root, 'launcher.ts')
      await writeFile(
        launcher,
        `import { writeFile } from 'node:fs/promises'
import * as config from ${moduleUrl('../../_shared-ts/config.ts')}
import { createComposeProcess } from ${moduleUrl('./composeProcess.ts')}
import { OutboxStore } from ${moduleUrl('./store.ts')}
import { SavedMessages } from ${moduleUrl('./sources.ts')}
import { OutboxReview } from ${moduleUrl('./review.ts')}
const local = { ...config, ...${JSON.stringify(overrides)} }
const store = new OutboxStore(${JSON.stringify(state)}, ${JSON.stringify(state)})
const review = new OutboxReview(store, new SavedMessages(local.DIR_BASE, { Slack: [], Email: [] }), async () => { throw new Error('Unexpected native write') }, () => ${JSON.stringify(NOW)})
const client = createComposeProcess(local, ${JSON.stringify(env)}, store, (...args) => review.prepareCompose(...args), { module: ${JSON.stringify(module)} })
await writeFile(${JSON.stringify(path.join(root, 'accepted.json'))}, JSON.stringify(await client.start(${JSON.stringify(ID)}, ${JSON.stringify(item.revision)}, 'My unsaved edit.', 'Make it clearer.')))
setInterval(() => {}, 1000)
`,
      )
      const child = spawn(process.execPath, [launcher], { detached: true, stdio: 'ignore' })
      children.push(child)
      return child
    },
    dispose: async () => {
      for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      const active = await execution.status()
      if (active?.status === 'running') {
        process.kill(active.owner, 'SIGKILL')
        await delay(100)
      }
      await rm(root, { recursive: true, force: true })
    },
  }
}

test('Outbox revisions save before model work and survive the launching server process group', async () => {
  const f = await fixture()
  try {
    const parent = await f.launch()
    await untilFile(path.join(f.root, 'accepted.json'))
    await untilFile(path.join(f.root, 'started'))
    const accepted: OutboxRecord = JSON.parse(await readFile(path.join(f.root, 'accepted.json'), 'utf8'))
    const exited = once(parent, 'close')
    process.kill(-parent.pid!, 'SIGKILL')
    await exited
    const reconnected = f.client()
    const running = await reconnected.decorate((await f.store.get(ID))!)
    const duplicate = await reconnected.start(ID, f.item.revision, 'My unsaved edit.', 'Make it clearer.')
    await f.release()
    const finished = await until(async () => {
      const value = await reconnected.decorate((await f.store.get(ID))!)
      return value.composition?.status !== 'running' ? value : null
    })
    assert({
      given: 'a revision launched before its entire web-server process group was killed',
      should: 'preserve the submitted words, reuse its worker, and expose the completed revision after reconnecting',
      actual: [
        JSON.parse(await readFile(path.join(f.root, 'started'), 'utf8')),
        running.composition?.status,
        running.replyDirections?.map((direction) => direction.text),
        duplicate.composition?.id === accepted.composition?.id,
        finished.composition?.status,
        finished.composition?.revision === accepted.revision,
        finished.composition?.submittedRevision === f.item.revision,
        finished.draft,
        await readFile(path.join(f.root, 'executions'), 'utf8'),
      ],
      expected: [
        { draft: 'My unsaved edit.', instruction: 'Make it clearer.', saved: 'My unsaved edit.' },
        'running',
        ['Make it clearer.'],
        true,
        'complete',
        true,
        true,
        'The revised draft.',
        'started\n',
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('Outbox revision failures keep saved inputs and competing submissions cannot overwrite them', async () => {
  const f = await fixture()
  try {
    const first = await f.inlineClient().start(ID, f.item.revision, 'My working draft.', 'Fail this revision.')
    await f.inlineStarted
    const competing = await f
      .inlineClient()
      .start(ID, first.revision, 'Another draft.', 'Make it clearer.')
      .then(
        () => '',
        (error: Error) => error.message,
      )
    await f.inlineRelease()
    const failed = await f.inlineClient().decorate((await f.store.get(ID))!)
    assert({
      given: 'a second submission arrives during model work and the original model call fails',
      should: 'refuse the competing write and retain the failed revision’s saved text and direction',
      actual: [
        Boolean(competing),
        failed.draft,
        failed.replyDirections?.at(-1)?.text,
        failed.composition?.status,
        failed.composition?.error,
      ],
      expected: [true, 'My working draft.', 'Fail this revision.', 'failed', 'Synthetic writing failure.'],
    })
  } finally {
    await f.dispose()
  }
})

test('a revision worker import failure remains visible after the web host is recreated', async () => {
  const f = await fixture()
  try {
    f.setInlineError('Synthetic worker import failure.')
    const accepted = await f.inlineClient().start(ID, f.item.revision, 'Preserve this edit.', 'Make it clearer.')
    await f.inlineRelease()
    const failed = await f.inlineClient().decorate((await f.store.get(ID))!)
    assert({
      given: 'the detached revision worker cannot load its task',
      should: 'show a durable failure while preserving the submitted draft and instruction',
      actual: [
        failed.composition?.id === accepted.composition?.id,
        failed.composition?.error,
        failed.draft,
        failed.replyDirections?.at(-1)?.text,
      ],
      expected: [true, 'Synthetic worker import failure.', 'Preserve this edit.', 'Make it clearer.'],
    })
  } finally {
    await f.dispose()
  }
})

test('the production revision worker loads saved input once and checks context before any model call', async () => {
  const f = await fixture()
  try {
    const stale = await f.store.put({ ...f.item, stale: true }, f.item.revision)
    const client = createComposeProcess(f.local, f.env, f.store, (...args) => f.review.prepareCompose(...args))
    await client.start(ID, stale.revision, 'Preserve the working reply.', 'Make it clearer.')
    const failed = await until(async () => {
      const value = await client.decorate((await f.store.get(ID))!)
      return value.composition?.status === 'failed' ? value : null
    })
    assert({
      given: 'the production worker receives an unreviewed context change',
      should: 'use the selected notebook and reject composition without repeating preparation or making a model call',
      actual: [failed.composition?.error, failed.draft, failed.replyDirections?.map((direction) => direction.text)],
      expected: [
        'Review the changed context before asking Sky to draft.',
        'Preserve the working reply.',
        ['Make it clearer.'],
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('finished revision metadata does not follow a newer draft or another request in the same conversation', async () => {
  const f = await fixture()
  try {
    await f.inlineClient().start(ID, f.item.revision, 'Working reply.', 'Make it clearer.')
    await f.inlineRelease()
    const finished = await f.inlineClient().decorate((await f.store.get(ID))!)
    const edited = await f.store.put({ ...finished, draft: 'A newer human draft.' }, finished.revision)
    const newerDraft = await f.inlineClient().decorate(edited)
    const direction = finished.replyDirections!.at(-1)!
    const newRequest = await f.store.put(
      {
        ...edited,
        draft: finished.draft,
        conversation: { ...edited.conversation, version: 'another-request' },
        replyDirections: [{ ...direction, sourceVersion: 'another-request' }],
      },
      edited.revision,
    )
    const reused = await f.inlineClient().decorate(newRequest)
    const reset = await f.store.put({ ...newRequest, replyDirections: undefined }, newRequest.revision)
    assert({
      given: 'a later human edit or a new request reuses the same item ID and instruction wording',
      should: 'show neither the old completion nor its original revision association',
      actual: [newerDraft.composition, reused.composition, (await f.inlineClient().decorate(reset)).composition],
      expected: [undefined, undefined, undefined],
    })
  } finally {
    await f.dispose()
  }
})

test('failed revision feedback survives refreshed context but does not label a newer human draft', async () => {
  const f = await fixture()
  try {
    const accepted = await f
      .inlineClient()
      .start(ID, f.item.revision, 'Keep this working reply.', 'Fail this revision.')
    await f.inlineStarted
    await f.store.put(
      { ...accepted, conversation: { ...accepted.conversation, version: 'new-context' }, stale: true },
      accepted.revision,
    )
    await f.inlineRelease()
    const failed = await f.inlineClient().decorate((await f.store.get(ID))!)
    const changed = await f.store.put({ ...failed, draft: 'A newer human reply.' }, failed.revision)
    assert({
      given: 'the conversation refreshes during a failed revision and the owner later writes new text',
      should: 'retain the failure for its saved instruction, then stop attaching it to the newer draft',
      actual: [
        failed.composition?.error,
        failed.conversation.version,
        failed.replyDirections?.at(-1)?.sourceVersion,
        (await f.inlineClient().decorate(changed)).composition,
      ],
      expected: ['Synthetic writing failure.', 'new-context', 'source-v1', undefined],
    })
  } finally {
    await f.dispose()
  }
})

test(
  'the Outbox process uses the selected notebook and persists both scan completion and automation history',
  { timeout: 20000 },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-process-test-'))
    const local = {
      ...config,
      DIR_BASE: path.join(root, 'notebook'),
      DIR_USER_DATA: path.join(root, 'data'),
      DIR_STATE: path.join(root, 'data', 'state'),
      DIR_AUTOMATIONS: path.join(root, 'notebook', 'automations'),
    }
    const { store } = createOutboxRuntime(local)
    const env = { HOME: root, ENV_FILE_LOADED: '1' }
    const checkProcess = createCheckProcess(local, env, store)
    try {
      await setupOutbox(local.DIR_AUTOMATIONS, store.stateDir, '2025-03-15')
      const selected = await store.scanRange('2025-03-15')
      await store.saveScanRange(selected.value, selected.revision, '2025-03-15')
      await checkProcess.start()
      // A replacement web host has no in-memory handle to the original command.
      const reconnected = createCheckProcess(local, env, store)
      let status = await reconnected.status()
      for (let attempt = 0; status?.running && attempt < 150; attempt++) {
        await delay(100)
        status = await reconnected.status()
      }
      const progress = await readScanProgress(store)
      const history = await AutomationStateStore.load(path.join(local.DIR_STATE, 'automations.json'))
      assert({
        given: 'a real detached Outbox command and a new web host',
        should: 'finish the selected range and stamp the automation outside the web process',
        actual: [
          status?.running,
          status?.result?.outcome,
          progress?.status,
          progress?.range,
          history.last('outbox')?.outcome,
        ],
        expected: [false, 'nothing', 'complete', selected.value, 'nothing'],
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
