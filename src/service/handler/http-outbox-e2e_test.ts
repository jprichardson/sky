import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { MockLanguageModelV4 } from 'ai/test'
import { Hono } from 'hono'
import type { Page } from 'playwright'
import { attentionQueue } from '#lib/outbox/attentionQueue.ts'
import { hash } from '#lib/outbox/files.ts'
import { readScanProgress } from '#lib/outbox/progress.ts'
import { OutboxReview } from '#lib/outbox/review.ts'
import { scanOutbox } from '#lib/outbox/scan.ts'
import { SavedMessages } from '#lib/outbox/sources.ts'
import { createOutboxStorage } from '#lib/outbox/storage.ts'
import { OutboxStore } from '#lib/outbox/store.ts'
import { createReplyComposer, createTriage } from '#lib/outbox/triage.ts'
import type { OutboxRecord } from '#lib/outbox/types.ts'
import { currentDraftVersion } from '#lib/writingVoice/draftTypes.ts'
import { SAMPLE, sampleOutboxItem } from '#lib/writingVoice/testHelpers.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { resolveTimeRef } from '#shared/nbfs/timeRef.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { createTestScanExecution } from '../../test/scanExecution.ts'
import { EDITED_DRAFT, ORIGINAL_DRAFT, WARM_DRAFT, writingDraftTestHost } from './chat/draftsTestHelpers.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot, retype } from './httpWysiwygE2eTestHelpers.ts'
import { createScanJob } from './outbox/scanJob.ts'
import { createWritingVoiceRoutes } from './settings/writingVoice.ts'

const TODAY = '2025-03-15'
const NOW = `${TODAY} 14:00`

const FIRST_EDIT = 'Thanks, Jane. The Atlas pilot can start with the smaller group.'
const FIRST_DIRECTION = 'Make the opening warmer and keep the pilot scope unchanged.'
const FIRST_RESULT = 'Thanks for checking, Jane! Let’s start the Atlas pilot with the smaller group.'
const SECOND_EDIT = 'Thanks for checking, Jane! Start the Atlas pilot with the smaller group, please.'
const SECOND_DIRECTION = 'Remove please and keep the warm opening.'
const SECOND_RESULT = 'Thanks for checking, Jane! Start the Atlas pilot with the smaller group.'
const RECONNECT_EDIT = 'Please start the Atlas pilot with the smaller group.'
const RECONNECT_DIRECTION = 'Remove please.'
const RECONNECT_RESULT = 'Start the Atlas pilot with the smaller group.'
const MODEL_ERROR = 'The reply writer is temporarily unavailable. Try again.'
const FIRST_REASON = 'Make the requested action explicit.'
const SECOND_REASON = 'This wording only fits this situation.'

function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

/** Triggers `useOutboxReport`'s focus listener so refreshes run immediately without waiting for the 2 s poll timer. */
async function refreshOutbox(page: Page, waitForStatus = false): Promise<void> {
  if (!waitForStatus) {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    return
  }
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith('/outbox/_api/status')),
    page.evaluate(() => window.dispatchEvent(new Event('focus'))),
  ])
  await response.finished()
}

async function withAppPage(
  app: { fetch: (request: Request) => Response | Promise<Response> },
  viewport: { width: number; height: number },
  run: (ctx: { page: Page; base: string; errors: string[] }) => Promise<void>,
): Promise<void> {
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing server address')
  let browser
  try {
    browser = await launchSharedBrowser()
    const page = await browser.newPage({ viewport })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await run({ page, base: `http://127.0.0.1:${address.port}`, errors })
  } finally {
    await browser?.close()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

test(
  {
    name: 'Outbox prepares routine drafts and turns a selected decision into an editable reply before native handoff',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-drafting-browser-'))
    const store = new OutboxStore(path.join(root, 'outbox'), path.join(root, 'state'))
    const sources = new SavedMessages(root, { Slack: [], Email: [] })
    for (const [name, body, suffix] of [
      ['Choice', 'Which pilot scope should we choose?', '0100'],
      ['Routine', 'Can you clarify your feedback? The first-run instructions are the only open point.', '0200'],
    ]) {
      const file = path.join(root, resolveTimeRef(`${TODAY}/actions/messages/slack_${name}.md`))
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(
        file,
        new Document(
          {
            from: 'Jane Doe',
            to: 'Alex Example',
            medium: 'Slack',
            link: `https://atlas.slack.com/archives/C012ABCDEF/p170000000000${suffix}`,
          },
          body,
        ).toMarkdown(),
      )
    }
    const directions: { instruction: string; draft: string }[] = []
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        const user = prompt.find((message) => message.role === 'user')!
        const input = JSON.parse(
          user.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join(''),
        )
        const composing = Boolean(input.ownerInstruction)
        if (composing) directions.push({ instruction: input.ownerInstruction, draft: input.currentDraft })
        const choice = !composing && input.conversation.sources[0].body.includes('scope')
        const reply = {
          action: choice ? 'decision' : 'draft',
          title: choice || composing ? 'Choose the pilot scope' : 'Clarify the feedback',
          situation:
            choice || composing
              ? 'Jane has two pilot scopes ready. The smaller scope validates the first-run flow sooner; the wider scope includes reporting.'
              : 'Jane asked which part of the update needs clarification.',
          explanation: choice ? 'The scope choice changes the next step.' : 'The reply follows the owner’s direction.',
          questions: choice ? ['Which pilot scope should we use?'] : [],
          recommendation: choice ? 'Start with the smaller pilot to validate the flow before expanding.' : '',
          replyOptions: choice
            ? [
                {
                  label: 'Choose the smaller pilot',
                  instruction: 'Choose the smaller pilot and explain that we can expand after validating it.',
                },
                { label: 'Keep the broader scope', instruction: 'Choose the broader pilot scope including reporting.' },
              ]
            : [],
          draft: choice
            ? ''
            : composing
              ? directions.length === 1
                ? 'Let’s start with the smaller pilot and expand after we validate the flow.'
                : 'Start small; expand after validation.'
              : 'I meant the first-run instructions. The rest looks good to me.',
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(reply) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        }
      },
    })
    let nativeWrites = 0
    const review = new OutboxReview(
      store,
      sources,
      async () => {
        nativeWrites++
        return { id: 'native-draft', url: 'https://example.com/draft' }
      },
      () => NOW,
      undefined,
      undefined,
      createReplyComposer('I am Alex Example.', () => ({ model })),
    )
    const scanFinished = gate()
    const job = createScanJob(
      createTestScanExecution(
        async () => {
          try {
            return await scanOutbox({
              store,
              sources,
              today: TODAY,
              now: NOW,
              propose: createTriage('I am Alex Example.', () => ({ model })),
            })
          } finally {
            scanFinished.release()
          }
        },
        () => readScanProgress(store),
      ),
      () => readScanProgress(store),
    )
    const app = createTestHttpApp([path.join(root, 'time'), path.join(root, 'outbox')], {
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
      outbox: {
        report: async () => ({
          items: (await store.list()).filter((item) => item.status !== 'dismissed'),
          done: [],
          preferences: await store.preferences(),
          automation: { name: 'outbox', status: 'paused' },
          lastScan: null,
          check: await job.status(),
        }),
        scan: () => job.start(),
        setup: async () => ({}),
        save: (id, revision, draft) => review.save(id, revision, draft),
        compose: (id, revision, draft, instruction, changes) =>
          review.compose(id, revision, draft, instruction, changes),
        approve: (id, revision, draft, changes) => review.approve(id, revision, draft, changes),
        dismiss: (id, revision) => review.dismiss(id, revision),
        preferences: (text, revision) => store.savePreferences(text, revision),
      },
    })
    try {
      await withAppPage(app, { width: 1500, height: 1000 }, async ({ page, base, errors }) => {
        await page.goto(`${base}/outbox`)
        await page.getByRole('button', { name: 'Check now', exact: true }).click()
        await scanFinished.wait
        await refreshOutbox(page)
        await page.getByRole('link', { name: 'Clarify the feedback', exact: true }).waitFor()
        const routineDraft = (await store.list()).find((item) => item.title === 'Clarify the feedback')?.draft
        await page.getByRole('link', { name: 'Choose the pilot scope', exact: true }).click()
        await page.getByRole('button', { name: 'Choose the smaller pilot', exact: true }).click()
        await page.getByLabel('Reply draft', { exact: true }).waitFor()
        const firstDraft = await page.getByLabel('Reply draft', { exact: true }).inputValue()
        await page.getByLabel('Reply draft', { exact: true }).fill('My unsaved wording about the smaller pilot.')
        await page.getByRole('button', { name: 'Shorter', exact: true }).click()
        await page.waitForFunction(
          () =>
            (document.querySelector('textarea[aria-label="Reply draft"]') as HTMLTextAreaElement)?.value ===
            'Start small; expand after validation.',
        )
        await maybeScreenshot(page, 'outbox-drafting.png', { envVar: 'SKY_BROWSER_SCREENSHOT', fullPage: true })
        assert({
          given: 'Check now, a selected response option, and an unsaved edit shortened with Sky',
          should: 'prepare useful text entirely in review before any native handoff',
          actual: [routineDraft, firstDraft, directions[0].instruction, directions[1].draft, nativeWrites, errors],
          expected: [
            'I meant the first-run instructions. The rest looks good to me.',
            'Let’s start with the smaller pilot and expand after we validate the flow.',
            'Choose the smaller pilot and explain that we can expand after validating it.',
            'My unsaved wording about the smaller pilot.',
            0,
            [],
          ],
        })
        await page.getByRole('button', { name: 'Approve draft in Slack', exact: true }).click()
        await page
          .getByText('Your draft is waiting in the app. You review and press Send there.', { exact: true })
          .waitFor()
        const approved = (await store.list()).find((item) => item.status === 'ready')!
        assert({
          given: 'explicit approval after reviewing the generated text',
          should: 'place exactly that text once',
          actual: [nativeWrites, approved.draft, approved.reviews[0].final],
          expected: [1, 'Start small; expand after validation.', 'Start small; expand after validation.'],
        })
      })
    } finally {
      scanFinished.release()
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Outbox revision saves working text and recovers across reloads, writer failure, and lost acknowledgement',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-revision-browser-'))
    const store = new OutboxStore(path.join(root, 'outbox'), path.join(root, 'state'))
    const sources = new SavedMessages(root, { Slack: [], Email: [] })
    const ref = '2025-03-15/actions/messages/slack_Atlas.md'
    const file = path.join(root, resolveTimeRef(ref))
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(
      file,
      new Document(
        {
          from: 'Jane Doe',
          to: 'Alex Example',
          medium: 'Slack',
          link: 'https://atlas.slack.com/archives/C012ABCDEF/p1700000000000100',
        },
        'Should we start the Atlas pilot with the smaller group?',
      ).toMarkdown(),
    )
    const conversation = (await sources.conversation(ref))!
    const item = await store.put(
      {
        id: hash(conversation.key).slice(0, 32),
        created: NOW,
        updated: NOW,
        status: 'needs_review',
        conversation,
        title: 'Reply about the Atlas pilot',
        situation: 'Jane asked which group should start the pilot.',
        reasoning: 'The owner has chosen the smaller group.',
        questions: [],
        originalDraft: 'Start the pilot with the smaller group.',
        draft: 'Start the pilot with the smaller group.',
        edited: false,
        stale: false,
        reviews: [],
        native: null,
        placementError: null,
      },
      null,
    )
    const gates = [gate(), gate(), gate(), gate(), gate()]
    const submissions: { draft: string; instruction: string }[] = []
    let nativeWrites = 0
    const review = new OutboxReview(
      store,
      sources,
      async () => {
        nativeWrites++
        return { id: 'native-draft', url: 'https://example.com/draft' }
      },
      () => NOW,
      undefined,
      undefined,
      async ({ draft, instruction }) => {
        const index = submissions.length
        submissions.push({ draft, instruction })
        await gates[index].wait
        if (index === 1) throw new Error(MODEL_ERROR)
        return {
          action: 'draft',
          title: item.title,
          situation: item.situation,
          reasoning: 'The reply follows the owner’s instruction.',
          questions: [],
          draft: index === 0 ? FIRST_RESULT : index === 3 ? RECONNECT_RESULT : SECOND_RESULT,
        }
      },
    )
    let composition: OutboxRecord['composition']
    const runs: Promise<void>[] = []
    const decorate = (record: OutboxRecord): OutboxRecord => ({ ...record, composition })
    const app = createTestHttpApp([path.join(root, 'time'), path.join(root, 'outbox')], {
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
      outbox: {
        report: async () => ({
          items: (await store.list()).map(decorate),
          done: [],
          preferences: await store.preferences(),
          automation: { name: 'outbox', status: 'paused' },
          lastScan: null,
        }),
        setup: async () => ({}),
        scan: async () => ({ outcome: 'nothing' }),
        get: async (id) => {
          const record = await store.get(id)
          return record ? decorate(record) : null
        },
        save: (id, revision, draft) => review.save(id, revision, draft),
        compose: async (id, revision, draft, instruction, changes) => {
          const saved = await review.prepareCompose(id, revision, draft, instruction)
          const job: NonNullable<OutboxRecord['composition']> = {
            id: `revision-${runs.length + 1}`,
            status: 'running',
            revision: saved.revision,
            submittedRevision: revision,
          }
          composition = job
          // Keep synthetic execution alive independently of the page that submitted it.
          runs.push(
            review.composePrepared(id, saved.revision, instruction, changes).then(
              () => {
                job.status = 'complete'
              },
              (error: Error) => {
                job.status = 'failed'
                job.error = error.message
              },
            ),
          )
          return decorate(saved)
        },
        approve: (id, revision, draft, changes) => review.approve(id, revision, draft, changes),
        dismiss: (id, revision) => review.dismiss(id, revision),
        preferences: (text, revision) => store.savePreferences(text, revision),
      },
    })
    try {
      await withAppPage(app, { width: 1500, height: 1000 }, async ({ page, base, errors }) => {
        const statuses: number[] = []
        page.on('response', (response) => {
          if (response.url().endsWith('/compose')) statuses.push(response.status())
        })
        await page.goto(`${base}/outbox?item=${item.id}`)
        const draft = page.getByLabel('Reply draft', { exact: true })
        const direction = page.getByLabel('Direction for Sky', { exact: true })
        const compose = page.locator('.sky-outbox-compose')
        await compose.getByText('Instructions for Sky', { exact: true }).waitFor()
        await draft.fill(FIRST_EDIT)
        await direction.fill(FIRST_DIRECTION)
        const firstAccepted = page.waitForResponse((response) => response.url().endsWith('/compose'))
        await page.getByRole('button', { name: 'Revise with Sky', exact: true }).click()
        await firstAccepted
        const submitted = (await store.get(item.id))!
        assert({
          given: 'manual draft edits and revision instructions submitted while the writer is still running',
          should: 'persist both fields before returning acceptance',
          actual: [submitted.draft, submitted.replyDirections?.at(-1)?.text, composition?.status],
          expected: [FIRST_EDIT, FIRST_DIRECTION, 'running'],
        })
        await page.reload()
        await page.getByRole('button', { name: 'Sky is writing…', exact: true }).waitFor()
        assert({
          given: 'a page reload while Sky is revising the saved draft',
          should: 'recover the working text and instruction while the same job continues',
          actual: [await draft.inputValue(), await direction.inputValue(), runs.length],
          expected: [FIRST_EDIT, FIRST_DIRECTION, 1],
        })
        gates[0].release()
        await runs[0]
        await refreshOutbox(page)
        await compose.getByText('Revised draft saved.', { exact: true }).waitFor()
        const completed = (await store.get(item.id))!
        assert({
          given: 'a revision completing after its submitting page reloads',
          should: 'show the persisted result in the editor without an extra save',
          actual: [await draft.inputValue(), completed.draft],
          expected: [FIRST_RESULT, FIRST_RESULT],
        })

        await draft.fill(SECOND_EDIT)
        await direction.fill(SECOND_DIRECTION)
        const secondAccepted = page.waitForResponse((response) => response.url().endsWith('/compose'))
        await page.getByRole('button', { name: 'Revise with Sky', exact: true }).click()
        await secondAccepted
        gates[1].release()
        await runs[1]
        await refreshOutbox(page)
        await compose.getByRole('alert').filter({ hasText: MODEL_ERROR }).waitFor()
        const failed = (await store.get(item.id))!
        assert({
          given: 'a writer failure after the owner submits another edited draft',
          should: 'show the error beside the revision button and retain the owner’s saved work',
          actual: [failed.draft, failed.replyDirections?.at(-1)?.text, await direction.inputValue()],
          expected: [SECOND_EDIT, SECOND_DIRECTION, SECOND_DIRECTION],
        })
        await page.reload()
        await compose.getByRole('alert').filter({ hasText: MODEL_ERROR }).waitFor()
        assert({
          given: 'a reload after failed revision',
          should: 'restore the saved input and instruction for a retry',
          actual: [await draft.inputValue(), await direction.inputValue()],
          expected: [SECOND_EDIT, SECOND_DIRECTION],
        })
        const retryAccepted = page.waitForResponse((response) => response.url().endsWith('/compose'))
        await page.getByRole('button', { name: 'Revise with Sky', exact: true }).click()
        await retryAccepted
        gates[2].release()
        await runs[2]
        await refreshOutbox(page)
        await compose.getByText('Revised draft saved.', { exact: true }).waitFor()
        const retried = (await store.get(item.id))!
        assert({
          given: 'a retry of a failed revision without changing the restored fields',
          should: 'use the saved revision, persist the generated draft, and never place a native draft',
          actual: [statuses, submissions, await draft.inputValue(), retried.draft, nativeWrites, errors],
          expected: [
            [202, 202, 202],
            [
              { draft: FIRST_EDIT, instruction: FIRST_DIRECTION },
              { draft: SECOND_EDIT, instruction: SECOND_DIRECTION },
              { draft: SECOND_EDIT, instruction: SECOND_DIRECTION },
            ],
            SECOND_RESULT,
            SECOND_RESULT,
            0,
            [],
          ],
        })

        let loseAcknowledgement = true
        let offline = false
        let lostAcknowledgementStatus: number | undefined
        const unavailableReads = new Set<string>()
        const composeAborted = gate()
        const readsFailed = gate()
        await page.route('**/outbox/_api/**', async (route) => {
          const pathname = new URL(route.request().url()).pathname
          if (loseAcknowledgement && pathname.endsWith('/compose')) {
            loseAcknowledgement = false
            offline = true
            const response = await route.fetch()
            lostAcknowledgementStatus = response.status()
            await route.abort('connectionreset')
            composeAborted.release()
            return
          }
          if (offline && route.request().method() === 'GET') {
            unavailableReads.add(pathname)
            if (unavailableReads.has('/outbox/_api/status') && unavailableReads.has(`/outbox/_api/item/${item.id}`))
              readsFailed.release()
            await route.abort('connectionrefused')
            return
          }
          await route.continue()
        })
        await draft.fill(RECONNECT_EDIT)
        await direction.fill(RECONNECT_DIRECTION)
        await page.getByRole('button', { name: 'Revise with Sky', exact: true }).click()
        await composeAborted.wait
        await refreshOutbox(page)
        await readsFailed.wait
        const unacknowledged = (await store.get(item.id))!
        assert({
          given: 'a lost compose acknowledgement followed by unavailable item and status reads',
          should: 'have saved the submitted text and launched exactly one revision before the connection failed',
          actual: [
            lostAcknowledgementStatus,
            unacknowledged.draft,
            unacknowledged.replyDirections?.at(-1)?.text,
            composition?.status,
            runs.length,
          ],
          expected: [202, RECONNECT_EDIT, RECONNECT_DIRECTION, 'running', 4],
        })
        const reconnectedStatus = page.waitForResponse(
          (response) => response.url().endsWith('/outbox/_api/status') && response.ok(),
        )
        offline = false
        await refreshOutbox(page)
        await reconnectedStatus
        await page.getByRole('button', { name: 'Sky is writing…', exact: true }).waitFor()
        assert({
          given: 'network recovery while the unacknowledged revision is still running',
          should: 'reconnect the original editor without a page reload or duplicate submission',
          actual: [await draft.inputValue(), await direction.inputValue(), runs.length],
          expected: [RECONNECT_EDIT, RECONNECT_DIRECTION, 4],
        })
        gates[3].release()
        await runs[3]
        await refreshOutbox(page)
        await page.waitForFunction(
          (expected) =>
            (document.querySelector('textarea[aria-label="Reply draft"]') as HTMLTextAreaElement)?.value === expected,
          RECONNECT_RESULT,
        )
        await compose.getByText('Revised draft saved.', { exact: true }).waitFor()
        const reconnected = (await store.get(item.id))!
        assert({
          given: 'completion of a revision whose POST acknowledgement never reached the browser',
          should: 'adopt the saved result in the original editor and enable another revision',
          actual: [
            await draft.inputValue(),
            reconnected.draft,
            await page.getByRole('button', { name: 'Revise with Sky', exact: true }).isEnabled(),
          ],
          expected: [RECONNECT_RESULT, RECONNECT_RESULT, true],
        })
        await direction.fill('Add a warm thank-you to Jane at the start.')
        const afterReconnectAccepted = page.waitForResponse((response) => response.url().endsWith('/compose'))
        await page.getByRole('button', { name: 'Revise with Sky', exact: true }).click()
        const afterReconnectResponse = await afterReconnectAccepted
        gates[4].release()
        await runs[4]
        await refreshOutbox(page)
        await compose.getByText('Revised draft saved.', { exact: true }).waitFor()
        assert({
          given: 'another revision immediately after reconnecting to completed work',
          should: 'submit the recovered revision without a conflict and save the next result',
          actual: [
            afterReconnectResponse.status(),
            submissions.at(-1),
            await draft.inputValue(),
            (await store.get(item.id))?.draft,
            nativeWrites,
            errors,
          ],
          expected: [
            202,
            { draft: RECONNECT_RESULT, instruction: 'Add a warm thank-you to Jane at the start.' },
            SECOND_RESULT,
            SECOND_RESULT,
            0,
            [],
          ],
        })
        await maybeScreenshot(page, 'outbox-revision.png', { envVar: 'SKY_BROWSER_SCREENSHOT', fullPage: true })
      })
    } finally {
      for (const pending of gates) pending.release()
      await Promise.allSettled(runs)
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Outbox shares chat’s editor, discussion, learning, and version history without implicit delivery',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-outbox-shared-browser-'))
    const host = writingDraftTestHost(root)
    const drafts = host.writingDrafts
    const storage = createOutboxStorage({ DIR_BASE: root, DIR_STATE: path.join(root, 'data', 'state') })
    const store = new OutboxStore(storage.dir, storage.dir, drafts.voice.store, drafts, storage.initialize)
    let nativeWrites = 0
    const review = new OutboxReview(
      store,
      new SavedMessages(root, { Slack: [], Email: [] }),
      async () => {
        nativeWrites++
        return { id: 'mock-native', url: 'https://example.com/draft' }
      },
      () => '2025-03-15 12:00 UTC',
    )
    const seed = {
      ...sampleOutboxItem(),
      origin: 'followup' as const,
      title: 'Review the Atlas rollout',
      situation:
        'Jane needs your approval of the **Atlas** rollout.\n\nChoose the scope before she prepares the pilot.',
      draft: ORIGINAL_DRAFT,
      originalDraft: ORIGINAL_DRAFT,
    }
    seed.conversation.target = { medium: 'Email', account: 'jane@example.com', thread: 'mock-thread' }
    const sourceRef = '2025-03-15/actions/messages/email_Atlas.md'
    const requestQuote = 'Please send the Atlas draft for review.'
    const resolutionQuote = 'The review date is confirmed.'
    seed.conversation.sources = [
      {
        ref: sourceRef,
        hash: 'mock-source',
        from: 'Jane Doe',
        to: 'Alex Example',
        body: `${requestQuote}\n\n${resolutionQuote}\n\n**Pilot scope**\n\n- Confirm the timing\n- Confirm the budget`,
      },
    ]
    const origin = {
      kind: 'message' as const,
      ref: sourceRef,
      message: 'mock-message',
      at: '2025-03-15 09:00',
      quote: requestQuote,
    }
    seed.requestIds = ['b'.repeat(32)]
    seed.requests = [
      {
        id: 'b'.repeat(32),
        summary: 'Send the Atlas draft',
        origin,
        status: 'open',
        explanation: 'The draft is ready to share.',
        context: '',
        evidence: [],
        resolution: null,
        present: true,
        reports: [],
      },
      {
        id: 'c'.repeat(32),
        summary: 'Confirm the review date',
        origin: { ...origin, quote: 'Can you confirm the review date?' },
        status: 'resolved',
        explanation: 'The owner confirmed the date.',
        context: '',
        evidence: [],
        resolution: { ...origin, quote: resolutionQuote },
        present: true,
        reports: [],
      },
    ]
    const legacy = new OutboxStore(path.join(root, 'outbox'), storage.dir, drafts.voice.store, drafts)
    const item = await legacy.put(seed, null)
    const app = new Hono()
    app.get('/settings/_api/settings', (c) => c.json({ theme: 'system', textSize: 'default' }))
    app.route('/settings/_api/writing-voice', createWritingVoiceRoutes(drafts))
    app.route(
      '/',
      createTestHttpApp([path.join(root, 'time'), path.join(root, 'me')], {
        chat: host,
        outbox: {
          report: async () => ({
            ...attentionQueue((await store.list()).filter((record) => record.status !== 'dismissed')),
            done: [],
            preferences: await store.preferences(),
            automation: { name: 'outbox', status: 'paused' },
            lastScan: null,
          }),
          get: (id) => store.get(id),
          changeDraft: (id, revision, mutation) => store.changeDraft(id, revision, mutation),
          setup: async () => ({}),
          scan: async () => ({ outcome: 'nothing' }),
          save: (id, revision, text) => review.save(id, revision, text),
          approve: (id, revision, text, changed) => review.approve(id, revision, text, changed),
          dismiss: (id, revision) => review.dismiss(id, revision),
          preferences: (text, revision) => store.savePreferences(text, revision),
        },
      }),
    )
    try {
      await withAppPage(app, { width: 1500, height: 1100 }, async ({ page, base, errors }) => {
        await page.goto(`${base}/outbox?item=${item.id}`)
        const situation = page.locator('.sky-outbox-situation')
        await situation.locator('strong').waitFor()
        assert({
          given: 'a brief with paragraphs and emphasis',
          should: 'render readable text instead of literal Markdown or a single dense paragraph',
          actual: [await situation.locator('p').count(), await situation.locator('strong').textContent()],
          expected: [2, 'Atlas'],
        })
        const firstParagraph = (await situation.locator('p').first().boundingBox())!
        const lastParagraph = (await situation.locator('p').last().boundingBox())!
        await page.mouse.move(firstParagraph.x + 1, firstParagraph.y + 10)
        await page.mouse.down()
        await page.mouse.move(lastParagraph.x + lastParagraph.width - 1, lastParagraph.y + lastParagraph.height - 5, {
          steps: 10,
        })
        const dragging = await page.evaluate(() => window.getSelection()?.toString())
        await refreshOutbox(page, true)
        assert({
          given: 'a drag spanning brief paragraphs while background polling refreshes the view',
          should: 'preserve the selected text and its existing nodes',
          actual: [Boolean(dragging?.includes('Atlas')), await page.evaluate(() => window.getSelection()?.toString())],
          expected: [true, dragging],
        })
        await page.mouse.up()
        const beforeUpdate = (await store.get(item.id))!
        await store.put(
          {
            ...beforeUpdate,
            situation:
              'Jane needs your approval of the **revised Atlas** rollout.\n\nChoose the scope before she prepares the pilot.',
          },
          beforeUpdate.revision,
        )
        await refreshOutbox(page)
        await situation.getByText('revised Atlas', { exact: true }).waitFor()
        const requests = page.locator('.sky-outbox-requests')
        await requests.locator('summary').click()
        assert({
          given: 'a conversation with one open ask and one resolved ask',
          should: 'show each request, its scope, and the exact resolution evidence',
          actual: [
            await requests.locator('section').count(),
            await requests.getByText('Included in this review', { exact: false }).count(),
            await requests.getByText('Resolved', { exact: false }).count(),
            await requests.getByText(resolutionQuote, { exact: true }).textContent(),
          ],
          expected: [2, 1, 1, resolutionQuote],
        })
        const selectedRequest = await requests
          .locator('blockquote')
          .first()
          .evaluate((element) => {
            const range = document.createRange()
            range.selectNodeContents(element)
            const selection = window.getSelection()!
            selection.removeAllRanges()
            selection.addRange(range)
            return selection.toString()
          })
        await refreshOutbox(page, true)
        assert({
          given: 'source evidence selected while the request list refreshes',
          should: 'preserve the selection',
          actual: await page.evaluate(() => window.getSelection()?.toString()),
          expected: selectedRequest,
        })
        await requests.getByRole('button', { name: 'View source message', exact: true }).first().click()
        const sourceVisible = await page.evaluate((ref) => {
          const box = document.getElementById(`outbox-source-${ref}`)!.getBoundingClientRect()
          return box.top >= 0 && box.top < window.innerHeight
        }, sourceRef)
        assert({
          given: 'a request source link',
          should: 'bring its saved conversation into view',
          actual: sourceVisible,
          expected: true,
        })
        const sourceText = page.locator('.sky-outbox-message-body')
        assert({
          given: 'saved source messages with paragraphs, emphasis and a list',
          should: 'make the original conversation readable under the reply',
          actual: [
            await sourceText.locator('p').count(),
            await sourceText.locator('strong').textContent(),
            await sourceText.locator('li').count(),
          ],
          expected: [3, 'Pilot scope', 2],
        })
        const card = page.locator('.sky-outbox-column .sky-writing-draft').first()
        const draftFiles = () => readdir(path.join(root, 'me', 'voice', 'drafts')).catch(() => [] as string[])
        await card.locator('.sky-writing-draft-version').filter({ hasText: 'Version 1' }).waitFor()
        assert({
          given: 'a prepared reply opened in Outbox with nothing done to its words',
          should: 'show it in the shared editor without saving a draft record to the notebook',
          actual: [(await store.get(item.id))?.draftId, await draftFiles()],
          expected: [undefined, []],
        })
        await maybeScreenshot(page, 'outbox-unsaved.png', { envVar: 'SKY_DRAFT_SCREENSHOTS', fullPage: true })
        await card.getByRole('button', { name: 'Edit', exact: true }).click()
        await retype(card.getByLabel('Edit draft text', { exact: true }), 'with the launch team', 'by Friday')
        await card.getByLabel('Why I changed this (optional)').fill('Include the agreed review date.')
        assert({
          given: 'an unsaved edit in the shared Outbox editor',
          should: 'hold delivery until the owner saves it',
          actual: await page.getByRole('button', { name: 'Approve draft in Gmail', exact: true }).isDisabled(),
          expected: true,
        })
        await card.getByRole('button', { name: 'Save edit', exact: true }).click()
        await card.locator('.sky-writing-draft-version').filter({ hasText: 'Version 2' }).waitFor()
        await drafts.idle()
        const draftId = (await store.get(item.id))!.draftId!
        assert({
          given: 'an Outbox edit saved with an explanation',
          should: 'save the shared record at that first use and learn once without any native write',
          actual: [
            await draftFiles(),
            (await drafts.require(draftId)).versions.map((version) => [version.author, version.text]),
            currentDraftVersion(await drafts.require(draftId)).text,
            (await drafts.learning.edits()).length,
            nativeWrites,
          ],
          expected: [
            [`${draftId}.md`],
            [
              ['sky', ORIGINAL_DRAFT],
              ['you', EDITED_DRAFT],
            ],
            EDITED_DRAFT,
            1,
            0,
          ],
        })

        await card.getByRole('button', { name: 'Work on this…', exact: true }).click()
        const panel = page.locator('.sky-reply-panel')
        await panel.getByRole('heading', { name: 'Draft discussion', exact: true }).waitFor()
        await panel
          .getByRole('textbox', { name: 'What would you like to change?', exact: true })
          .fill('Make it warmer while keeping the review date.')
        await panel.getByRole('button', { name: 'Send', exact: true }).click()
        await card
          .locator('.sky-writing-draft-body')
          .getByText('I would appreciate your review by Friday.', { exact: false })
          .waitFor()
        await drafts.idle()
        assert({
          given: 'a proposed revision from the Outbox draft discussion',
          should: 'update the same record and wait for acceptance before learning the revision',
          actual: [
            (await store.get(item.id))?.draftId,
            (await store.get(item.id))?.draft,
            (await drafts.learning.edits()).length,
            nativeWrites,
          ],
          expected: [draftId, WARM_DRAFT, 1, 0],
        })
        await panel.getByRole('button', { name: 'Close thread', exact: true }).click()
        await card.getByRole('button', { name: 'Use this version', exact: true }).click()
        await card.locator('.sky-writing-draft-version').filter({ hasText: 'Accepted' }).waitFor()
        await drafts.idle()
        await card.getByRole('button', { name: 'Undo', exact: true }).click()
        await card.locator('.sky-writing-draft-version').filter({ hasText: 'Version 4' }).waitFor()
        await page.reload()
        await card.locator('.sky-writing-draft-version').filter({ hasText: 'Version 4' }).waitFor()
        assert({
          given: 'an accepted AI revision followed by Undo and a page reload',
          should: 'retain every version while leaving delivery untouched',
          actual: [
            (await drafts.require(draftId)).versions.length,
            (await store.get(item.id))?.draft,
            (await drafts.learning.edits()).length,
            nativeWrites,
          ],
          expected: [4, EDITED_DRAFT, 2, 0],
        })

        const body = card.locator('.sky-writing-draft-body')
        const selected = await body.evaluate((element) => {
          const paragraphs = element.querySelectorAll('p')
          const range = document.createRange()
          range.setStart(paragraphs[0]!.firstChild!, 0)
          range.setEnd(paragraphs[1]!.firstChild!, 20)
          const selection = window.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
          return selection.toString()
        })
        await refreshOutbox(page, true)
        assert({
          given: 'a selection spanning draft paragraphs during Outbox polling',
          should: 'preserve the selection through refresh',
          actual: await page.evaluate(() => window.getSelection()?.toString()),
          expected: selected,
        })
        await card.getByRole('button', { name: 'Versions · 4', exact: true }).click()
        await card.getByRole('region', { name: 'Changes if restored' }).waitFor()
        await maybeScreenshot(page, 'outbox-desktop.png', { envVar: 'SKY_DRAFT_SCREENSHOTS', fullPage: true })
        await page.setViewportSize({ width: 430, height: 950 })
        await page.reload()
        await card.locator('.sky-writing-draft-version').filter({ hasText: 'Version 4' }).waitFor()
        const hideDetails = page.getByRole('button', { name: 'Hide details', exact: true })
        if (await hideDetails.isVisible()) await hideDetails.click()
        const mobileEdit = card.getByRole('button', { name: 'Edit', exact: true })
        await mobileEdit.scrollIntoViewIfNeeded()
        const fits = await mobileEdit.evaluate((element) => {
          const box = element.getBoundingClientRect()
          return box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight
        })
        assert({
          given: 'the shared editor on a narrow screen',
          should: 'keep the controls on screen without horizontal overflow or client errors',
          actual: [
            fits,
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
            errors,
          ],
          expected: [true, true, []],
        })
        await maybeScreenshot(page, 'outbox-mobile.png', { envVar: 'SKY_DRAFT_SCREENSHOTS', fullPage: true })
        await card.getByRole('button', { name: 'Work on this…', exact: true }).click()
        await panel.getByRole('textbox', { name: 'What would you like to change?', exact: true }).waitFor()
        await panel.getByRole('button', { name: 'Close thread', exact: true }).click({ trial: true })
        const panelWithinLayout = await panel.evaluate((element) => {
          const box = element.getBoundingClientRect()
          const layout = element.closest('.sky-outbox-layout')!.getBoundingClientRect()
          return (
            box.top >= layout.top && box.bottom <= layout.bottom + 1 && box.left >= 0 && box.right <= window.innerWidth
          )
        })
        assert({
          given: 'the draft discussion reopened on mobile',
          should: 'retain the conversation in an accessible panel',
          actual: [
            await panel.getByText('Make it warmer while keeping the review date.', { exact: true }).isVisible(),
            panelWithinLayout,
            nativeWrites,
          ],
          expected: [true, true, 0],
        })
        await maybeScreenshot(page, 'outbox-mobile-discussion.png', { envVar: 'SKY_DRAFT_SCREENSHOTS', fullPage: true })
        const summary = 'Jane needs your choice of pilot scope before she prepares the rollout.'
        const legacyCard = await store.put(
          {
            ...seed,
            id: 'd'.repeat(32),
            title: '3 requests need a reply',
            summary,
            situation:
              '3 requests remain in this conversation. ' +
              'The detailed background belongs inside the conversation. '.repeat(20),
            recommendation: 'Long drafting instructions belong inside the review. '.repeat(20),
            draft: '',
            originalDraft: '',
            questions: ['Which scope should Jane use for the pilot?'],
            conversation: {
              ...seed.conversation,
              sources: [
                {
                  ...seed.conversation.sources[0],
                  body: '# Atlas pilot scope\n\n' + seed.conversation.sources[0].body,
                },
              ],
            },
          },
          null,
        )
        for (const width of [1500, 430]) {
          await page.setViewportSize({ width, height: 1000 })
          await page.goto(`${base}/outbox`)
          const row = page.locator('.sky-outbox-row').filter({ hasText: 'Atlas pilot scope' })
          await row.locator('.sky-outbox-card-summary').waitFor()
          assert({
            given: `a legacy count title, a dedicated summary and extensive analysis at ${width}px`,
            should: 'show the subject and short summary with a bounded preview, leaving the full analysis inside',
            actual: [
              await row.locator('.sky-outbox-row-title').textContent(),
              await row.locator('.sky-outbox-card-summary').textContent(),
              await row.getByText('3 requests need a reply', { exact: true }).count(),
              await row.getByText('Long drafting instructions belong inside the review.', { exact: false }).count(),
              (await row.boundingBox())!.height < 520,
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
            ],
            expected: ['Atlas pilot scope', summary, 0, 0, true, true],
          })
          await maybeScreenshot(page, `outbox-list-${width}.png`, { envVar: 'SKY_DRAFT_SCREENSHOTS', fullPage: true })
        }
        await page.goto(`${base}/outbox?item=${legacyCard.id}`)
        await page.getByRole('heading', { name: 'Atlas pilot scope', exact: true }).waitFor()
        assert({
          given: 'the same card opened for review',
          should: 'retain all of its context behind the concise list summary',
          actual: await page.locator('.sky-outbox-situation').textContent(),
          expected: legacyCard.situation,
        })
        const unchecked = await store.put(
          {
            ...seed,
            id: 'e'.repeat(32),
            origin: 'conversation',
            title: 'Consider answering a request to Sam',
            questions: ['Do you want to step in for Sam?'],
            recommendation: 'You could nudge Sam about this.',
          },
          null,
        )
        await page.goto(`${base}/outbox`)
        const awaitingTab = page.getByRole('tab', { name: 'Awaiting check 1' })
        await awaitingTab.waitFor()
        assert({
          given: 'an older scanner result whose ownership has not been checked',
          should: 'keep it out of the main review list',
          actual: await page.getByText(unchecked.title, { exact: true }).count(),
          expected: 0,
        })
        await awaitingTab.click()
        const pendingRow = page.locator('.sky-outbox-row').filter({ hasText: unchecked.title })
        await pendingRow.waitFor()
        assert({
          given: 'the separate list of results awaiting a check',
          should: 'avoid presenting an unverified draft or question as an owner decision',
          actual: await pendingRow.locator('.sky-outbox-token').textContent(),
          expected: 'Checking',
        })
        await page.goto(`${base}/outbox?item=${unchecked.id}`)
        await page.getByText('Awaiting the relevance check.', { exact: false }).waitFor()
        assert({
          given: 'an unchecked result opened directly',
          should: 'retain the earlier context without asking the owner its speculative question',
          actual: [
            await page.locator('.sky-outbox-questions').count(),
            await page.locator('.sky-outbox-recommendation').count(),
          ],
          expected: [0, 0],
        })
      })
    } finally {
      await drafts.idle()
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Writing voice learns from drafts in Outbox, Settings and Chat through clickable answers, then folds the lessons into the rules',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-writing-voice-browser-'))
    const started = Promise.withResolvers<void>()
    const stopped = Promise.withResolvers<void>()
    let delayDraft = false
    const host = writingDraftTestHost(root, {
      draft: async (input, signal) => {
        if (!delayDraft) return input.meaning
        if (!signal) throw new Error('The settings draft needs a cancellation signal.')
        started.resolve()
        if (!signal.aborted) await once(signal, 'abort')
        stopped.resolve()
        throw signal.reason
      },
    })
    const drafts = host.writingDrafts
    const storage = createOutboxStorage({ DIR_BASE: root, DIR_STATE: path.join(root, 'data', 'state') })
    const store = new OutboxStore(storage.dir, storage.dir, drafts.voice.store, drafts, storage.initialize)
    const sources = new SavedMessages(root, { Slack: [], Email: [] })
    const { revision: _revision, ...item } = sampleOutboxItem()
    await store.put(item, null)
    const review = new OutboxReview(
      store,
      sources,
      async () => {
        throw new Error('No native writes in this test')
      },
      () => '2025-03-15 12:00',
    )
    const app = new Hono()
    app.route('/settings/_api/writing-voice', createWritingVoiceRoutes(drafts))
    let writingProfile = 'default-fable-5.2-high'
    app.get('/settings/_api/settings', (c) =>
      c.json({
        theme: 'light',
        textSize: 'default',
        writingVoice: {
          profile: writingProfile,
          choices: [
            { value: 'default-fable-5.2-high', label: 'Claude Fable 5.2 - High' },
            { value: 'sample-writer', label: 'Sample writer' },
          ],
        },
      }),
    )
    app.post('/settings/_api/set', async (c) => {
      const { key, value } = await c.req.json()
      if (key !== 'ai.writingVoiceProfile' || !['default-fable-5.2-high', 'sample-writer'].includes(value))
        return c.json({ message: 'Unknown setting or model' }, 400)
      writingProfile = value
      return c.json({ ok: true })
    })
    app.route(
      '/',
      createTestHttpApp([path.join(root, 'time'), path.join(root, 'me')], {
        chat: host,
        outbox: {
          report: async () => ({
            ...attentionQueue((await store.list()).filter((record) => record.status !== 'dismissed')),
            done: [],
            preferences: await store.preferences(),
            automation: { name: 'outbox', status: 'paused' },
            lastScan: null,
          }),
          get: (id) => store.get(id),
          changeDraft: (id, revision, mutation) => store.changeDraft(id, revision, mutation),
          setup: async () => ({}),
          scan: async () => ({ outcome: 'nothing' }),
          save: (id, revision, draft) => review.save(id, revision, draft),
          approve: (id, revision, draft, changes) => review.approve(id, revision, draft, changes),
          dismiss: (id, revision) => review.dismiss(id, revision),
          preferences: (text, revision) => store.savePreferences(text, revision),
        },
      }),
    )
    try {
      await withAppPage(app, { width: 1440, height: 1100 }, async ({ page, base, errors }) => {
        await page.goto(`${base}/outbox?item=${item.id}`)
        const reply = page.locator('.sky-outbox-column .sky-writing-draft').first()
        await reply.getByRole('button', { name: 'Edit', exact: true }).click()
        await retype(reply.getByLabel('Edit draft text', { exact: true }), SAMPLE.original, SAMPLE.revised)
        await reply.getByRole('button', { name: 'Save edit', exact: true }).click()
        await page.getByRole('button', { name: FIRST_REASON, exact: true }).click()
        await page.getByText(`Learned: ${FIRST_REASON}`, { exact: true }).waitFor()
        await drafts.idle()
        const outboxDraft = await drafts.require((await store.get(item.id))!.draftId!)
        assert({
          given: 'an Outbox reply edited without a reason, and one click on the reason Sky offered',
          should: 'keep the exact pair, the question, the chosen reason and the lesson on the draft’s own version',
          actual: [
            outboxDraft.versions.map((version) => version.text),
            Boolean(outboxDraft.versions[1]!.question),
            outboxDraft.versions[1]!.answer,
            outboxDraft.versions[1]!.lesson?.text,
          ],
          expected: [[SAMPLE.original, SAMPLE.revised], true, FIRST_REASON, FIRST_REASON],
        })

        await page.getByRole('button', { name: 'Your voice', exact: true }).click()
        await page.locator('summary').filter({ hasText: 'Writing model' }).click()
        await page.getByRole('combobox', { name: 'Model configuration', exact: true }).click()
        const savedModel = page.waitForResponse(
          (response) => response.url().endsWith('/settings/_api/set') && response.request().method() === 'POST',
        )
        await page.getByRole('option', { name: 'Sample writer', exact: true }).click()
        await savedModel
        await page.reload()
        await page.locator('summary').filter({ hasText: 'Writing model' }).click()
        assert({
          given: 'a model chosen in Writing style settings',
          should: 'write the dedicated setting and retain the selection after reload',
          actual: [
            writingProfile,
            await page.getByRole('combobox', { name: 'Model configuration', exact: true }).inputValue(),
          ],
          expected: ['sample-writer', 'Sample writer'],
        })
        await page.getByLabel('What do you want to say?', { exact: true }).fill(SAMPLE.original)
        await page.getByRole('button', { name: 'Draft in my voice', exact: true }).click()
        await page.getByLabel('Revise the draft', { exact: true }).fill(`${SAMPLE.revised} Thank you.`)
        delayDraft = true
        await page.getByRole('button', { name: 'Draft in my voice', exact: true }).click()
        await started.promise
        await page.getByRole('button', { name: 'Stop drafting', exact: true }).click()
        await stopped.promise
        await page.getByText('Draft canceled.', { exact: true }).waitFor()
        assert({
          given: 'an existing draft edited by the owner and a new settings draft stopped mid-request',
          should: 'cancel the model request and preserve the words under review',
          actual: await page.getByLabel('Revise the draft', { exact: true }).inputValue(),
          expected: `${SAMPLE.revised} Thank you.`,
        })
        delayDraft = false
        await page.getByRole('button', { name: 'Learn from this revision', exact: true }).click()
        await page.getByRole('button', { name: 'Write my own', exact: true }).click()
        await page
          .getByLabel('What would you like Sky to learn?', { exact: true })
          .fill('Use direct openings for short updates; keep introductions in letters.')
        await page.getByRole('button', { name: 'Save answer', exact: true }).click()
        await page
          .getByText('Learned: Use direct openings for short updates; keep introductions in letters.', { exact: true })
          .waitFor()
        await maybeScreenshot(page, 'writing-voice.png', { envVar: 'SKY_BROWSER_SCREENSHOT', fullPage: true })
        await page.getByRole('button', { name: 'Fold lessons into my rules', exact: true }).click()
        await page.getByText('2 lessons folded into your writing rules.', { exact: true }).waitFor()
        await page.reload()
        // The rules box stays empty and disabled until the page has read the saved rules.
        const rulesBox = page.getByLabel('Your writing rules', { exact: true })
        await rulesBox.and(page.locator(':enabled')).waitFor()
        const rulesText = await rulesBox.inputValue()
        assert({
          given: 'lessons taught from two surfaces and folded in by hand',
          should: 'hold both scoped lessons in the rules after reload, read none from the drafts, and keep both drafts',
          actual: [
            (await drafts.learning.edits()).length,
            rulesText.includes(FIRST_REASON),
            rulesText.includes('keep introductions in letters.'),
            (await drafts.ids()).length,
            (await drafts.require(outboxDraft.id)).versions[1]!.folded,
          ],
          expected: [0, true, true, 2, true],
        })

        const sent = await page.request.post(`${base}/chat/main/messages`, {
          data: { message: 'Draft an email to Jane.', profile: 'test-thread-model', saves: true },
        })
        if (!sent.ok() || (await sent.text()).includes('event: error')) throw new Error(await sent.text())
        await page.goto(`${base}/thread/main`)
        const frame = page.locator('.sky-split-main .sky-writing-draft').first()
        await frame.getByRole('button', { name: 'Edit', exact: true }).click()
        await retype(frame.getByLabel('Edit draft text', { exact: true }), 'with the launch team', 'by Friday')
        await frame.getByRole('button', { name: 'Save edit', exact: true }).click()
        await page.getByRole('button', { name: 'Write my own', exact: true }).waitFor()
        const selected = await page.evaluate(() => {
          const paragraphs = document.querySelectorAll('.sky-writing-questions .sky-writing-change p')
          const range = document.createRange()
          range.setStart(paragraphs[0].firstChild!, 0)
          range.setEnd(paragraphs[1].firstChild!, paragraphs[1].textContent!.length)
          const selection = window.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
          return selection.toString()
        })
        await page.waitForResponse((response) => response.url().endsWith('/chat/main/drafts'))
        assert({
          given: 'a selected range spanning the changed excerpts during chat polling',
          should: 'preserve selection through unrelated refreshes',
          actual: await page.evaluate(() => window.getSelection()?.toString()),
          expected: selected,
        })
        await page.setViewportSize({ width: 390, height: 844 })
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
        await page.getByRole('button', { name: SECOND_REASON, exact: true }).click()
        await page.getByText(`Learned: ${SECOND_REASON}`, { exact: true }).waitFor()
        await drafts.idle()
        assert({
          given: 'the question under a chat draft’s frame on a phone-sized screen',
          should: 'remain usable and save the selected answer on that draft without browser errors',
          actual: [overflow, (await drafts.learning.edits())[0]?.answer, errors],
          expected: [false, SECOND_REASON, []],
        })
      })
    } finally {
      await drafts.idle()
      await rm(root, { recursive: true, force: true })
    }
  },
)
