import { assert, test } from '#test'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const USER_MESSAGE = [
  'Please summarize the Atlas launch review.',
  '',
  'Include the pilot timeline and the owner for each step.',
].join('\n')

const ASSISTANT_REPLY = [
  'The Atlas pilot review is ready for sign-off with the team.',
  '',
  'Confirm the launch owner and share the checklist before Friday.',
].join('\n')

test(
  {
    name: 'RenderedHtml preserves cross-paragraph selection and DOM nodes across polling and still renders updates',
    timeout: 30000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: '# Test notebook\n', tempPrefix: 'rendered-html-selection-', day: true },
      async ({ page, origin, errors }) => {
        await page.clock.install()
        let userContent = USER_MESSAGE
        let assistantContent = ASSISTANT_REPLY
        let subjectLine = '  Subject: Atlas launch review'
        let busy = true
        let documents = 1
        let polls = 0

        await page.route('**/chat', (route) => route.fulfill({ json: { threads: [] } }))
        await page.route('**/chat/selection-invariant', (route) => {
          polls++
          // Bump an unrelated prop on every refresh so React re-renders parents holding RenderedHtml.
          documents++
          return route.fulfill({
            json: {
              turns: [
                { role: 'user', content: userContent },
                { role: 'assistant', content: assistantContent },
              ],
              documents,
              kept: documents,
              busy,
              pending: [
                {
                  id: 'draft-approval',
                  toolName: 'google_email_draft_new',
                  lines: [
                    '  Account: (default)',
                    '  To:      Jane Doe &lt;jane@example.com&gt;',
                    subjectLine,
                    '',
                    'Please confirm the Atlas pilot timeline before Friday.',
                  ],
                },
              ],
            },
          })
        })
        await page.route('**/chat/selection-invariant/settings', (route) =>
          route.fulfill({
            json: {
              model: {
                current: 'test',
                default: 'test',
                choices: [{ name: 'test', label: 'Test model', provider: 'Test', roles: ['Thinking'] }],
              },
              contextTokens: 0,
              saves: false,
              kept: 0,
              documents: 0,
            },
          }),
        )

        const triggerPoll = async () => {
          const refreshed = page.waitForResponse(
            (response) => new URL(response.url()).pathname === '/chat/selection-invariant',
          )
          await page.clock.fastForward(2100)
          await refreshed
          await page.evaluate(
            () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
          )
        }

        await page.setViewportSize({ width: 1440, height: 1000 })
        await page.goto(`${origin}/thread/selection-invariant`)

        const user = page.locator('.sky-bubble-text.sky-rendered').first()
        const body = page.locator('.sky-body.sky-rendered').first()
        const preview = page.locator('.sky-ask-body.sky-rendered').first()
        await body.getByText('Confirm the launch owner', { exact: false }).waitFor()
        await preview.getByText('Subject: Atlas launch review', { exact: false }).waitFor()

        // 1. Programmatic range spanning paragraphs preserves selection and exact DOM text node identity.
        for (const [name, surface] of [
          ['assistant reply', body],
          ['user bubble', user],
          ['approval preview', preview],
        ] as const) {
          const beforePolls = polls
          const selected = await surface.evaluate((element) => {
            const paragraphs = element.querySelectorAll('p')
            const first = paragraphs[0]!.firstChild!
            const second = paragraphs[1]!.firstChild!
            const range = document.createRange()
            range.setStart(first, 4)
            range.setEnd(second, Math.min(20, second.textContent!.length))
            const selection = window.getSelection()!
            selection.removeAllRanges()
            selection.addRange(range)
            ;(window as unknown as { __keptNodes?: [Node, Node] }).__keptNodes = [first, second]
            return selection.toString()
          })
          await triggerPoll()
          const after = await surface.evaluate((element) => {
            const paragraphs = element.querySelectorAll('p')
            const saved = (window as unknown as { __keptNodes?: [Node, Node] }).__keptNodes!
            return {
              selected: window.getSelection()?.toString(),
              sameFirst: paragraphs[0]!.firstChild === saved[0] && saved[0].isConnected,
              sameSecond: paragraphs[1]!.firstChild === saved[1] && saved[1].isConnected,
            }
          })
          assert({
            given: `a cross-paragraph selection in ${name} during a background poll`,
            should: 'preserve both the browser selection and the underlying text nodes',
            actual: { ...after, polled: polls > beforePolls },
            expected: { selected, sameFirst: true, sameSecond: true, polled: true },
          })
        }

        // 2. A live mouse drag spanning paragraphs survives a background refresh mid-drag.
        await body.scrollIntoViewIfNeeded()
        const points = await body.evaluate((element) => {
          const paragraphs = element.querySelectorAll('p')
          const first = paragraphs[0]!.firstChild!
          const second = paragraphs[1]!.firstChild!
          ;(window as unknown as { __dragNode?: Node }).__dragNode = first
          const boxAt = (node: Node, offset: number) => {
            const range = document.createRange()
            range.setStart(node, offset)
            range.setEnd(node, offset + 1)
            const rect = range.getBoundingClientRect()
            return { x: rect.x + 1, y: rect.y + rect.height / 2 }
          }
          return {
            from: boxAt(first, 0),
            mid: boxAt(second, 8),
            to: boxAt(second, 24),
          }
        })
        await page.evaluate(() => window.getSelection()?.removeAllRanges())
        await page.mouse.move(points.from.x, points.from.y)
        await page.mouse.down()
        await page.mouse.move(points.mid.x, points.mid.y, { steps: 6 })
        await triggerPoll()
        await page.mouse.move(points.to.x, points.to.y, { steps: 4 })
        await page.mouse.up()
        const dragResult = await body.evaluate((element) => {
          const selected = window.getSelection()?.toString() ?? ''
          return {
            spansBoth: selected.includes('Atlas pilot review') && selected.includes('Confirm the launch owner'),
            keptNode:
              element.querySelector('p')!.firstChild === (window as unknown as { __dragNode?: Node }).__dragNode,
          }
        })
        assert({
          given: 'a mouse drag across paragraphs held through a background refresh',
          should: 'keep the full cross-paragraph selection and original DOM nodes after mouseup',
          actual: dragResult,
          expected: { spansBoth: true, keptNode: true },
        })

        // 3. When HTML actually changes on a later refresh, all surfaces update cleanly.
        userContent = USER_MESSAGE.replace('pilot timeline', 'final timeline')
        assistantContent = ASSISTANT_REPLY.replace('sign-off with the team', 'final sign-off')
        subjectLine = '  Subject: Atlas launch review revised'
        busy = false
        await triggerPoll()
        await body.getByText('final sign-off', { exact: false }).waitFor()
        await user.getByText('final timeline', { exact: false }).waitFor()
        await preview.getByText('Subject: Atlas launch review revised', { exact: false }).waitFor()
        assert({
          given: 'changed content arriving on a subsequent refresh',
          should: 'render the updated HTML across every surface with no browser errors',
          actual: errors,
          expected: [],
        })
      },
    )
  },
)
