import * as path from 'node:path'
import type { Page } from 'playwright'
import type { ResolvedModel } from '#shared/ai/models.ts'
import ChatSession from '#shared/models/Chat/ChatSession/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { type ReplyTestCall, replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { composerText, maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const SOURCE_FILE = 'time/2030/W14/04-01/notes/Atlas outline.md'
const LONG_CODE = `const example = "${'literal_value_'.repeat(40)}"`
const STREAM_PARTS = [
  'The outline is **settled**.\n\nBreaking it into tabs: **Vis',
  'ion** and `sky day:st',
  `art\`.\n\n- one\n- two\n\n\`\`\`typescript\n${LONG_CODE}\n\`\`\`\n\n**Sources**\n\n- \`${SOURCE_FILE}\` (Jane Doe, April 1).`,
]

const paragraphs = (label: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${label} ${index + 1}: The Atlas plan has another step to review.`).join(
    '\n\n',
  ) + '\n\n'

const SCROLL_PARTS = [
  paragraphs('Opening', 24),
  paragraphs('Following', 24),
  paragraphs('Still streaming', 24),
  paragraphs('Reading earlier', 12),
  paragraphs('Following again', 12),
  'The Atlas summary is complete.',
]

// A phone as a browser describes one: a finger for a pointer, on a screen 390 by 844.
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
/** The keyboard this test raises covers the lower 424 of the page, leaving 420 in view. */
const KEYS = 424
const IN_VIEW = PHONE.viewport.height - KEYS

/** A phone's keyboard shortens what shows without resizing the page; the page hears of it this way. */
async function keyboard(page: Page, cover: number) {
  await page.evaluate((cover) => {
    const visual = window.visualViewport!
    if (cover > 0) {
      Object.defineProperty(visual, 'height', {
        configurable: true,
        get: () => document.documentElement.clientHeight - cover,
      })
    } else {
      delete (visual as unknown as { height?: number }).height
    }
    visual.dispatchEvent(new Event('resize'))
  }, cover)
}

/** Where the page's frame, message box and bar are, and whether the message box has the caret. */
async function shape(page: Page) {
  return await page.evaluate(async () => {
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)))
    const box = document.querySelector('.sky-composer-shell')!.getBoundingClientRect()
    const scroll = document.querySelector('.sky-chat-viewport .sky-scroll')!
    return {
      keyboard: document.documentElement.dataset.keyboard !== undefined,
      frame: Math.round(document.querySelector('.sky-app')!.getBoundingClientRect().height),
      boxInView: Math.round(box.bottom) <= window.visualViewport!.height,
      bar: getComputedStyle(document.querySelector('.sky-bar')!).display !== 'none',
      writing: document.activeElement?.getAttribute('role') === 'textbox',
      atLastLine: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 2,
    }
  })
}

/** A tap on the message box's own padding, under its line of text. */
async function tapBox(page: Page) {
  const box = await page.locator('.sky-composer-shell').boundingBox()
  if (!box) throw new Error('The message box is not on the page')
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - 3)
}

test(
  {
    name: 'the composer shows Markdown as it will read; Enter sends it, Shift+Enter starts the next block',
    timeout: 60000,
  },
  async (t) => {
    const calls: ReplyTestCall[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock composer notebook\n',
        tempPrefix: 'sky-chat-composer-',
        chat: (base) => replyThreadTestHost(base, { calls }),
      },
      async ({ page, origin, errors }) => {
        await page.goto(`${origin}/thread/composer`)
        const input = page.getByRole('textbox', { name: 'Message sky…', exact: true })
        await input.click()
        await page.keyboard.type('Review the **Atlas** plan:')
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('- pricing')
        await page.keyboard.press('Shift+Enter')
        await page.keyboard.type('notice terms')
        assert({
          given: 'Markdown typed into the composer, Shift+Enter between the lines',
          should: 'show it as it will read: the bold word bold, and the lines after it a list',
          actual: {
            bold: await input.locator('strong').allTextContents(),
            items: await input.locator('li').allTextContents(),
            sent: calls.length,
          },
          expected: { bold: ['Atlas'], items: ['pricing', 'notice terms'], sent: 0 },
        })
        await page.keyboard.press('Enter')
        await page.getByText('All five agreements have been reviewed together.', { exact: true }).waitFor()
        const question = calls[0]?.messages.findLast((message) => message.role === 'user')
        assert({
          given: 'Enter',
          should: 'send the Markdown as written and leave the composer empty',
          actual: {
            sent: String(question?.content ?? '').replace(/^\[Time: [^\]]*\]\n/, ''),
            left: await composerText(input),
            errors,
          },
          expected: { sent: 'Review the **Atlas** plan:\n\n- pricing\n- notice terms', left: '', errors: [] },
        })
        await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
        await input.click()
        await page.keyboard.type('Thanks')
        assert({
          given: 'a click into the composer once the reply is in',
          should: 'take what is typed next',
          actual: await composerText(input),
          expected: 'Thanks',
        })
      },
    )
  },
)

test(
  {
    name: 'a reply streams as rendered markdown, wraps long code blocks on desktop and phone, and collapses sources',
    timeout: 90000,
  },
  async (t) => {
    const gates = STREAM_PARTS.slice(1).map(() => Promise.withResolvers<void>())
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '# Mock streaming notebook\n',
          tempPrefix: 'sky-chat-streaming-markdown-',
          chat: (base) =>
            replyThreadTestHost(base, {
              invokeModel: async ({ sink }) => {
                sink.write(STREAM_PARTS[0]!)
                for (const [i, gate] of gates.entries()) {
                  await gate.promise
                  sink.write(STREAM_PARTS[i + 1]!)
                }
                const text = STREAM_PARTS.join('')
                return { text, content: [], steps: [], responseMessages: [{ role: 'assistant', content: text }] }
              },
            }),
        },
        async ({ page, origin, errors }) => {
          await page.setViewportSize({ width: 1440, height: 960 })
          await page.goto(`${origin}/thread/streaming-markdown`)
          await page.getByRole('textbox', { name: 'Message sky…', exact: true }).fill('Break the page into tabs.')
          await page.getByRole('button', { name: 'Send', exact: true }).click()
          const body = page.locator('[data-speaker="Sky"][data-streaming] .sky-rendered')
          const read = () =>
            body.evaluate((element) => ({
              text: (element as HTMLElement).innerText,
              bold: [...element.querySelectorAll('strong')].map((node) => node.textContent),
              code: [...element.querySelectorAll('code')].map((node) => node.textContent),
              carets: element.querySelectorAll('.sky-caret').length,
              caretIn: element.querySelector('.sky-caret')?.parentElement?.tagName,
            }))
          await body.locator('strong', { hasText: 'Vis' }).waitFor()
          assert({
            given: 'a reply that has stopped inside a bold phrase',
            should: 'show the phrase bold with the caret after it, and no raw marks',
            actual: await read(),
            expected: {
              text: 'The outline is settled.\n\nBreaking it into tabs: Vis',
              bold: ['settled', 'Vis'],
              code: [],
              carets: 1,
              caretIn: 'STRONG',
            },
          })
          await maybeScreenshot(page, 'sky-chat-streaming-markdown.png')

          // The paragraph already written keeps its nodes, so reading it is not interrupted by the words after it.
          const first = await body.locator('p').first().elementHandle()
          await first!.evaluate((paragraph) => {
            const range = document.createRange()
            range.selectNodeContents(paragraph)
            const selection = document.getSelection()!
            selection.removeAllRanges()
            selection.addRange(range)
          })
          gates[0]!.resolve()
          await body.locator('code', { hasText: 'sky day:st' }).waitFor()
          assert({
            given: 'more of the reply arriving while its first paragraph is selected',
            should: 'keep the selection and the paragraph, and show the next words formatted',
            actual: {
              selection: await page.evaluate(() => document.getSelection()?.toString()),
              kept: await first!.evaluate((paragraph) => paragraph.isConnected),
              ...(await read()),
            },
            expected: {
              selection: 'The outline is settled.',
              kept: true,
              text: 'The outline is settled.\n\nBreaking it into tabs: Vision and sky day:st',
              bold: ['settled', 'Vision'],
              code: ['sky day:st'],
              carets: 1,
              caretIn: 'CODE',
            },
          })

          gates[1]!.resolve()
          const done = page.locator('[data-speaker="Sky"]:not([data-streaming]) .sky-rendered')
          await done.locator('pre code').waitFor()
          const fits = () =>
            done.evaluate((element) => ({
              body: element.scrollWidth <= element.clientWidth + 1,
              code: [...element.querySelectorAll('pre')].every((pre) => pre.scrollWidth <= pre.clientWidth + 1),
              wrapping: getComputedStyle(element.querySelector('pre')!).whiteSpace,
            }))
          assert({
            given: 'the finished reply containing a long fenced code line',
            should: 'render formatted markdown without a caret and wrap preformatted code inside the desktop column',
            actual: {
              html: await done.innerHTML(),
              streaming: await body.count(),
              fits: await fits(),
              errors,
            },
            expected: {
              html: [
                '<p>The outline is <strong>settled</strong>.</p>',
                '<p>Breaking it into tabs: <strong>Vision</strong> and <code>sky day:start</code>.</p>',
                '<ul><li>one</li>\n<li>two</li></ul>',
                `<pre><code class="language-typescript">${LONG_CODE}</code></pre>`,
              ].join('\n'),
              streaming: 0,
              fits: { body: true, code: true, wrapping: 'pre-wrap' },
              errors: [],
            },
          })

          const sources = page.getByRole('button', { name: 'Sources · 1' })
          const list = page.locator('.sky-sources-list')
          for (const state of ['completed', 'reopened']) {
            if (state === 'reopened') await page.reload()
            await sources.waitFor()
            assert({
              given: `a ${state} reply with an annotated notebook source`,
              should: 'collapse the source by default and keep the heading out of the answer',
              actual: [
                await sources.getAttribute('aria-expanded'),
                await done.getByText('Sources', { exact: true }).count(),
              ],
              expected: ['false', 0],
            })
            await sources.click()
            const link = list.getByRole('link', { name: SOURCE_FILE })
            assert({
              given: 'the expanded source',
              should: 'link to the notebook file and show the annotation outside the link',
              actual: [await link.getAttribute('href'), await list.locator('li').innerText()],
              expected: [`/explorer/${SOURCE_FILE.replaceAll(' ', '%20')}`, `${SOURCE_FILE} (Jane Doe, April 1).`],
            })
          }

          await page.setViewportSize({ width: 390, height: 844 })
          assert({
            given: 'the long code reply viewed on a phone-sized viewport',
            should: 'keep preformatted code wrapped inside the column with no browser errors',
            actual: { fits: await fits(), errors },
            expected: { fits: { body: true, code: true, wrapping: 'pre-wrap' }, errors: [] },
          })
        },
      )
    } finally {
      for (const gate of gates) gate.resolve()
    }
  },
)

test(
  {
    name: 'the composer arrow stops generation in place, including after reload and on mobile',
    timeout: 60000,
  },
  async (t) => {
    const signals: AbortSignal[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock stop notebook\n',
        tempPrefix: 'sky-chat-stop-',
        day: true,
        chat: (root) => ({
          timeDir: path.join(root, 'time'),
          settings: {
            defaultModel: 'test',
            readingBudget: () => 0,
            choices: () => [{ name: 'test', label: 'Test model', provider: 'Test', roles: ['Thinking'] }],
            resolve: () => ({ model: {} as ResolvedModel, profile: { model: 'test' } }),
          },
          createSession: async (_id, onEvent) =>
            new ChatSession({
              today: new PlainDate('2026-01-27'),
              startTime: new PlainDateTime('2026-01-27 09:30'),
              days: 0,
              baseDir: root,
              timeDir: path.join(root, 'time'),
              chatLogDir: path.join(root, 'state', 'logs'),
              contextTokens: 0,
              resume: null,
              model: {} as ResolvedModel,
              profile: { model: 'test' },
              ambient: { today: { date: '2026-01-27', dayOfWeek: 'Tuesday' }, health: [], prices: [] },
              producers: {
                produceInitialQuery: async () => ({ ok: true, value: { paths: [] } }),
                evolveQueries: async () => ({ ok: true, value: { queries: [], changed: false } }),
                executeQuery: async () => ({ ok: true, value: { paths: [] } }),
              },
              systemPrompt: async () => 'Test assistant.',
              tools: async () => ({ tools: {}, toolApproval: {} }),
              approvalHandler: async () => ({ approved: false, reason: 'Unused.' }),
              autosavePath: null,
              onEvent,
              now: async () => new PlainDateTime('2026-01-27 09:31'),
              logError: async () => {},
              invokeModel: async ({ sink, abortSignal }) => {
                signals.push(abortSignal!)
                sink.write('The partial answer stays here.')
                await new Promise<void>((resolve) =>
                  abortSignal!.addEventListener('abort', () => resolve(), { once: true }),
                )
                return { text: '', content: [], steps: [], responseMessages: [] }
              },
            }),
        }),
      },
      async ({ page, origin, errors }) => {
        await page.setViewportSize({ width: 1440, height: 1000 })
        await page.goto(`${origin}/thread/stop-test`)
        const composer = page.locator('.sky-composer-shell')
        const input = composer.locator('[role="textbox"]')
        const send = composer.getByRole('button', { name: 'Send', exact: true })
        const stop = composer.getByRole('button', { name: 'Stop response', exact: true })
        await input.fill('Start a long answer.')
        const sendBox = await send.boundingBox()
        await send.click()
        await page.getByText('The partial answer stays here.', { exact: true }).waitFor()
        const stopBox = await stop.boundingBox()
        assert({
          given: 'an active reply',
          should: 'replace the composer arrow with a square in the same position',
          actual: [
            Math.abs(sendBox!.x - stopBox!.x) < 1,
            Math.abs(sendBox!.y - stopBox!.y) < 1,
            await stop.locator('svg rect').count(),
            await send.count(),
          ],
          expected: [true, true, 1, 0],
        })
        await maybeScreenshot(page, 'sky-chat-stop-desktop.png', { fullPage: true })
        await page.route('**/chat/stop-test/stop', (route) => route.fulfill({ status: 503, body: '{}' }), { times: 1 })
        await stop.click()
        await page.getByRole('alert').filter({ hasText: 'Could not stop the response.' }).waitFor()
        await stop.click()
        await page.getByText('Response stopped.', { exact: true }).waitFor()
        await send.waitFor()
        assert({
          given: 'a failed stop request followed by retry',
          should: 'abort the server turn without losing the reply or treating it as a restart',
          actual: [
            signals[0]?.aborted,
            await page.getByText('The partial answer stays here.', { exact: true }).count(),
            await input.isEnabled(),
            await page.getByText('sky is restarting', { exact: false }).count(),
          ],
          expected: [true, 1, true, 0],
        })
        await input.fill('A second question.')
        await send.click()
        await stop.waitFor()
        await page.getByText('The partial answer stays here.', { exact: true }).nth(1).waitFor()
        await page.reload()
        await stop.waitFor()
        await page.setViewportSize({ width: 390, height: 844 })
        assert({
          given: 'a reloaded active chat on a phone',
          should: 'keep Stop available inside the text box without horizontal overflow',
          actual: [
            await stop.isEnabled(),
            await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
          ],
          expected: [true, false],
        })
        await maybeScreenshot(page, 'sky-chat-stop-mobile.png', { fullPage: true })
        await stop.click()
        await send.waitFor()
        await page.getByText('Response stopped.', { exact: true }).nth(1).waitFor()
        assert({
          given: 'Stop after a reload',
          should: 'cancel the same server turn and leave no browser errors',
          actual: [
            signals.length,
            signals.every((signal) => signal.aborted),
            errors.filter((error) => !error.includes('503')),
          ],
          expected: [2, true, []],
        })
      },
    )
  },
)

for (const surface of ['chat', 'reply'] as const) {
  test({ name: `${surface} lets readers scroll up during a streaming reply`, timeout: 60000 }, async (t) => {
    const gates = SCROLL_PARTS.slice(1).map(() => Promise.withResolvers<void>())
    let calls = 0
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '# Mock scrolling notebook\n',
          tempPrefix: 'sky-chat-scroll-',
          chat: (base) =>
            replyThreadTestHost(base, {
              invokeModel: async ({ sink }) => {
                if (surface === 'reply' && calls++ === 0) {
                  const text = 'The Atlas plan is ready to discuss.'
                  sink.write(text)
                  return { text, content: [], steps: [], responseMessages: [{ role: 'assistant', content: text }] }
                }
                sink.write(SCROLL_PARTS[0]!)
                for (const [index, gate] of gates.entries()) {
                  await gate.promise
                  sink.write(SCROLL_PARTS[index + 1]!)
                }
                const text = SCROLL_PARTS.join('')
                return { text, content: [], steps: [], responseMessages: [{ role: 'assistant', content: text }] }
              },
            }),
        },
        async ({ page, origin, errors }) => {
          await page.setViewportSize({ width: 1440, height: 900 })
          await page.goto(`${origin}/thread/scrolling`)
          const main = page.locator('.sky-split-main')
          await main.getByRole('textbox', { name: 'Message sky…', exact: true }).fill('Review the Atlas plan.')
          await main.getByRole('button', { name: 'Send', exact: true }).click()
          if (surface === 'reply') {
            await main.getByText('The Atlas plan is ready to discuss.', { exact: true }).waitFor()
            await main.getByRole('button', { name: 'Work on this…', exact: true }).click()
            const panel = page.getByRole('complementary', { name: 'Thread', exact: true })
            await panel
              .getByRole('textbox', { name: 'Discuss or request changes…', exact: true })
              .fill('Expand the plan.')
            await panel.getByRole('button', { name: 'Send', exact: true }).click()
          }
          const selector = surface === 'reply' ? '.sky-reply-panel-scroll' : '.sky-split-main .sky-scroll'
          const scroll = page.locator(selector)
          const streaming = scroll.locator('[data-speaker="Sky"][data-streaming] .sky-rendered')
          const atBottom = () =>
            page.waitForFunction((selector) => {
              const area = document.querySelector(selector)!
              return area.scrollTop > 0 && area.scrollHeight - area.scrollTop - area.clientHeight <= 2
            }, selector)
          const position = () => scroll.evaluate((area) => area.scrollTop)
          const wheel = async (amount: number) => {
            const bounds = (await scroll.boundingBox())!
            await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
            await page.mouse.wheel(0, amount)
          }
          const scrollUp = async (amount: number) => {
            await wheel(-amount)
            await page.waitForFunction((selector) => {
              const area = document.querySelector(selector)!
              return area.scrollHeight - area.scrollTop - area.clientHeight > 20
            }, selector)
          }
          await streaming.getByText('Opening 24:', { exact: false }).waitFor()
          await atBottom()
          gates[0]!.resolve()
          await streaming.getByText('Following 24:', { exact: false }).waitFor()
          await atBottom()

          await scrollUp(80)
          const nearBottom = await position()
          const height = await scroll.evaluate((area) => area.scrollHeight)
          gates[1]!.resolve()
          await streaming.getByText('Still streaming 24:', { exact: false }).waitFor()
          assert({
            given: 'a small upward scroll while a response is streaming',
            should: 'keep the reading position while the response continues to grow',
            actual: {
              held: Math.abs((await position()) - nearBottom) <= 2,
              grew: (await scroll.evaluate((area) => area.scrollHeight)) > height,
            },
            expected: { held: true, grew: true },
          })

          await scroll.evaluate((area) => {
            area.scrollTop = 0
          })
          await page.waitForFunction((selector) => document.querySelector(selector)!.scrollTop === 0, selector)
          gates[2]!.resolve()
          await streaming.getByText('Reading earlier 12:', { exact: false }).waitFor()
          assert({
            given: 'scrolling to earlier content without the mouse wheel',
            should: 'keep that content in view as more text streams',
            actual: await position(),
            expected: 0,
          })

          await wheel(100000)
          await atBottom()
          gates[3]!.resolve()
          await streaming.getByText('Following again 12:', { exact: false }).waitFor()
          await atBottom()

          // Also verify phone-width scroll locking on the main conversation before finishing.
          if (surface === 'chat') {
            await page.setViewportSize({ width: 390, height: 844 })
            await wheel(100000)
            await atBottom()
          }
          await scrollUp(80)
          const beforeFinish = await position()
          gates[4]!.resolve()
          await scroll
            .locator('[data-speaker="Sky"]:not([data-streaming])')
            .getByText('The Atlas summary is complete.')
            .waitFor()
          assert({
            given: 'the response finishes while the reader has scrolled up again',
            should: 'finish in place with no browser errors',
            actual: { held: Math.abs((await position()) - beforeFinish) <= 2, errors },
            expected: { held: true, errors: [] },
          })
        },
      )
    } finally {
      for (const gate of gates) gate.resolve()
    }
  })
}

test(
  {
    name: 'a chat on a phone opens with the keyboard down and keeps its message box above the keys',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock phone notebook\n',
        tempPrefix: 'sky-chat-phone-keyboard-',
        chat: (base) => replyThreadTestHost(base),
      },
      async ({ page: desk, origin }) => {
        const input = (page: Page) => page.getByRole('textbox', { name: 'Message sky…', exact: true })
        const send = (page: Page) => page.getByRole('button', { name: 'Send', exact: true })

        await desk.goto(`${origin}/thread/phone-keyboard`)
        await send(desk).waitFor()
        await desk.waitForFunction(() => document.activeElement?.getAttribute('role') === 'textbox')

        const context = await desk.context().browser()!.newContext(PHONE)
        try {
          const page = await context.newPage()
          const errors: string[] = []
          page.on('pageerror', (error) => errors.push(error.message))
          await page.goto(`${origin}/thread/phone-keyboard`)
          await send(page).waitFor()
          await page.waitForFunction(() => !document.querySelector('.sky-composer-editor')?.hasAttribute('inert'))
          assert({
            given: 'a new chat opened on a phone',
            should: 'leave the caret out of the message box, so no keyboard rises, with the bar in place',
            actual: await shape(page),
            expected: { keyboard: false, frame: 844, boxInView: true, bar: true, writing: false, atLastLine: true },
          })

          await tapBox(page)
          assert({
            given: 'a tap on the message box, beside its line of text',
            should: 'put the caret in it',
            actual: (await shape(page)).writing,
            expected: true,
          })

          await keyboard(page, KEYS)
          assert({
            given: 'the keyboard up over the lower part of the page',
            should: 'end the frame where the keys begin, with the message box in view and the bar aside',
            actual: await shape(page),
            expected: { keyboard: true, frame: IN_VIEW, boxInView: true, bar: false, writing: true, atLastLine: true },
          })

          await page.keyboard.type('Review the Atlas plan')
          await send(page).tap()
          await page.getByText('All five agreements have been reviewed together.', { exact: true }).waitFor()
          await send(page).waitFor()
          await keyboard(page, 0)
          assert({
            given: 'the message sent and the keyboard down again',
            should: 'give the conversation the whole screen',
            actual: await shape(page),
            expected: { keyboard: false, frame: 844, boxInView: true, bar: false, writing: false, atLastLine: true },
          })

          await tapBox(page)
          const atTheTap = await shape(page)
          await keyboard(page, KEYS)
          assert({
            given: 'a second tap on the message box, in a conversation longer than what shows above the keys',
            should: 'shape the page for the keyboard at the tap itself, and keep the last line in view once it is up',
            actual: [atTheTap, await shape(page)],
            expected: [
              { keyboard: true, frame: IN_VIEW, boxInView: true, bar: false, writing: true, atLastLine: true },
              { keyboard: true, frame: IN_VIEW, boxInView: true, bar: false, writing: true, atLastLine: true },
            ],
          })

          await page.keyboard.insertText(
            'Freeze the Atlas plan names by Tuesday, move billing to the new price IDs on Wednesday, publish the ' +
              'pricing page on Thursday, and send the announcement to current customers the same afternoon. Hold ' +
              'the partner portal for two more weeks, and fix the Widget-V2 reader before billing moves, or every ' +
              'customer sees a blank total at checkout.',
          )
          const long = await page.evaluate(async () => {
            await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)))
            const text = document.querySelector<HTMLElement>('.sky-composer-text')!
            const zone = document.querySelector('.sky-composer-zone')!.getBoundingClientRect()
            return {
              boxInView: Math.round(zone.bottom) <= window.visualViewport!.height,
              conversationShows: document.querySelector('.sky-chat-viewport')!.clientHeight >= 40,
              scrollsItsOwnText: text.scrollHeight > text.clientHeight,
              pageStill: window.scrollY === 0,
            }
          })
          assert({
            given: 'a long message written with the keyboard up',
            should: 'keep the whole message box above the keys, leave the conversation a strip, and scroll the text',
            actual: long,
            expected: { boxInView: true, conversationShows: true, scrollsItsOwnText: true, pageStill: true },
          })

          await keyboard(page, 0)
          await input(page).evaluate((field) => (field as HTMLElement).blur())
          await tapBox(page)
          const expecting = (await shape(page)).frame
          await page.waitForFunction(() => document.documentElement.dataset.keyboard === undefined)
          const givenBack = await shape(page)
          await input(page).evaluate((field) => (field as HTMLElement).blur())
          await tapBox(page)
          assert({
            given: 'taps on the message box that no keyboard answers',
            should: 'give the page back after the first, keep the caret, and leave the page alone on the next',
            actual: [expecting, givenBack.frame, givenBack.writing, (await shape(page)).frame, errors],
            expected: [IN_VIEW, 844, true, 844, []],
          })
        } finally {
          await context.close()
        }
      },
    )
  },
)

const LINK_THREAD = 'atlas-links'
const BRIEF = 'projects/Atlas/Brief.md'
const JOURNAL = 'time/2030/W14/04-01/journal/Reflection.md'
const ROSTER = 'time/2030/W14/04-02/actions/messages/Guest list.md'
const SAVED_BRANCH = 'projects/Atlas/Board-outline.md'
const LINK_REPLY = [
  'Read [the Atlas brief](/explorer/projects/Atlas/Brief.md) and [the status page](https://example.com/status).',
  '',
  `The [journal entry](${JOURNAL}) and [guest list](${ROSTER.replaceAll(' ', '%20')}) have the count.`,
  '',
  'The [checklist below](#checklist) has the rest.',
].join('\n')

function linkThread(title: string, reply: string) {
  return {
    title,
    turns: [
      { role: 'user', content: 'Where do I start?' },
      { role: 'assistant', content: reply },
    ],
    branchPoints: [null, { turn: 1, key: `${title}-1` }],
    documents: 0,
    kept: 0,
    busy: false,
    inherited: 0,
    parent: null,
  }
}

test(
  { name: 'links and saved branches open in new tabs under popup blocking without leaving the chat', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Test notebook\n',
        tempPrefix: 'chat-links-',
        day: true,
        // A browser's ordinary rules: a page opens a tab only inside the person's click.
        popupBlocking: true,
        files: {
          [BRIEF]: '# Atlas brief\n\nThe launch plan.\n',
          [JOURNAL]: '# Reflection\n\nThe balcony holds twelve guests.\n',
          [ROSTER]: '# Guest list\n\nJane Doe and the Atlas team.\n',
        },
      },
      async ({ page, origin, errors }) => {
        const context = page.context()
        let tabs = 0
        context.on('page', (tab) => {
          tabs++
          tab.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
        })
        const opened: string[] = []
        await context.route('https://example.com/**', (route) =>
          route.fulfill({ contentType: 'text/html', body: '<title>Status</title><p>All systems normal.</p>' }),
        )
        await context.route('**/chat', (route) => route.fulfill({ json: { threads: [] } }))
        await context.route(`**/chat/${LINK_THREAD}`, (route) =>
          route.fulfill({
            json: {
              ...linkThread('Atlas links', LINK_REPLY),
              branches: [{ chat: SAVED_BRANCH, title: 'Board outline', turn: 1 }],
            },
          }),
        )
        await context.route('**/chat/board-outline', (route) =>
          route.fulfill({ json: linkThread('Board outline', 'Start with the agenda.') }),
        )
        await context.route('**/chat/open', (route) => {
          opened.push(route.request().postDataJSON().chat)
          return route.fulfill({ json: { id: 'board-outline' } })
        })
        await context.route('**/chat/*/settings', (route) =>
          route.fulfill({
            json: {
              model: {
                current: 'test',
                default: 'test',
                choices: [{ name: 'test', label: 'Test model', provider: 'Test', roles: [] }],
              },
              contextTokens: 0,
              saves: false,
            },
          }),
        )
        await page.setViewportSize({ width: 1500, height: 1000 })
        await page.goto(`${origin}/thread/${LINK_THREAD}`)
        const reply = page.locator('.sky-body.sky-rendered').first()
        await reply.getByRole('link', { name: 'checklist below', exact: true }).click()
        await page.waitForURL(`${origin}/thread/${LINK_THREAD}#checklist`)

        const chatUrl = page.url()
        const chatTitle = await page.title()
        assert({
          given: 'a direct load of a chat with notebook citations',
          should: 'identify the conversation in the browser tab',
          actual: chatTitle,
          expected: 'sky:chat - Where do I start?',
        })
        const chatDocument = await page.evaluateHandle(() => document)
        const chat = async () => ({
          url: page.url(),
          title: await page.title(),
          sameDocument: await page.evaluate((before) => document === before, chatDocument),
        })
        const unchanged = { url: chatUrl, title: chatTitle, sameDocument: true }

        const briefTab = context.waitForEvent('page')
        await reply.getByRole('link', { name: 'the Atlas brief', exact: true }).click()
        const brief = await briefTab
        await brief.waitForURL(`${origin}/explorer/${BRIEF}`)
        await brief.getByText('The launch plan.', { exact: true }).waitFor()
        assert({
          given: 'an ordinary click on a notebook link in a reply',
          should: 'open the document in a new tab and keep the conversation where it is',
          actual: await chat(),
          expected: unchanged,
        })
        await brief.close()

        for (const [label, file, text] of [
          ['journal entry', JOURNAL, 'The balcony holds twelve guests.'],
          ['guest list', ROSTER, 'Jane Doe and the Atlas team.'],
        ]) {
          const link = reply.getByRole('link', { name: label!, exact: true })
          const href = `/explorer/${file!.split('/').map(encodeURIComponent).join('/')}`
          assert({
            given: 'a notebook-relative citation in a chat opened from a day',
            should: 'provide the document URL to ordinary and browser-native link actions',
            actual: await link.getAttribute('href'),
            expected: href,
          })
          const fileTab = context.waitForEvent('page')
          await link.click()
          const openedDoc = await fileTab
          await openedDoc.waitForURL(`${origin}${href}`)
          await openedDoc.getByText(text!, { exact: true }).waitFor()
          assert({
            given: 'a click on a notebook-relative citation',
            should: 'open its actual document while keeping the chat and its title intact',
            actual: { chat: await chat(), documentTitle: await openedDoc.title() },
            expected: { chat: unchanged, documentTitle: `sky · ${file!.split('/').pop()!.replace(/\.md$/, '')}` },
          })
          await openedDoc.reload()
          await openedDoc.getByText(text!, { exact: true }).waitFor()
          await openedDoc.close()
        }

        const statusTab = context.waitForEvent('page')
        await reply.getByRole('link', { name: 'the status page', exact: true }).click()
        const status = await statusTab
        await status.waitForURL('https://example.com/status')
        assert({
          given: 'an ordinary click on a web link in a reply',
          should: 'open the site in a new tab that cannot reach back into the chat',
          actual: { noOpener: await status.evaluate(() => window.opener === null), chat: await chat() },
          expected: { noOpener: true, chat: unchanged },
        })
        await status.close()

        const branchTab = context.waitForEvent('page')
        await page.getByRole('button', { name: 'Board outline', exact: true }).click()
        const branch = await branchTab
        await branch.waitForURL(`${origin}/thread/board-outline`)
        await branch.getByText('Start with the agenda.', { exact: true }).waitFor()
        assert({
          given: 'a saved branch named under the reply',
          should: 'continue it in a new tab and keep this conversation where it is',
          actual: { opened, chat: await chat() },
          expected: { opened: [SAVED_BRANCH], chat: unchanged },
        })
        await branch.close()
        await chatDocument.dispose()

        assert({
          given: 'a jump within the reply, then five links',
          should: 'open one tab per link and none for the jump, with no page errors',
          actual: { tabs, errors },
          expected: { tabs: 5, errors: [] },
        })
      },
    )
  },
)
