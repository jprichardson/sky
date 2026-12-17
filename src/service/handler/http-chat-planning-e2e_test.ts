import * as path from 'node:path'
import { currentDraftVersion } from '#lib/writingVoice/draftTypes.ts'
import { assert, test } from '#test'
import {
  correctedOnce,
  EDITED_DRAFT,
  ORIGINAL_DRAFT,
  WARM_DRAFT,
  writingDraftTestHost,
} from './chat/draftsTestHelpers.ts'
import { planTestHost, samplePlan } from './chat/planTestHelpers.ts'
import { type ReplyTestCall, replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import {
  caretAtComposerEnd,
  composerDraft,
  composerText,
  maybeScreenshot,
  retype,
  runWysiwygE2e,
  selectWords,
  waitForSettle,
} from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'live plan stays anchored and usable on desktop and mobile through handoff, pause, and reload',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock plan notebook\n',
        tempPrefix: 'sky-chat-plan-e2e-',
        day: true,
        chat: (root) =>
          planTestHost(root, async (plan, { sink, abortSignal, messages }) => {
            if (JSON.stringify(messages.at(-1)).includes('Check for duplicate documents first.')) {
              sink.write('The example documents contain no duplicates.')
              return
            }
            if (JSON.stringify(messages).includes('What is two plus two?')) {
              sink.write('Four.')
              return
            }
            if (!plan.plan) await plan.update(samplePlan())
            sink.write(
              'I have confirmed the example sources.\n\nI will keep the checklist updated as I collect the documents.',
            )
            await plan.wait(
              'Finish sign-in to the example provider on the computer running Sky.',
              'browser',
              abortSignal,
            )
            if (!abortSignal?.aborted) {
              await new Promise<void>((resolve) =>
                abortSignal!.addEventListener('abort', () => resolve(), { once: true }),
              )
            }
          }),
      },
      async ({ page, origin, errors }) => {
        try {
          await page.setViewportSize({ width: 1512, height: 1000 })
          await page.goto(`${origin}/thread/plan-example`)
          await page.locator('.sky-composer [role="textbox"]').fill('Collect the example documents.')
          await page.getByRole('button', { name: 'Send', exact: true }).click()
          await page.getByRole('complementary', { name: 'Plan', exact: true }).waitFor()
          await page.locator('.sky-plan-attention').getByText('Needs you', { exact: true }).waitFor()
          const view = page.getByRole('button', { name: 'View plan' })
          const outcome = samplePlan().outcome
          const detail = samplePlan().steps[0]!.detail
          assert({
            given: 'a desktop plan opened for the first time',
            should: 'show checklist titles and progress with its longer descriptions collapsed',
            actual: [
              await page.getByText(outcome, { exact: true }).count(),
              await page.getByText(detail, { exact: true }).count(),
              await page.getByRole('button', { name: 'Show details', exact: true }).isVisible(),
              await page.locator('.sky-plan-intro [role="progressbar"]').isVisible(),
            ],
            expected: [0, 0, true, true],
          })
          await page.getByRole('button', { name: 'Show details', exact: true }).click()
          await page.getByText(detail, { exact: true }).waitFor()
          assert({
            given: 'explicitly expanded plan details',
            should: 'show the outcome and report expanded state',
            actual: [
              await page.getByText(outcome, { exact: true }).isVisible(),
              await page.getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-expanded'),
            ],
            expected: [true, 'true'],
          })
          await page.getByRole('button', { name: 'Hide details', exact: true }).click()
          await maybeScreenshot(page, 'sky-chat-plan-desktop.png', { fullPage: true })
          assert({
            given: 'a desktop task needing a browser handoff',
            should: 'show its checklist and an explicit anchored entry point',
            actual: [
              await view.isVisible(),
              await page.locator('.sky-plan-steps > li').count(),
              Math.abs(
                (await page.locator('.sky-plan-bar').boundingBox())!.y -
                  ((await page.locator('.sky-chat-head').boundingBox())!.y +
                    (await page.locator('.sky-chat-head').boundingBox())!.height),
              ) < 2,
            ],
            expected: [true, 3, true],
          })
          await page.locator('.sky-composer [role="textbox"]').fill('Check for duplicate documents first.')
          await page.getByRole('button', { name: 'Send instruction', exact: true }).click()
          await page.locator('.sky-plan-queue-note').waitFor()
          assert({
            given: 'a new instruction during a browser handoff',
            should: 'accept it visibly and preserve the current work',
            actual: [
              await composerText(page.locator('.sky-composer [role="textbox"]')),
              (await page.locator('.sky-plan-queue-note').innerText()).includes('1 instruction waiting'),
            ],
            expected: ['', true],
          })
          await page.getByRole('button', { name: 'Chat', exact: true }).click()
          await page.locator('.sky-composer [role="textbox"]').fill('What is two plus two?')
          await page.getByRole('button', { name: 'Send', exact: true }).click()
          await page.getByText('Four.', { exact: true }).waitFor()
          assert({
            given: 'a second chat while the original task is waiting',
            should: 'answer independently without creating a checklist',
            actual: [await view.count(), (await page.title()).includes('What is two plus two')],
            expected: [0, true],
          })
          await page.goBack()
          await page.getByRole('complementary', { name: 'Plan', exact: true }).waitFor()
          assert({
            given: 'back navigation to the running task',
            should: 'restore its title, handoff and queued instruction',
            actual: [
              (await page.title()).includes('Collect the example documents'),
              await page.locator('.sky-plan-queue-note').count(),
              (await page.locator('.sky-plan-bar').innerText()).includes('Needs you'),
            ],
            expected: [true, 1, true],
          })
          await page.getByRole('button', { name: 'Close plan', exact: true }).click()
          await page.reload()
          await view.waitFor()
          assert({
            given: 'a closed plan after reload',
            should: 'respect the dismissal while showing Needs you',
            actual: [
              await page.locator('.sky-plan-panel').count(),
              (await page.locator('.sky-plan-bar').innerText()).includes('Needs you'),
              await view.isVisible(),
            ],
            expected: [0, true, true],
          })
          await page.setViewportSize({ width: 390, height: 844 })
          await view.click()
          const dialog = page.getByRole('dialog')
          await dialog.waitFor()
          assert({
            given: 'the phone plan drawer',
            should: 'start compact and keep sign-in help visible',
            actual: [
              await dialog.getByText(outcome, { exact: true }).count(),
              await dialog.getByText(detail, { exact: true }).count(),
              await dialog.getByRole('button', { name: 'Show details', exact: true }).isVisible(),
              await dialog.locator('.sky-plan-attention').isVisible(),
            ],
            expected: [0, 0, true, true],
          })
          await dialog.getByRole('button', { name: 'Show details', exact: true }).click()
          await dialog.getByText(detail, { exact: true }).waitFor()
          await dialog.getByRole('button', { name: 'Hide details', exact: true }).click()
          await dialog.getByRole('button', { name: 'I’ve finished — continue', exact: true }).click()
          await dialog.getByRole('button', { name: 'Pause', exact: true }).click()
          await dialog.getByRole('button', { name: 'Resume', exact: true }).waitFor()
          await maybeScreenshot(page, 'sky-chat-plan-mobile.png', { fullPage: true })
          await page.keyboard.press('Escape')
          await dialog.waitFor({ state: 'hidden' })
          assert({
            given: 'a dismissed phone drawer after pausing',
            should: 'keep View plan near the top, preserve chat, and avoid horizontal overflow',
            actual: [
              (await view.boundingBox())!.y < 260,
              await page
                .locator('.sky-plan-bar')
                .innerText()
                .then((text) => text.includes('Paused')),
              await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
            ],
            expected: [true, true, false],
          })
          await page.setViewportSize({ width: 320, height: 700 })
          await view.click()
          await dialog.waitFor()
          assert({
            given: 'a small phone',
            should: 'keep the drawer controls within the viewport',
            actual: await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            expected: true,
          })
          await dialog.getByRole('button', { name: 'Send now', exact: true }).click()
          await page.keyboard.press('Escape')
          await page.getByText('The example documents contain no duplicates.', { exact: true }).waitFor()
          await page.locator('.sky-plan-queue-note').waitFor({ state: 'hidden' })
          const delivered = await (await page.request.get(`${origin}/chat/plan-example`)).json()
          assert({
            given: 'Send now on an instruction held by Pause, on a phone',
            should: 'deliver it once, clear its queue notice, and keep the plan paused and the title specific',
            actual: [
              delivered.plan.status,
              delivered.queued,
              (await page.title()).includes('Collect the example documents'),
              errors,
            ],
            expected: ['paused', [], true, []],
          })
        } finally {
          await page.request.post(`${origin}/chat/plan-example/stop`, { data: {} }).catch(() => {})
        }
      },
    )
  },
)

test(
  {
    name: 'five-document review continues in a Slack-style response thread with independent agent work',
    timeout: 60000,
  },
  async (t) => {
    let release!: () => void
    let started!: () => void
    const startedDraft = new Promise<void>((resolve) => {
      started = resolve
    })
    const drafting = new Promise<void>((resolve) => {
      release = resolve
    })
    let firstDraft = true
    const calls: ReplyTestCall[] = []
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '# Mock review notebook\n',
          tempPrefix: 'sky-reply-ui-',
          day: true,
          chat: (base) =>
            replyThreadTestHost(base, {
              calls,
              wait: async (call) => {
                if (call.reply && firstDraft) {
                  firstDraft = false
                  started()
                  await drafting
                }
              },
            }),
        },
        async ({ page, origin, errors }) => {
          await page.setViewportSize({ width: 1600, height: 1050 })
          await page.goto(`${origin}/thread/review`)
          const main = page.locator('.sky-split-main')
          const mainComposer = main.getByRole('textbox', { name: 'Message sky…', exact: true })
          await mainComposer.fill('Review these five related mock contracts together.')
          await main.locator('input[type="file"]').setInputFiles(
            ['A', 'B', 'C', 'D', 'E'].map((letter) => ({
              name: `mock-contract-${letter}.md`,
              mimeType: 'text/markdown',
              buffer: Buffer.from(`# Mock contract ${letter}\n\nThe shared term is Widget.`),
            })),
          )
          await main.getByRole('button', { name: 'Send', exact: true }).click()
          await main.getByText('All five agreements have been reviewed together.', { exact: true }).waitFor()
          await mainComposer.fill('A main-chat draft that must survive opening and closing the thread.')
          await main.getByRole('button', { name: 'Work on this…', exact: true }).click()
          const panel = page.getByRole('complementary', { name: 'Thread', exact: true })
          const replyComposer = panel.getByRole('textbox', { name: 'Discuss or request changes…', exact: true })
          await replyComposer.waitFor()
          const boxes = await Promise.all([main.boundingBox(), panel.boundingBox()])
          assert({
            given: 'Work on this on the combined review',
            should: 'open beside the original conversation with its own focused composer and no nested-thread actions',
            actual: {
              sideBySide: boxes[0]!.x + boxes[0]!.width <= boxes[1]!.x + 1,
              focused: await replyComposer.evaluate((element) => element === document.activeElement),
              nested: await panel.getByRole('button', { name: 'Work on this…', exact: true }).count(),
              source: await panel
                .getByText('All five agreements have been reviewed together.', { exact: true })
                .count(),
              earlierUser: await panel
                .getByText('Review these five related mock contracts together.', { exact: true })
                .count(),
            },
            expected: { sideBySide: true, focused: true, nested: 0, source: 1, earlierUser: 0 },
          })
          await replyComposer.fill('Draft a response to the team in my voice based on the five reviews.')
          await panel.getByRole('button', { name: 'Send', exact: true }).click()
          await startedDraft
          await panel.getByRole('button', { name: 'Close thread', exact: true }).click()
          assert({
            given: 'closing a thread while its specialist runs',
            should: 'keep the parent draft intact and the refinement out of the main transcript',
            actual: {
              draft: await composerText(mainComposer),
              leaked: await main
                .getByText('Draft a response to the team in my voice based on the five reviews.', { exact: true })
                .count(),
            },
            expected: { draft: 'A main-chat draft that must survive opening and closing the thread.', leaked: 0 },
          })
          await main.locator('.sky-reply-thread-link').waitFor()
          await main.locator('.sky-reply-thread-link').click()
          await replyComposer.waitFor()
          release()
          await panel.getByText('Dear team,', { exact: true }).waitFor()
          await replyComposer.fill('Make the response warmer.')
          await panel.getByRole('button', { name: 'Send', exact: true }).click()
          await panel.getByText('2 replies', { exact: true }).waitFor()
          await main.getByRole('button', { name: '2 replies', exact: true }).waitFor()
          await maybeScreenshot(page, 'sky-reply-thread-desktop.png', { fullPage: true })

          await page.setViewportSize({ width: 430, height: 900 })
          await page.waitForFunction(() => document.querySelector('.sky-side')!.getBoundingClientRect().right <= 1)
          await replyComposer.waitFor()
          const phone = await panel.boundingBox()
          assert({
            given: 'a narrow screen',
            should: 'keep the thread in view and the composer unobstructed',
            actual: {
              inViewport: phone!.x >= 0 && phone!.x + phone!.width <= 431,
              reachable: await replyComposer.evaluate((element) => {
                const box = element.getBoundingClientRect()
                return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
              }),
            },
            expected: { inViewport: true, reachable: true },
          })
          await maybeScreenshot(page, 'sky-reply-thread-mobile.png', { fullPage: true })
          await replyComposer.fill('An unfinished revision that belongs only to this reply thread.')
          await panel.locator('input[type="file"]').setInputFiles({
            name: 'Revision-notes.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('Synthetic revision notes.'),
          })
          await panel.locator('.sky-chat-draft-status').waitFor({ state: 'detached' })
          await panel.getByRole('button', { name: 'Close thread', exact: true }).click()
          await page.setViewportSize({ width: 1600, height: 1050 })
          await page.reload()
          await main.locator('.sky-reply-thread-link').waitFor()
          await main.locator('.sky-reply-thread-link').click()
          await panel.getByText('2 replies', { exact: true }).waitFor()
          await panel.getByRole('button', { name: 'Remove Revision-notes.txt', exact: true }).waitFor()
          assert({
            given: 'main and reply composers both held unfinished drafts before refresh',
            should: 'restore each draft and keep the reply attachment in its own thread',
            actual: {
              main: await composerText(mainComposer),
              reply: await composerText(replyComposer),
              mainFiles: await main.locator('.sky-composer .sky-chat-file').count(),
              replyFiles: await panel.locator('.sky-composer .sky-chat-file').count(),
              cursorAtEnd: await caretAtComposerEnd(replyComposer),
            },
            expected: {
              main: 'A main-chat draft that must survive opening and closing the thread.',
              reply: 'An unfinished revision that belongs only to this reply thread.',
              mainFiles: 0,
              replyFiles: 1,
              cursorAtEnd: true,
            },
          })
          assert({
            given: 'the thread reopened after a page reload',
            should: 'retain the review tools, all five documents, and the refinement exchanges without browser errors',
            actual: {
              reviews: ['A', 'B', 'C', 'D', 'E'].every((letter) =>
                JSON.stringify(calls.find((call) => call.reply)?.messages).includes(`Mock contract ${letter}`),
              ),
              refined: await panel.getByText('Make the response warmer.', { exact: true }).count(),
              errors,
            },
            expected: { reviews: true, refined: 1, errors: [] },
          })
        },
      )
    } finally {
      release?.()
    }
  },
)

test(
  { name: 'a selection opens a saved fresh-chat composer without inheriting the parent history', timeout: 90000 },
  async (t) => {
    const calls: ReplyTestCall[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock selection notebook\n',
        tempPrefix: 'sky-chat-selection-',
        day: true,
        chat: (base) => ({
          ...replyThreadTestHost(base, { calls }),
          title: async () => 'Planning the week',
          selectionStarts: {
            dir: path.join(base, 'selection-starts'),
            name: async () => 'Atlas Next Steps',
            now: () => '2025-03-15T12:34:56Z',
          },
        }),
      },
      async ({ page, origin, errors }) => {
        await page.setViewportSize({ width: 1780, height: 1100 })
        await page.goto(`${origin}/thread/selection-parent`)
        const main = page.locator('.sky-split-main')
        const input = main.getByRole('textbox', { name: 'Message sky…', exact: true })
        await input.fill('An unrelated private planning detail belongs only in this original conversation.')
        await main.getByRole('button', { name: 'Send', exact: true }).click()
        await main.getByText('All five agreements have been reviewed together.', { exact: true }).waitFor()
        await input.fill('Keep this unfinished message in the original chat.')
        const body = main.locator('[data-speaker="Sky"] .sky-rendered').first()
        const points = await body.evaluate((element) => {
          const paragraphs = element.querySelectorAll('p')
          const first = paragraphs[0]!.firstChild!
          const last = paragraphs[paragraphs.length - 1]!.lastChild!
          const start = document.createRange()
          start.setStart(first, 0)
          start.setEnd(first, 1)
          const end = document.createRange()
          end.setStart(last, last.textContent!.length - 1)
          end.setEnd(last, last.textContent!.length)
          const a = start.getBoundingClientRect()
          const b = end.getBoundingClientRect()
          return { x1: a.left, y1: a.top + a.height / 2, x2: b.right, y2: b.top + b.height / 2 }
        })
        await page.mouse.move(points.x1, points.y1)
        await page.mouse.down()
        await page.mouse.move(points.x2, points.y2, { steps: 6 })
        await page.mouse.up()
        const selected = (await page.evaluate(() => document.getSelection()?.toString().trim()))!
        const action = page.getByRole('menuitem', { name: 'New chat about this…', exact: true })
        await action.waitFor()
        assert({
          given: 'a mouse drag across paragraphs in a reply',
          should: 'select the full passage and offer only the selection action',
          actual: {
            selected,
            items: await page.getByRole('menu', { name: 'Selected text' }).getByRole('menuitem').count(),
          },
          expected: {
            selected:
              'All five agreements have been reviewed together.\n\nThe shared terms need to be aligned before we draft the team response.',
            items: 1,
          },
        })
        await maybeScreenshot(page, 'sky-chat-selection-browser/desktop.png')
        await page.route(
          '**/chat/selections',
          (route) => route.fulfill({ status: 503, json: { message: 'Mock preparation failure.' } }),
          { times: 1 },
        )
        await action.click()
        await page.getByRole('alert').filter({ hasText: 'Mock preparation failure.' }).waitFor()
        assert({
          given: 'chat preparation fails',
          should: 'leave the source selection and unsent original message available for retry',
          actual: {
            selection: await page.evaluate(() => document.getSelection()?.toString().trim()),
            draft: await composerText(input),
          },
          expected: { selection: selected, draft: 'Keep this unfinished message in the original chat.' },
        })
        await page.evaluate(() => {
          const write = Storage.prototype.setItem
          Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('sky-chat-draft:2025-03-15_123456_Atlas-Next-Steps')) {
              Storage.prototype.setItem = write
              throw new DOMException('Mock full storage', 'QuotaExceededError')
            }
            write.call(this, key, value)
          }
        })
        await action.click()
        await page.getByRole('alert').filter({ hasText: 'This draft could not be saved in this browser.' }).waitFor()
        assert({
          given: 'browser storage cannot save the quote',
          should: 'keep the original conversation and highlighted text available instead of opening an empty chat',
          actual: {
            path: new URL(page.url()).pathname,
            selection: await page.evaluate(() => document.getSelection()?.toString().trim()),
            draft: await composerText(input),
          },
          expected: {
            path: '/thread/selection-parent',
            selection: selected,
            draft: 'Keep this unfinished message in the original chat.',
          },
        })
        const popup = page.waitForEvent('popup')
        await action.click()
        const fresh = await popup
        await fresh.waitForURL(`${origin}/thread/2025-03-15_123456_Atlas-Next-Steps-2`)
        const freshInput = fresh.getByRole('textbox', { name: 'Message sky…', exact: true })
        await freshInput.waitFor()
        const expectedQuote = `From [Planning the week](/thread/selection-parent#chat-selection-parent-reply-1) · Sky\n\n${selected
          .split('\n')
          .map((line) => (line ? `> ${line}` : '>'))
          .join('\n')}\n\n`
        await fresh.reload()
        await freshInput.waitFor()
        assert({
          given: 'a selection chat is opened and immediately reloaded',
          should: 'restore only the editable quote with the cursor below it, and make no conversational model call',
          actual: {
            text: await composerDraft(fresh, '2025-03-15_123456_Atlas-Next-Steps-2'),
            originalText: await composerText(input),
            originalPath: new URL(page.url()).pathname,
            calls: calls.length,
            cursorBelow: await freshInput.evaluate((element) => {
              const anchor = document.getSelection()?.anchorNode
              const leaf = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest('.end-block')
              return element === document.activeElement && leaf === element.lastElementChild && !leaf?.textContent
            }),
          },
          expected: {
            text: expectedQuote,
            originalText: 'Keep this unfinished message in the original chat.',
            originalPath: '/thread/selection-parent',
            calls: 1,
            cursorBelow: true,
          },
        })
        await maybeScreenshot(fresh, 'sky-chat-selection-browser/new-chat.png')
        await fresh.keyboard.type('What should we investigate before drafting?')
        await fresh.getByRole('button', { name: 'Send', exact: true }).click()
        await fresh.getByText('All five agreements have been reviewed together.', { exact: true }).last().waitFor()
        const state = await (await fresh.request.get(`${origin}/chat/2025-03-15_123456_Atlas-Next-Steps-2`)).json()
        const received = JSON.stringify(calls.at(-1)!.messages)
        assert({
          given: 'the first message is sent from the new conversation',
          should: 'start independently without the original user message, tool results, or parent relationship',
          actual: {
            calls: calls.length,
            inherited: state.inherited,
            parent: state.parent,
            selected: received.includes('All five agreements have been reviewed together.'),
            oldPrompt: received.includes('An unrelated private planning detail'),
            oldTools: received.includes('Mock contracts A, B, C, D and E'),
          },
          expected: { calls: 2, inherited: 0, parent: null, selected: true, oldPrompt: false, oldTools: false },
        })
        await fresh.close()

        await page.bringToFront()
        await page.setViewportSize({ width: 390, height: 844 })
        await body.scrollIntoViewIfNeeded()
        await body.evaluate((element) => {
          const selection = document.getSelection()!
          selection.removeAllRanges()
          const range = document.createRange()
          range.selectNodeContents(element)
          selection.addRange(range)
        })
        await action.waitFor()
        const menuBox = (await action.boundingBox())!
        assert({
          given: 'the same selection on a narrow screen',
          should: 'keep the whole action inside the viewport',
          actual:
            menuBox.x >= 0 && menuBox.x + menuBox.width <= 390 && menuBox.y >= 0 && menuBox.y + menuBox.height <= 844,
          expected: true,
        })
        await maybeScreenshot(page, 'sky-chat-selection-browser/mobile.png')
        await page.keyboard.press('Escape')
        await action.waitFor({ state: 'detached' })
        await page.keyboard.press('Shift+F10')
        await action.waitFor()
        assert({
          given: 'the selection menu is invoked from the keyboard',
          should: 'focus its action without dropping the selected text',
          actual: await action.evaluate((element) => element === document.activeElement),
          expected: true,
        })
        await page.evaluate(() => {
          window.open = () => null
        })
        await action.press('Enter')
        await page.waitForURL(`${origin}/thread/2025-03-15_123456_Atlas-Next-Steps-3`)
        assert({
          given: 'the browser blocks a new tab',
          should: 'open the saved quoted composer in this tab with no unexpected page errors',
          actual: [
            await composerDraft(page, '2025-03-15_123456_Atlas-Next-Steps-3'),
            errors.filter((error) => !error.includes('503')),
          ],
          expected: [expectedQuote, []],
        })
      },
    )
  },
)

test(
  {
    name: 'writing draft frames edit, copy, undo, compare versions, discuss, and recover unsaved text across reloads',
    timeout: 90000,
  },
  async (t) => {
    let host!: ReturnType<typeof writingDraftTestHost>
    let baseRoot = ''
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock drafting notebook\n',
        tempPrefix: 'sky-writing-draft-browser-',
        day: true,
        chat: (root) => {
          baseRoot = root
          host = writingDraftTestHost(root)
          return host
        },
      },
      async ({ page, origin, errors }) => {
        try {
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
          await page.route('**/settings/_api/settings', (route) =>
            route.fulfill({ json: { theme: 'system', textSize: 'default' } }),
          )
          await page.setViewportSize({ width: 1440, height: 1100 })
          const first = await page.request.post(`${origin}/chat/main/messages`, {
            data: { message: 'Draft an email to Jane.', profile: 'test-thread-model', contextTokens: 0, saves: true },
          })
          if (!first.ok() || (await first.text()).includes('event: error')) throw new Error(await first.text())
          await page.goto(`${origin}/thread/main`)
          const card = page.locator('.sky-split-main .sky-writing-draft').first()
          const body = card.locator('.sky-writing-draft-body')
          await body.getByText('Hi Jane,', { exact: true }).waitFor()
          await card.getByRole('button', { name: 'Copy', exact: true }).click()
          assert({
            given: 'Copy on the framed message',
            should: 'copy only the draft, excluding surrounding advice',
            actual: await page.evaluate(() => navigator.clipboard.readText()),
            expected: ORIGINAL_DRAFT,
          })

          await card.getByRole('button', { name: 'Edit', exact: true }).click()
          const editor = card.getByLabel('Edit draft text', { exact: true })
          await editor.scrollIntoViewIfNeeded()
          const paragraphs = editor.locator('p')
          const firstLine = (await paragraphs.first().boundingBox())!
          const lastLine = (await paragraphs.last().boundingBox())!
          await page.mouse.move(firstLine.x + 1, firstLine.y + firstLine.height / 2)
          await page.mouse.down()
          await page.mouse.move(lastLine.x + lastLine.width - 1, lastLine.y + lastLine.height / 2, { steps: 8 })
          const selection = () => page.evaluate(() => document.getSelection()?.toString())
          const dragging = await selection()
          const refresh = await page.waitForResponse(`${origin}/chat/main/drafts`)
          await refresh.finished()
          await page.mouse.up()
          await waitForSettle(page)
          assert({
            given: 'a drag across draft paragraphs held through a background refresh',
            should: 'keep the full text selected after the mouse is released',
            actual: [dragging, await selection()],
            expected: [ORIGINAL_DRAFT, ORIGINAL_DRAFT],
          })

          await retype(editor, 'with the launch team', 'by Friday')
          await card
            .getByLabel('Why I changed this (optional)', { exact: true })
            .fill('State the action and timing explicitly.')
          await card.getByRole('button', { name: 'Save edit', exact: true }).click()
          await body.getByText('The Atlas draft is ready. Please review it by Friday.', { exact: true }).waitFor()
          await host.writingDrafts.idle()
          await card.getByRole('button', { name: 'Undo', exact: true }).click()
          await body
            .getByText('The Atlas draft is ready. Please review it with the launch team.', { exact: true })
            .waitFor()
          await card.getByRole('button', { name: /^Versions/ }).click()
          const comparison = card.getByRole('region', { name: 'Changes if restored', exact: true })
          const diff = comparison.locator('.sky-writing-draft-diff')
          await comparison.getByText('Current version 3 → Version 2', { exact: true }).waitFor()
          assert({
            given: 'Versions is expanded after an undo',
            should: 'report its expanded state and compare the previous version with the current draft by default',
            actual: [
              await card.getByRole('button', { name: /^Versions/ }).getAttribute('aria-expanded'),
              await diff.evaluate((element) =>
                ['ins', 'del'].map((tag) => {
                  const copy = element.cloneNode(true) as HTMLElement
                  copy.querySelectorAll(tag).forEach((change) => change.remove())
                  return copy.textContent
                }),
              ),
              (await diff.locator('ins').count()) > 0 && (await diff.locator('del').count()) > 0,
            ],
            expected: ['true', [ORIGINAL_DRAFT, EDITED_DRAFT], true],
          })
          await card.getByLabel('Version history', { exact: true }).click()
          await page.getByRole('option', { name: 'Version 2 · You', exact: true }).click()
          await card.getByRole('button', { name: 'Restore this version', exact: true }).click()
          await body.getByText('The Atlas draft is ready. Please review it by Friday.', { exact: true }).waitFor()
          await card.getByRole('button', { name: /^Versions/ }).click()

          const composer = page.locator('.sky-split-main').getByRole('textbox', { name: 'Message sky…', exact: true })
          await composer.fill('Keep this unsent main-chat message.')
          await card.getByRole('button', { name: 'Work on this…', exact: true }).click()
          const panel = page.getByRole('complementary', { name: 'Thread', exact: true })
          await panel.getByRole('heading', { name: 'Draft discussion', exact: true }).waitFor()
          const replyComposer = panel.getByRole('textbox', { name: 'What would you like to change?', exact: true })
          await replyComposer.fill('Make this warmer; I want the request to feel appreciative.')
          await replyComposer.press('Enter')
          await body
            .getByText('The Atlas draft is ready. I would appreciate your review by Friday.', { exact: true })
            .waitFor()
          await panel.getByRole('button', { name: 'Use this version', exact: true }).click()
          await host.writingDrafts.idle()
          const record = (
            (await (await page.request.get(`${origin}/chat/main/drafts`)).json()) as { drafts: { id: string }[] }
          ).drafts[0]!
          assert({
            given: 'a revision requested in the draft’s reply thread',
            should: 'update the single main draft without consuming its composer',
            actual: [
              await composerText(composer),
              await page.locator('.sky-split-main .sky-writing-draft').count(),
              currentDraftVersion(await host.writingDrafts.require(record.id)).text,
            ],
            expected: ['Keep this unsent main-chat message.', 1, WARM_DRAFT],
          })
          await panel.getByRole('button', { name: 'Close thread', exact: true }).click()
          await card.getByRole('button', { name: 'Use this version', exact: true }).waitFor({ state: 'hidden' })

          await card.getByRole('button', { name: 'Edit', exact: true }).click()
          const unsaved = `${WARM_DRAFT}\n\nMy unsaved closing.`
          await selectWords(editor, 'Thanks for your help.', true)
          await page.keyboard.press('Enter')
          await page.keyboard.insertText('My unsaved closing.')
          const before = await host.writingDrafts.require(record.id)
          await host.writingDrafts.revise(record.id, before.revision, `${WARM_DRAFT}\n\nA newer revision.`, 'sky')
          await card
            .getByText('A newer version was saved while you were editing. Your text is still here.', { exact: true })
            .waitFor()
          await page.reload()
          await editor.waitFor()
          assert({
            given: 'a newer server revision and then a page reload during an edit',
            should: 'restore the owner’s unsaved text and refuse a stale save',
            actual: [
              (await editor.innerText()).trim(),
              await card.getByRole('button', { name: 'Save edit', exact: true }).isDisabled(),
            ],
            expected: [unsaved, true],
          })
          const closed = await page.request.post(`${origin}/chat/main/end`, { data: { save: true } })
          const saved = ((await closed.json()) as { saved: { path: string } }).saved
          const opened = await page.request.post(`${origin}/chat/open`, {
            data: { chat: path.relative(baseRoot, saved.path) },
          })
          const reopenedId = ((await opened.json()) as { id: string }).id
          await page.goto(`${origin}/thread/${reopenedId}`)
          await editor.waitFor()
          assert({
            given: 'the saved chat is reopened with a different runtime ID',
            should: 'restore the same draft’s unsaved edit by its stable identity',
            actual: (await editor.innerText()).trim(),
            expected: unsaved,
          })
          await card.getByRole('button', { name: 'Cancel', exact: true }).click()
          await page.setViewportSize({ width: 390, height: 844 })
          await page.waitForFunction(() => document.querySelector('.sky-side')!.getBoundingClientRect().right <= 0)
          await body.getByText('A newer revision.', { exact: true }).waitFor()
          await card.getByRole('button', { name: /^Versions/ }).click()
          await card.getByRole('region', { name: 'Changes if restored', exact: true }).waitFor()
          await page.emulateMedia({ colorScheme: 'dark' })
          await page.waitForFunction(
            () => document.documentElement.getAttribute('data-mantine-color-scheme') === 'dark',
          )
          await maybeScreenshot(page, 'sky-writing-draft-mobile-dark.png', { fullPage: true })
          assert({
            given: 'the same draft on a phone viewport in dark mode',
            should: 'fit without horizontal scrolling or client exceptions',
            actual: [
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
              await page.evaluate(
                () =>
                  document.querySelector('.sky-writing-draft')!.scrollWidth <=
                  document.querySelector('.sky-writing-draft')!.clientWidth,
              ),
              errors,
            ],
            expected: [true, true, []],
          })
        } finally {
          await host.writingDrafts.idle()
        }
      },
    )
  },
)

test(
  {
    name: 'writing draft revisions follow the newest reply across formatting changes, main turns, and canceled retries',
    timeout: 90000,
  },
  async (t) => {
    const subject = 'Atlas update\n============\n\n'
    const SHORT_DRAFT = 'Hi Jane,\n\nPlease review the Atlas draft by Friday.\n\nThanks.'
    const present = (text: string) => text.replace(subject, '**Atlas update**\n\n')
    const finishRevision = Promise.withResolvers<void>()
    const revisionMeaning = 'A warm invitation to review the Atlas launch plan and share feedback with the team.'
    let answered = 0
    let host!: ReturnType<typeof writingDraftTestHost>
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock drafting notebook\n',
        tempPrefix: 'sky-reformatted-drafts-',
        day: true,
        chat: (root) =>
          (host = writingDraftTestHost(root, {
            revisionMeaning,
            writerModel: (input) =>
              /warmer/i.test(input.instruction ?? '')
                ? { model: 'gemini-4-neon', effort: 'xhigh' }
                : { model: 'claude-opus-5-5', effort: 'high' },
            draft: async (input) => {
              if (/warmer/i.test(input.instruction ?? '')) {
                await finishRevision.promise
                return subject + WARM_DRAFT
              }
              return subject + (/shorter/i.test(input.instruction ?? '') ? SHORT_DRAFT : ORIGINAL_DRAFT)
            },
            reply: (text) =>
              ++answered === 3
                ? 'Done. It is shorter now.'
                : `Here is the message.\n\n> ${present(text).replaceAll('\n', '\n> ')}\n\nCheck before sending.`,
          })),
      },
      async ({ page, origin, errors }) => {
        try {
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
          await page.route('**/settings/_api/settings', (route) =>
            route.fulfill({ json: { theme: 'system', textSize: 'default' } }),
          )
          await page.setViewportSize({ width: 1440, height: 1100 })
          const first = await page.request.post(`${origin}/chat/main/messages`, {
            data: { message: 'Draft a message to Jane.', profile: 'test-thread-model', saves: true },
          })
          if (!first.ok() || (await first.text()).includes('event: error')) throw new Error(await first.text())
          await page.goto(`${origin}/thread/main`)
          const main = page.locator('.sky-split-main')
          const replies = main.locator('.sky-turn[data-speaker="Sky"]')
          const editors = main.locator('.sky-writing-draft').getByRole('button', { name: 'Edit', exact: true })
          const composer = main.getByRole('textbox', { name: 'Message sky…', exact: true })
          await replies.first().getByRole('button', { name: 'Edit', exact: true }).waitFor()

          await composer.fill('Make this warmer.')
          await composer.press('Enter')
          const running = main.locator('.sky-tool-run[data-running="true"] .sky-tool-chip')
          await running.getByText(/Gemini 4 Neon · X-high effort/).waitFor({ timeout: 6000 })
          for (const width of [1440, 840, 640, 375, 320]) {
            await page.setViewportSize({ width, height: 800 })
            await maybeScreenshot(running, `ghostwriter-running-${width}.png`)
            const layout = await running.evaluate((chip) => {
              const model = chip.querySelector<HTMLElement>('.sky-tool-writer')!
              const preview = chip.querySelector<HTMLElement>('.sky-tool-subject')!
              return [
                chip.scrollWidth <= chip.clientWidth,
                model.scrollWidth <= model.clientWidth,
                model.clientHeight <= Math.ceil(parseFloat(getComputedStyle(model).lineHeight)),
                !preview.clientWidth || preview.scrollWidth > preview.clientWidth,
              ]
            })
            assert({
              given: `a long Ghostwriter request with X-high effort at ${width}px`,
              should: 'keep the full model and effort on one line while shortening the preview first',
              actual: layout,
              expected: [true, true, true, true],
            })
          }
          await page.emulateMedia({ colorScheme: 'dark' })
          await page.locator('html[data-mantine-color-scheme="dark"]').waitFor({ timeout: 5000 })
          await maybeScreenshot(running, 'ghostwriter-running-dark.png')
          await running.click()
          await main.getByText(revisionMeaning, { exact: true }).waitFor({ timeout: 4000 })
          await running.click()
          await page.emulateMedia({ colorScheme: 'light' })
          await page.setViewportSize({ width: 1440, height: 1100 })
          finishRevision.resolve()
          const second = replies.nth(1).locator('.sky-writing-draft')
          await second.getByRole('button', { name: 'Edit', exact: true }).waitFor()
          assert({
            given: 'a second model revised a draft whose earlier quote was reformatted',
            should: 'label each frame and tool call with its own writer and effort',
            actual: [
              await main.locator('.sky-writing-draft-head .sky-writing-draft-model').allTextContents(),
              await main.locator('.sky-tool-chip .sky-tool-writer').allTextContents(),
            ],
            expected: [
              ['Ghostwriter · Claude Opus 5.5 · High effort', 'Ghostwriter · Gemini 4 Neon · X-high effort'],
              ['Claude Opus 5.5 · High effort', 'Gemini 4 Neon · X-high effort'],
            ],
          })
          assert({
            given: 'Ghostwriter saves an underlined subject and Sky presents it in bold',
            should: 'frame both appearances and place the sole editor on the latest reply without duplicate quotes',
            actual: [
              await main.locator('.sky-writing-draft').count(),
              await main.locator('.sky-body blockquote').count(),
              await replies.first().getByText('Earlier version', { exact: true }).count(),
              await editors.count(),
              await second.getByRole('button', { name: 'Versions · 2', exact: true }).count(),
            ],
            expected: [2, 0, 1, 1, 1],
          })

          await replies.first().getByRole('button', { name: 'Copy', exact: true }).click()
          const copiedEarlier = await page.evaluate(() => navigator.clipboard.readText())
          await second.getByRole('button', { name: 'Edit', exact: true }).click()
          const editor = second.getByLabel('Edit draft text', { exact: true })
          assert({
            given: 'Copy on an earlier version and Edit on the reformatted latest reply',
            should: 'copy the earlier wording and open the saved record with its underlined subject as a heading',
            actual: [
              copiedEarlier,
              (await editor.innerText()).trim(),
              await editor.getByRole('heading', { name: 'Atlas update', exact: true }).count(),
            ],
            expected: [present(subject + ORIGINAL_DRAFT), `Atlas update\n\n${WARM_DRAFT}`, 1],
          })
          await retype(editor, 'I would appreciate your review by Friday.', 'Please review it by Friday.')
          await retype(editor, 'Thanks for your help.', 'Thanks.')
          await second.getByRole('button', { name: 'Save edit', exact: true }).click()
          await second.getByText('The Atlas draft is ready. Please review it by Friday.', { exact: true }).waitFor()
          await second.getByRole('button', { name: 'Versions · 3', exact: true }).waitFor()
          assert({
            given: 'the owner saved an edit',
            should: 'leave the owner’s words unattributed to a model',
            actual: await second.locator('.sky-writing-draft-model').count(),
            expected: 0,
          })

          // A third reply that does not quote the draft still carries the sole editor and full version history.
          await composer.fill('Make it shorter.')
          await composer.press('Enter')
          const latest = replies.nth(2).locator('.sky-writing-draft')
          await latest.getByRole('button', { name: 'Edit', exact: true }).waitFor()
          await page.reload()
          await latest.getByRole('button', { name: 'Edit', exact: true }).waitFor()
          await latest
            .locator('.sky-writing-draft-head')
            .getByText('Ghostwriter · Claude Opus 5.5 · High effort')
            .waitFor()
          await latest.getByRole('button', { name: 'Copy', exact: true }).click()
          assert({
            given: 'a revision whose reply omits the quote followed by a reload',
            should: 'move the sole editor under that reply with the current words and exact clipboard text',
            actual: [
              await replies.nth(1).getByText('Earlier version', { exact: true }).count(),
              await editors.count(),
              await latest.getByRole('button', { name: 'Versions · 4', exact: true }).count(),
              await page.evaluate(() => navigator.clipboard.readText()),
              await main.locator('.sky-writing-draft[id]').count(),
              errors,
            ],
            expected: [1, 1, 1, subject + SHORT_DRAFT, 1, []],
          })
        } finally {
          finishRevision.resolve()
          await host.writingDrafts.idle()
        }
      },
    )

    const instruction = 'Thank Jane for her review.'
    const writing = Promise.withResolvers<void>()
    const stopped = Promise.withResolvers<void>()
    let attempts = 0
    let retryHost!: ReturnType<typeof writingDraftTestHost>
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock drafting notebook\n',
        tempPrefix: 'sky-retry-draft-',
        day: true,
        chat: (root) =>
          (retryHost = writingDraftTestHost(root, {
            followUp: correctedOnce((result) => ({
              draftId: result.draftId,
              draftRevision: result.draftRevision,
              instruction,
            })),
            draft: async (input, signal) => {
              if (input.instruction !== instruction) return ORIGINAL_DRAFT
              attempts++
              if (attempts === 1) throw new Error('The writer is unavailable.')
              if (attempts === 2) {
                writing.resolve()
                await new Promise<never>((_resolve, reject) => {
                  signal!.addEventListener(
                    'abort',
                    () => {
                      stopped.resolve()
                      reject(signal!.reason)
                    },
                    { once: true },
                  )
                })
              }
              return WARM_DRAFT
            },
          })),
      },
      async ({ page, origin, errors }) => {
        try {
          const sent = await page.request.post(`${origin}/chat/main/messages`, {
            data: {
              message: 'Draft an email thanking Jane for her review.',
              profile: 'test-thread-model',
              contextTokens: 0,
              saves: true,
            },
          })
          if (!sent.ok() || (await sent.text()).includes('event: error')) throw new Error(await sent.text())
          await page.goto(`${origin}/thread/main`)
          const frame = page.locator('.sky-split-main .sky-writing-draft')
          const retry = frame.getByRole('button', { name: 'Retry this edit' })
          await retry.waitFor()
          await page.reload()
          await frame.getByText(instruction, { exact: true }).waitFor()
          const original = await frame.locator('.sky-writing-draft-body').innerText()
          await retry.click()
          await writing.promise
          await frame.getByRole('button', { name: 'Stop retry' }).click()
          await stopped.promise
          await retry.click()
          await frame.getByText('Version 2', { exact: true }).waitFor()
          await page.reload()
          await frame.getByText('Version 2', { exact: true }).waitFor()
          assert({
            given: 'a failed correction to a provisional draft, a reload, and a canceled retry',
            should: 'keep the original and retry only the outstanding edit before saving both versions',
            actual: [
              original,
              await frame.locator('.sky-writing-draft-body').innerText(),
              attempts,
              await retry.count(),
              errors,
            ],
            expected: [ORIGINAL_DRAFT, WARM_DRAFT, 3, 0, []],
          })
        } finally {
          await retryHost.writingDrafts.idle()
        }
      },
    )
  },
)
