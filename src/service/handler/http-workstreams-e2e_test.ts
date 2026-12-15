import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { hash } from '#lib/outbox/files.ts'
import { OutboxReview } from '#lib/outbox/review.ts'
import { SavedMessages } from '#lib/outbox/sources.ts'
import { OutboxStore } from '#lib/outbox/store.ts'
import type { WorkstreamReview } from '#lib/workstreams/ai.ts'
import type { CaptureRequest } from '#lib/workstreams/captureTypes.ts'
import { planWorkstreamDay } from '#lib/workstreams/day.ts'
import { createReportDelivery, type ReportDeliveryRecord } from '#lib/workstreams/delivery.ts'
import { createWorkstreamOutbox } from '#lib/workstreams/outbox.ts'
import { runWorkstream } from '#lib/workstreams/runner.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import { ReportingSchema, WorkstreamSchema } from '#lib/workstreams/types.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { outboxHref } from '../../web/client/outbox/outboxRoutes.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'

const NOW = '2025-03-15 12:00'
const FEEDBACK = 'Jane Doe confirms that the focused pilot is ready.'

test(
  {
    name: 'projects main app carries an objective through a decision, real local work, Today and Outbox',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-e2e-'))
    const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root, () =>
      NOW.slice(0, 10),
    )
    const outbox = new OutboxStore(path.join(root, 'outbox'), path.join(root, 'outbox-state'))
    const sources = new SavedMessages(root, { Slack: [], Email: [] })
    const communications = createWorkstreamOutbox({ workstreams: store, store: outbox, sources, now: () => NOW })
    const reviewer = new OutboxReview(
      outbox,
      sources,
      async () => {
        throw new Error('This fixture has no external destination.')
      },
      () => NOW,
      undefined,
      communications.currentContext,
    )
    let calls = 0
    const captureRequests: CaptureRequest[] = []
    let initialActivityCount: number | undefined
    const run = async (id: string, request?: string) =>
      runWorkstream({
        store,
        id,
        now: NOW,
        request,
        prepareCommunication: communications.prepare,
        propose: async () => {
          calls++
          const item = (await store.get(id))!
          if (calls === 1) initialActivityCount = item.activities.length
          const update = item.activities.find((activity) => activity.title === 'Prepare partner update')!
          const result: WorkstreamReview = {
            summary:
              calls === 1
                ? 'Prepared a scope outline. The scope decision needs you.'
                : 'Prepared an update reflecting the recorded decision.',
            understanding: 'The pilot needs an agreed scope.',
            outcomeSuggestion: '',
            unknowns: [],
            activities:
              calls === 1
                ? [
                    {
                      title: 'Prepare partner update',
                      description: 'Prepare communication after the scope decision.',
                      executor: 'sky',
                    },
                  ]
                : [],
            decisions:
              calls === 1
                ? [
                    {
                      question: 'Choose pilot scope',
                      context: 'Choose the first group.',
                      recommendation: 'Start small.',
                    },
                  ]
                : [],
            relationships: [],
            suggestions: [],
            subworkstreams: [],
            artifact:
              calls === 1
                ? {
                    title: 'Pilot scope outline',
                    body: '# Pilot scope\n\nStart with a small invited group. The owner must choose the final scope.',
                    activityId: '',
                  }
                : null,
            communication:
              calls === 1
                ? null
                : {
                    activityId: update.id,
                    title: 'Confirm pilot scope',
                    draft: 'We have chosen a small invited pilot. Please review the scope.',
                    medium: 'Email',
                    destination: 'jane@example.com',
                    sourceRef: '',
                  },
            waitingFor: 'Owner review.',
            nextCheckMinutes: 1440,
          }
          return result
        },
      })
    const app = createTestHttpApp(
      [path.join(root, 'workstreams'), path.join(root, 'time'), path.join(root, 'outbox')],
      {
        chat: {
          createSession: async () => {
            throw new Error('No chat fixture')
          },
          timeDir: path.join(root, 'time'),
        },
        workstreams: {
          store,
          now: () => NOW,
          today: () => NOW.slice(0, 10),
          setup: async () => ({}),
          automation: async () => null,
          draft: async () => {
            throw new Error('The capture UI must not request a full project draft.')
          },
          capture: async (request) => {
            captureRequests.push(request)
            return {
              title: 'Atlas pilot',
              outcome: request.intent,
              suggestedOutcome: 'Agree a useful pilot scope.',
              understanding: 'A small pilot will establish the approach.',
              horizon: 'few-weeks',
              horizonLabel: 'A few weeks',
              question: null,
              sources: [],
              contextLimited: false,
            }
          },
          run,
          communications: communications.list,
          planDay: (id, activityId, day, revision) =>
            planWorkstreamDay(
              { store, timeDir: path.join(root, 'time'), now: () => NOW },
              id,
              activityId,
              day,
              revision,
            ),
        },
        outbox: {
          report: async () => ({
            items: await outbox.list(),
            done: [],
            preferences: await outbox.preferences(),
            automation: null,
            lastScan: null,
          }),
          setup: async () => ({}),
          scan: async () => ({ outcome: 'nothing' }),
          save: (id, revision, draft) => reviewer.save(id, revision, draft),
          approve: (id, revision, draft, changes) => reviewer.approve(id, revision, draft, changes),
          dismiss: (id, revision) => reviewer.dismiss(id, revision),
          preferences: (text, revision) => outbox.savePreferences(text, revision),
          reportSent: communications.reportSent,
        },
      },
    )
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    const origin = `http://127.0.0.1:${address.port}`
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } })
      await page.addInitScript(() => {
        localStorage.setItem('sky-workstreams-view', 'map')
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: -12000, y: 9000, zoom: 8 }))
      })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(`${origin}/projects`)
      const intention = 'Get the Atlas pilot going over the next few weeks.'
      await page.getByRole('textbox', { name: 'What do you want to get done?', exact: true }).fill(intention)
      await page.getByRole('textbox', { name: 'What do you want to get done?', exact: true }).press('Enter')
      await page.getByRole('button', { name: 'Start project', exact: true }).waitFor()
      assert({
        given: 'an intention whose timing and starting point are already understood',
        should: 'show a compact starting point and wait for explicit creation without a planning form',
        actual: [
          captureRequests,
          (await store.list()).length,
          calls,
          await page.getByLabel('Your intention', { exact: true }).count(),
          await page.getByLabel('Let Sky check in and prepare next steps', { exact: true }).isChecked(),
        ],
        expected: [[{ intent: intention, answers: [] }], 0, 0, 0, true],
      })
      await page.getByRole('button', { name: 'Start project', exact: true }).click()
      await page.locator('.sky-workstream-detail').waitFor()
      await page.getByText('Pilot scope outline', { exact: true }).waitFor()
      const item = (await store.list())[0]!
      const cardInView = (uncovered: boolean) =>
        page.waitForFunction(
          ({ id, uncovered }) => {
            const canvas = document.querySelector('.sky-workstreams-canvas')
            const card = document.querySelector(`.sky-workstreams-card[data-workstream="${id}"]`)
            if (!canvas || !card) return false
            const viewport = canvas.getBoundingClientRect()
            const rect = card.getBoundingClientRect()
            const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
            return (
              rect.width > 0 &&
              rect.left >= viewport.left &&
              rect.right <= viewport.right &&
              rect.top >= viewport.top &&
              rect.bottom <= viewport.bottom &&
              (!uncovered || (!!center && card.contains(center)))
            )
          },
          { id: item.id, uncovered },
          { timeout: 2000 },
        )
      await cardInView(false)
      assert({
        given: 'a project opened on a wide screen',
        should: 'open as a dialog named after it, over the map',
        actual: await page.getByRole('dialog', { name: item.title, exact: true }).count(),
        expected: 1,
      })
      assert({
        given: 'an intention shaped and created through the main app',
        should:
          'start with the accepted outcome, then persist activities and an actual artifact from the first Sky run',
        actual: [
          item.title,
          item.outcome,
          item.notes,
          initialActivityCount,
          item.activities.length,
          item.artifacts.length,
          calls,
        ],
        expected: [intention, intention, 'Timing: A few weeks', 0, 2, 1, 1],
      })
      assert({
        given: 'a project opened from the canvas',
        should: 'start with its short brief and keep the complete work and details secondary',
        actual: [
          await page.getByRole('tab', { name: 'Brief', exact: true }).getAttribute('aria-selected'),
          await page.getByRole('heading', { name: 'What success looks like', exact: true }).isVisible(),
          await page.getByRole('heading', { name: 'Actions & follow-through', exact: true }).count(),
          await page.getByRole('heading', { name: 'People, timing & details', exact: true }).count(),
          await page
            .getByRole('textbox', { name: 'What changed, or what would you like to move forward?', exact: true })
            .count(),
        ],
        expected: ['true', true, 0, 0, 1],
      })

      const decision = item.activities.find((activity) => activity.kind === 'decision')!
      const row = page.locator(`#activity-${decision.id}`)
      await row.getByRole('button', { name: 'Review decision', exact: true }).click()
      await row.getByRole('button', { name: 'Today', exact: true }).click()
      await page.getByRole('button', { name: `Complete ${decision.title}`, exact: true }).click()
      await page.getByLabel('What did you decide?').fill('Use a small invited group.')
      await page.getByRole('button', { name: 'Save decision', exact: true }).click()
      await page.getByRole('dialog', { name: 'Record the decision', exact: true }).waitFor({ state: 'hidden' })
      let current = (await store.get(item.id))!
      assert({
        given: 'the same decision planned in Today and resolved from its project',
        should: 'record one canonical decision and update the day snapshot',
        actual: [
          current.activities.find((activity) => activity.id === decision.id)!.result,
          current.activities.find((activity) => activity.id === decision.id)!.participation[0]!.state,
        ],
        expected: ['Use a small invited group.', 'done'],
      })

      const update = current.activities.find((activity) => activity.title === 'Prepare partner update')!
      await page.getByRole('tab', { name: 'Work', exact: false }).click()
      await page
        .locator(`#activity-${update.id}`)
        .getByRole('button', { name: 'Accept next step', exact: true })
        .click()
      await page.waitForFunction(
        async ({ id, activityId }) => {
          const result = await fetch(`/workstreams/_api/${id}`).then((response) => response.json())
          return result.workstream.activities.some(
            (activity: { id: string; state: string }) => activity.id === activityId && activity.state === 'ready',
          )
        },
        { id: item.id, activityId: update.id },
      )
      current = (await store.get(item.id))!
      assert({
        given: 'a next step proposed by the first assist-mode review',
        should: 'require human acceptance before Sky can prepare the partner communication',
        actual: [update.state, current.activities.find((activity) => activity.id === update.id)!.state, calls],
        expected: ['proposed', 'ready', 1],
      })
      await page.getByRole('tab', { name: 'Brief', exact: true }).click()

      await page.getByRole('button', { name: 'Close project', exact: true }).click()
      await cardInView(true)
      const card = page.locator(`[data-workstream="${item.id}"]`).first()
      const box = (await card.boundingBox())!
      await page.mouse.move(box.x + 100, box.y + 50)
      await page.mouse.down()
      await page.mouse.move(box.x + 160, box.y + 100, { steps: 8 })
      await page.mouse.up()
      await page.waitForFunction(async (id) => {
        const result = await fetch('/workstreams/_api/status').then((response) => response.json())
        return Boolean(result.layout[id])
      }, item.id)
      const afterMove = (await store.get(item.id))!
      assert({
        given: 'a project card dragged on Map',
        should: 'preserve the work revision',
        actual: afterMove.revision,
        expected: current.revision,
      })
      await page.getByText('Timeline', { exact: true }).click()
      await page.locator('.sky-workstreams-week').first().waitFor()
      await page.getByText('Map', { exact: true }).click()
      await page.locator(`[data-workstream="${item.id}"]`).first().click()
      const note = 'The invited group scope is agreed. Prepare the partner update using that decision.'
      const contextRequests: string[] = []
      await page.route('**/workstreams/_api/*/context', async (route) => {
        const payload = route.request().postDataJSON() as { operationId: string }
        contextRequests.push(payload.operationId)
        if (contextRequests.length === 1) {
          // Lose the response after the real route saved the note; retry must reuse that operation.
          await route.fetch()
          await route.abort('failed')
        } else await route.continue()
      })
      const composer = page.getByRole('textbox', {
        name: 'What changed, or what would you like to move forward?',
        exact: true,
      })
      await composer.fill(note)
      await page.getByRole('button', { name: 'Send to Sky', exact: true }).click()
      await page.getByRole('alert').filter({ hasText: 'fetch' }).waitFor()
      await page.getByRole('button', { name: 'Send to Sky', exact: true }).click()
      await page.getByRole('button', { name: 'Open in Outbox ↗', exact: true }).waitFor()
      current = (await store.get(item.id))!
      assert({
        given: 'a note saved before its response was lost, then retried through Send to Sky',
        should: 'save it once, reuse its operation, and ask for one review without granting ongoing responsibility',
        actual: [
          current.notes.split(note).length - 1,
          contextRequests.length,
          contextRequests[0] === contextRequests[1],
          current.sky.mode,
          calls,
        ],
        expected: [1, 2, true, item.sky.mode, 2],
      })
      await page.getByRole('button', { name: 'Open in Outbox ↗', exact: true }).click()
      await page.locator('.sky-outbox-draft').waitFor()
      const queued = (await outbox.list())[0]!
      current = (await store.get(item.id))!
      assert({
        given: 'a later Sky review after the recorded decision',
        should: 'prepare one linked local communication without claiming native placement or sending',
        actual: [
          queued.status,
          queued.conversation.target,
          current.activities.find((activity) => activity.title === 'Prepare partner update')!.outboxId,
          calls,
        ],
        expected: ['needs_review', null, queued.id, 2],
      })
      // A link saved in a day file before workstreams became projects still opens the project.
      await page.goto(`${origin}/workstreams/${item.id}`)
      await page.waitForURL(`${origin}/projects/${item.id}`)
      await page.locator('.sky-workstream-detail').waitFor()
      await page.waitForFunction((title) => document.title === title, `sky · ${item.title}`)
      assert({
        given: 'the address older day-file links use',
        should: 'open the same project at its current address and name it in the tab',
        actual: [page.url(), await page.title()],
        expected: [`${origin}/projects/${item.id}`, `sky · ${item.title}`],
      })
      await composer.fill('The next discussion is scheduled; no preparation is needed yet.')
      await page.getByRole('button', { name: 'Save note only', exact: true }).click()
      await page.getByText('Note saved to this project.', { exact: true }).waitFor()
      await page.getByRole('tab', { name: 'Work', exact: false }).click()
      await page.getByRole('heading', { name: 'Actions & follow-through', exact: true }).waitFor()
      await page.getByRole('tab', { name: 'Details', exact: true }).click()
      await page.getByRole('heading', { name: 'People, timing & details', exact: true }).waitFor()
      await page.getByText('Working notes', { exact: true }).click()
      await page
        .getByText('Working notes', { exact: true })
        .locator('..')
        .getByText('The next discussion is scheduled; no preparation is needed yet.', { exact: true })
        .waitFor()
      assert({
        given: 'Save note only and the secondary project views',
        should: 'preserve the note and access to the complete work without starting another Sky run',
        actual: calls,
        expected: 2,
      })
      await page.getByRole('tab', { name: 'Brief', exact: true }).click()
      await maybeScreenshot(page, 'sky-workstreams-integrated.png', { fullPage: true })
      assert({
        given: 'the complete app flow and a reload',
        should: 'raise no browser errors and retain the same work',
        actual: [errors, (await store.list()).length],
        expected: [[], 1],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'projects main app delegates work, delivers Slack reports, and keeps email reports in review',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-agentic-e2e-'))
    const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root, () =>
      NOW.slice(0, 10),
    )
    const outboxStore = new OutboxStore(path.join(root, 'outbox'), path.join(root, 'outbox-state'))
    const outbox = createWorkstreamOutbox({
      workstreams: store,
      store: outboxStore,
      sources: new SavedMessages(root, { Slack: [], Email: [] }),
      now: () => NOW,
    })
    const sent: ReportDeliveryRecord[] = []
    let clock = NOW
    let reports = 0
    const delivery = createReportDelivery({
      store,
      outbox,
      outboxStore,
      now: () => clock,
      transport: {
        send: async (record, authorize) => {
          await authorize()
          sent.push(record)
          return {
            id: 'slack1',
            medium: 'slack',
            url: 'https://atlas.slack.com/archives/C12345678/p1800000000123456',
          }
        },
      },
    })
    await writeFile(path.join(root, 'feedback.md'), FEEDBACK)
    let item = await store.create(
      WorkstreamSchema.parse({
        id: 'atlas',
        title: 'Launch the Atlas pilot',
        outcome: 'An agreed pilot scope supported by customer evidence.',
        created: NOW,
        updated: NOW,
        activities: [
          { id: 'scope', title: 'Prepare the pilot scope', executor: 'sky', state: 'ready' },
          { id: 'approval', title: 'Choose the pilot approach', kind: 'decision', state: 'ready' },
        ],
        sources: [
          { id: 'feedback', path: 'feedback.md', label: 'Pilot feedback', sensitive: false, stakeholderIds: ['jane'] },
        ],
        stakeholders: [{ id: 'jane', name: 'Jane Doe', role: 'Pilot lead' }],
        reporting: [
          {
            id: 'board',
            audience: 'Advisors',
            medium: 'slack',
            cadenceDays: 7,
            permittedSourceIds: ['feedback'],
            artifacts: ['Presentation', 'Loom'],
            allowSensitive: false,
          },
        ],
        proposals: [
          {
            id: 'coordination',
            kind: 'coordination',
            title: 'People and timing',
            reason: 'Details from the intention.',
            coordination: {
              stakeholders: [
                { name: 'Jane Doe', role: 'Pilot lead', basis: 'stated', reason: 'Named as the pilot lead.' },
              ],
              timeline: { due: '2025-04-01', basis: 'stated', reason: 'The requested pilot deadline.' },
            },
          },
        ],
      }),
      NOW,
    )
    const unavailable = async (): Promise<never> => {
      throw new Error('This action is outside the fixture.')
    }
    const app = createTestHttpApp(
      [path.join(root, 'workstreams'), path.join(root, 'time'), path.join(root, 'outbox')],
      {
        chat: { createSession: unavailable, timeDir: path.join(root, 'time') },
        workstreams: {
          store,
          now: () => clock,
          today: () => NOW.slice(0, 10),
          setup: async () => ({}),
          automation: async () => null,
          draft: unavailable,
          run: (id, request, trigger, reportingId) =>
            runWorkstream({
              store,
              id,
              request,
              trigger,
              reportingId,
              now: clock,
              reportDelivery: delivery,
              propose: unavailable,
              report: async (context) => {
                reports++
                const policy = ReportingSchema.parse(context.reporting)
                const ready =
                  policy.medium === 'email' || policy.attachments?.some((attachment) => attachment.name === 'Loom')
                return {
                  title: 'Atlas pilot update',
                  body:
                    policy.medium === 'email'
                      ? 'The pilot is ready for your review.'
                      : ready
                        ? 'The complete pilot update includes its recording and presentation.'
                        : 'The pilot update still needs its recording.',
                  missingInputs: ready ? [] : ['Record the Loom and provide its link.'],
                }
              },
            }),
          planDay: unavailable,
          reportDelivery: delivery,
        },
      },
    )
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      // The editor opened over the project, which is a dialog itself.
      const modal = () => page.getByRole('dialog').and(page.locator(':not(.sky-workstream-dialog)'))
      await page.goto(`http://127.0.0.1:${address.port}/projects/${item.id}`)
      await page.getByRole('tab', { name: /^Work/ }).click()
      await page.locator('.sky-workstream-coordination').getByText('By 2025-04-01').waitFor()
      await page.getByRole('button', { name: 'Apply suggestion', exact: true }).click()
      await page.locator('.sky-workstream-coordination').waitFor({ state: 'hidden' })
      assert({
        given: 'a concrete coordination proposal accepted from the main app',
        should: 'apply its deadline through the real controller without inventing execution authority',
        actual: [(await store.get(item.id))!.due, (await store.getGrant(item.id)).mode],
        expected: ['2025-04-01', 'off'],
      })
      await page.getByRole('button', { name: 'Choose the pilot approach', exact: true }).click()
      await page.getByRole('button', { name: 'Who decides', exact: true }).click()
      await page.getByRole('combobox', { name: 'Decision responsibility', exact: true }).click()
      await page.getByRole('option', { name: 'Sky may decide within the boundaries below', exact: true }).click()
      await page
        .getByLabel('Context and boundaries', { exact: true })
        .fill('Choose the focused pilot only when its lead confirms readiness.')
      await page.getByRole('button', { name: '＋ Choice', exact: true }).click()
      await page.getByLabel('Choice', { exact: true }).fill('Proceed with the focused pilot')
      await page.getByRole('button', { name: '＋ Assumption', exact: true }).click()
      await page.getByLabel('Assumption', { exact: true }).fill('The pilot lead is ready.')
      await modal().getByLabel('Pilot feedback', { exact: true }).first().check()
      await page.getByRole('combobox', { name: 'What do we know?', exact: true }).click()
      await page.getByRole('option', { name: 'I confirm this assumption', exact: true }).click()
      await page.getByLabel('Required for this decision', { exact: true }).check()
      await modal().getByLabel('Pilot feedback', { exact: true }).last().check()
      await modal().getByLabel('Jane Doe', { exact: true }).check()
      await page.getByLabel('Minimum confidence (%)', { exact: true }).fill('95')
      await maybeScreenshot(page, 'sky-workstreams-decision-authority.png')
      await page.getByRole('button', { name: 'Delegate this decision', exact: true }).click()
      await page.getByRole('heading', { name: 'Decisions Sky is handling', exact: true }).waitFor()
      item = (await store.get(item.id))!
      const permission = await store.getGrant(item.id)
      const assumption = item.activities.find((activity) => activity.id === 'approval')!.decisionAssumptions![0]!
      assert({
        given: 'a decision delegated through the real main-app route',
        should:
          'bind exact title, stakeholder input, confidence, and server-observed assumption evidence without enabling ongoing automation',
        actual: [
          permission.decisionPolicies.approval.mode,
          permission.decisionPolicies.approval.activityTitle,
          permission.decisionPolicies.approval.requiredStakeholderIds,
          permission.decisionPolicies.approval.minConfidence,
          assumption.status,
          assumption.sourceVersions.feedback,
          item.sky.mode,
        ],
        expected: ['delegate', 'Choose the pilot approach', ['jane'], 0.95, 'confirmed', hash(FEEDBACK), 'off'],
      })

      await page.getByRole('button', { name: 'Prepare the pilot scope', exact: true }).click()
      await page.getByRole('button', { name: 'Define done', exact: true }).click()
      await page.getByRole('combobox', { name: 'Completion responsibility', exact: true }).click()
      await page
        .getByRole('option', { name: 'Verify the agreed deliverable and mark it complete', exact: true })
        .click()
      await page
        .getByLabel('What must the deliverable accomplish?', { exact: true })
        .fill('Summarize pilot constraints and cite the supplied feedback.')
      await modal().getByLabel('Pilot feedback', { exact: true }).check()
      await page.getByRole('button', { name: 'Delegate completion', exact: true }).click()
      await page.getByRole('button', { name: 'Completion rule', exact: true }).waitFor()
      const completion = await store.getGrant(item.id)
      assert({
        given: 'an exact deliverable completion rule saved in the app',
        should: 'persist the scoped rule while preserving existing decision authority',
        actual: [
          completion.actionPolicies.scope.activityTitle,
          completion.actionPolicies.scope.requiredSourceIds,
          completion.decisionPolicies.approval.mode,
        ],
        expected: ['Prepare the pilot scope', ['feedback'], 'delegate'],
      })

      await page.locator('.sky-workstream-detail').getByText('Details', { exact: true }).click()
      await page.getByRole('button', { name: 'Edit reporting', exact: true }).click()
      await page.getByLabel('Include this project · Sensitive', { exact: true }).check()
      assert({
        given: 'the full project selected as report context',
        should: 'leave sensitive audience permission unchanged until explicitly set',
        actual: await page.getByLabel('This audience may receive sensitive information', { exact: true }).isChecked(),
        expected: false,
      })
      await page.getByRole('button', { name: 'Save details', exact: true }).click()
      await modal().waitFor({ state: 'hidden' })
      item = (await store.get(item.id))!
      assert({
        given: 'report source selection saved through the real controller',
        should: 'record the brief as sensitive and keep its audience access separate',
        actual: [
          item.sources.find((source) => source.path === item.path)?.sensitive,
          item.reporting[0].allowSensitive,
          item.reporting[0].permittedSourceIds.length,
        ],
        expected: [true, false, 2],
      })
      await page.getByRole('button', { name: 'Edit reporting', exact: true }).click()
      await page.getByLabel('This audience may receive sensitive information', { exact: true }).check()
      await page.getByRole('button', { name: 'Save details', exact: true }).click()
      await modal().waitFor({ state: 'hidden' })

      await page.getByRole('button', { name: 'Set up delivery', exact: true }).click()
      await page.getByRole('combobox', { name: 'How should this update reach them?', exact: true }).click()
      await page
        .getByRole('option', { name: 'Sky sends the recurring report to this destination', exact: true })
        .click()
      await page
        .getByLabel('Slack channel or conversation link', { exact: true })
        .fill('https://atlas.slack.com/archives/C12345678')
      await maybeScreenshot(page, 'sky-workstreams-report-authority.png')
      await page.getByRole('button', { name: 'Authorize recurring delivery', exact: true }).click()
      await modal().waitFor({ state: 'hidden' })
      const reportGrant = await delivery.grant(item.id, 'board')
      assert({
        given: 'explicit recurring delivery configuration through the app',
        should: 'save the exact external account and audience without sending anything during configuration',
        actual: [reportGrant.mode, reportGrant.target, reportGrant.scopeCurrent, sent.length],
        expected: ['send', { medium: 'slack', workspace: 'https://atlas.slack.com/', channelId: 'C12345678' }, true, 0],
      })

      await page.getByRole('button', { name: 'Prepare fresh report', exact: true }).click()
      await page.getByRole('button', { name: 'Review & send', exact: true }).waitFor()
      const incomplete = (await delivery.list(item.id)).deliveries[0]!
      const originalCadence = (await store.get(item.id))!.reporting[0].nextDueAt
      assert({
        given: 'a freshly prepared report with missing factual input and a recording',
        should: 'retain its blockers for review',
        actual: [
          reports,
          incomplete.status,
          incomplete.blockers.some((blocker) => blocker.includes('Loom')),
          sent.length,
        ],
        expected: [1, 'review', true, 0],
      })
      await page.getByRole('button', { name: 'Review & send', exact: true }).click()
      await page.getByRole('button', { name: 'Approve & send this report', exact: true }).click()
      assert({
        given: 'an incomplete report with required artifact links still missing',
        should: 'remain unsent',
        actual: sent.length,
        expected: 0,
      })
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Edit reporting', exact: true }).click()
      await page.getByLabel('Presentation link', { exact: true }).fill('https://example.com/pilot-presentation')
      await page.getByLabel('Loom link', { exact: true }).fill('https://example.com/pilot-recording')
      await page.getByRole('button', { name: 'Save details', exact: true }).click()
      await modal().waitFor({ state: 'hidden' })
      clock = '2025-03-15 12:01'
      const freshResponse = page.waitForResponse(
        (response) => response.url().endsWith('/reporting/board/prepare') && response.request().method() === 'POST',
      )
      await page.getByRole('button', { name: 'Prepare fresh report', exact: true }).click()
      const freshRun = await (await freshResponse).json()
      assert({
        given: 'the explicit regeneration endpoint',
        should: 'finish the fresh audience report',
        actual: freshRun.status,
        expected: 'completed',
      })
      const refreshedDeliveries = (await delivery.list(item.id)).deliveries
      const prepared = refreshedDeliveries.find((record) => record.id !== incomplete.id)!
      assert({
        given: 'persistent artifact links followed by an explicit fresh audience report',
        should: 'regenerate from those inputs and retain the existing reporting cadence',
        actual: [
          reports,
          prepared.blockers.some((blocker) => blocker.includes('Loom')),
          prepared.attachments.length,
          (await store.get(item.id))!.reporting[0].nextDueAt,
        ],
        expected: [2, false, 2, originalCadence],
      })
      const queued = (await outboxStore.get(prepared.outboxId!))!
      await outboxStore.put(
        { ...queued, draft: 'The pilot is ready for your scope decision. This is the reviewed wording.', edited: true },
        queued.revision,
      )
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.getByRole('button', { name: 'Review & send', exact: true }).click()
      await modal()
        .getByText('The pilot is ready for your scope decision. This is the reviewed wording.', { exact: true })
        .waitFor()
      await page.getByRole('button', { name: 'Approve & send this report', exact: true }).click()
      await modal().waitFor({ state: 'hidden' })
      await page.getByText('Sent · provider receipt recorded', { exact: true }).waitFor()
      const delivered = (await delivery.get(item.id, prepared.id))!
      assert({
        given: 'the complete regenerated report explicitly approved in the main app',
        should:
          'send exactly the current Outbox wording and persistent artifact links through the real controller and record the provider receipt',
        actual: [sent.length, sent[0]?.body, sent[0]?.attachments, delivered.status, delivered.receipt?.id],
        expected: [
          1,
          'The pilot is ready for your scope decision. This is the reviewed wording.',
          [
            { name: 'Presentation', url: 'https://example.com/pilot-presentation' },
            { name: 'Loom', url: 'https://example.com/pilot-recording' },
          ],
          'sent',
          'slack1',
        ],
      })
      await maybeScreenshot(page, 'sky-workstreams-agentic-integrated.png', { fullPage: true })
      for (const title of ['Choose the pilot approach', 'Prepare the pilot scope']) {
        // Browse work is on the page, under the open project's dialog.
        await page.getByRole('button', { name: 'Close project', exact: true }).click()
        await page.getByRole('button', { name: 'Browse work', exact: true }).click()
        await modal().getByRole('button', { name: title, exact: true }).click()
        await modal().waitFor({ state: 'hidden' })
        await page.waitForFunction((expected) => document.activeElement?.textContent === expected, title)
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert({
          given: 'browsing to an activity of a project',
          should: 'open the project on that activity and focus its actual row after the navigation dialog closes',
          actual: await page.evaluate(() => [
            document.activeElement?.textContent,
            new URLSearchParams(window.location.search).get('activity'),
          ]),
          expected: [title, title === 'Choose the pilot approach' ? 'approval' : 'scope'],
        })
      }

      const emailItem = await store.create(
        WorkstreamSchema.parse({
          id: 'email-review',
          title: 'Prepare the Atlas pilot email',
          outcome: 'A pilot update ready for Jane to review.',
          created: NOW,
          updated: clock,
          sources: [{ id: 'feedback', path: 'feedback.md', label: 'Pilot feedback', sensitive: false }],
          reporting: [
            {
              id: 'advisors-email',
              audience: 'Advisors',
              medium: 'email',
              cadenceDays: 7,
              permittedSourceIds: ['feedback'],
              artifacts: [],
            },
          ],
        }),
        clock,
      )
      await page.goto(`http://127.0.0.1:${address.port}/projects/${emailItem.id}`)
      await page.locator('.sky-workstream-detail').getByText('Details', { exact: true }).click()
      await page.getByRole('button', { name: 'Review settings', exact: true }).click()
      assert({
        given: 'email reporting settings in the main app',
        should: 'offer account and recipient review settings without automatic delivery controls',
        actual: [
          await modal()
            .getByText('Email reports are prepared for your review in Outbox. Sky does not send email.', {
              exact: true,
            })
            .isVisible(),
          await modal().getByRole('combobox', { name: 'How should this update reach them?', exact: true }).count(),
          await modal().getByRole('button', { name: 'Authorize recurring delivery', exact: true }).count(),
          await modal().getByLabel('Maximum deliveries per day', { exact: true }).count(),
        ],
        expected: [true, 0, 0, 0],
      })
      await modal().getByLabel('From account', { exact: true }).fill('jane@example.com')
      await modal().getByLabel('To', { exact: true }).fill('advisors@example.com')
      await modal().getByRole('button', { name: 'Save review preference', exact: true }).click()
      await modal().waitFor({ state: 'hidden' })
      const emailGrant = await delivery.grant(emailItem.id, 'advisors-email')
      assert({
        given: 'email review preferences saved through the real controller',
        should: 'retain the exact account and recipient in review mode without sending email',
        actual: [emailGrant.mode, emailGrant.target, sent.length],
        expected: ['review', { medium: 'email', account: 'jane@example.com', to: ['advisors@example.com'] }, 1],
      })
      await page.getByRole('button', { name: 'Prepare fresh report', exact: true }).click()
      await page.getByRole('button', { name: 'Review report', exact: true }).waitFor()
      const emailReport = (await delivery.list(emailItem.id)).deliveries[0]!
      assert({
        given: 'a complete email report with its account and recipient configured',
        should: 'prepare it in Outbox for review and expose no send action or recurring-send authorization',
        actual: [
          emailReport.status,
          Boolean(emailReport.outboxId),
          await page.getByRole('button', { name: 'Review & send', exact: true }).count(),
          await page.getByText('Recurring delivery authorized', { exact: true }).count(),
          sent.map((record) => record.target?.medium),
        ],
        expected: ['review', true, 0, 0, ['slack']],
      })
      await page.getByRole('button', { name: 'Review report', exact: true }).click()
      await modal().getByText('The pilot is ready for your review.', { exact: true }).waitFor()
      assert({
        given: 'the prepared email report opened for review',
        should: 'provide Outbox access without an approval-to-send button',
        actual: [
          await modal().getByRole('button', { name: 'Approve & send this report', exact: true }).count(),
          await modal().getByRole('button', { name: 'Open in Outbox ↗', exact: true }).isVisible(),
        ],
        expected: [0, true],
      })
      await modal().getByRole('button', { name: 'Open in Outbox ↗', exact: true }).click()
      await page.waitForURL(`**${outboxHref(emailReport.outboxId!)}`)
      assert({
        given: 'the complete integrated delegation and delivery flow',
        should: 'raise no browser errors',
        actual: errors,
        expected: [],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
    }
  },
)
