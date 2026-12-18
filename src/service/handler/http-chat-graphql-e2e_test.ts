import { assert, test } from '#test'
import { replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test({ name: 'Chat highlights GraphQL in context, replies and tool details', timeout: 45000 }, async (t) => {
  await runWysiwygE2e(
    t,
    { initialMarkdown: '# Atlas\n', tempPrefix: 'sky-chat-graphql-', chat: (base) => replyThreadTestHost(base) },
    async ({ page, origin, errors }) => {
      await page.clock.install()
      await page.setViewportSize({ width: 1440, height: 1040 })
      const query = 'query Atlas {\n  meetings(where: {series: "Atlas Weekly"}) {\n    path\n  }\n}'
      const tool = '{ documents(where: {bodyContains: "Atlas & <notes>"}) { path } }'
      const question = 'Find the weekly Atlas meetings'
      let busy = true
      await page.route('**/chat/query-review', (route) =>
        route.fulfill({
          json: {
            busy,
            documents: busy ? 1 : 2,
            turns: [
              { role: 'user', content: question },
              { role: 'assistant', content: 'Here is the search.\n\n~~~graphql\n' + tool + '\n~~~' },
            ],
            queries: [{ turn: 1, queries: [query] }],
            runs: [
              {
                at: 1,
                tool: 'notebook_query',
                input: { graphql: tool },
                lines: ['→ notebook_query ' + query],
                status: 'success',
                started: 0,
              },
            ],
          },
        }),
      )
      await page.route('**/chat/query-review/context', (route) =>
        route.fulfill({
          json: {
            kept: [],
            cut: [],
            log: [{ turn: 1, kind: 'seed', queries: [query], added: [], pushedOut: [], tools: [], errors: [] }],
          },
        }),
      )
      await page.goto(origin + '/thread/query-review')
      const activity = page.locator('.sky-chat-activity')
      await activity.getByRole('button', { name: 'GraphQL queries' }).click()
      const code = activity.locator('pre code')
      await code.evaluate((el) => window.getSelection()!.selectAllChildren(el))
      busy = false
      await page.clock.fastForward(2100)
      await page.getByRole('button', { name: 'Context · 2' }).waitFor()
      assert({
        given: 'a highlighted query selected while a turn is finishing',
        should: 'preserve its selection, source and thread title during the refresh',
        actual: [
          await page.evaluate(() => window.getSelection()?.toString()),
          await code.textContent(),
          await page.title(),
        ],
        expected: [query, query, 'sky:chat - ' + question],
      })
      await page.evaluate(() => {
        window.getSelection()?.removeAllRanges()
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text: string) => {
              document.body.dataset.copied = text
            },
          },
        })
      })
      await activity.getByRole('button', { name: 'Copy query' }).click()
      await activity.getByRole('button', { name: 'Query copied' }).waitFor()
      await page.getByRole('button', { name: 'Context · 2' }).click()
      await page.locator('.sky-tl').getByRole('button', { name: 'GraphQL queries' }).click()
      await maybeScreenshot(page, 'graphql-context.png')
      assert({
        given: 'a query shown beside the turn and in its Context timeline',
        should: 'copy the source alone with indentation intact and color strings in both views',
        actual: [
          await page.evaluate(() => document.body.dataset.copied),
          await page.locator('.sky-queries .sky-gql-string').allTextContents(),
        ],
        expected: [query, ['"Atlas Weekly"', '"Atlas Weekly"']],
      })
      await page.getByRole('button', { name: 'Close context' }).click()
      await page.getByRole('button', { name: 'Notebook Query details' }).click()
      await page.evaluate(() =>
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: 'mantine-color-scheme-value',
            newValue: 'dark',
            storageArea: window.localStorage,
          }),
        ),
      )
      await page.locator('html[data-mantine-color-scheme="dark"]').waitFor()
      await page.locator('.sky-tool-details').scrollIntoViewIfNeeded()
      await maybeScreenshot(page, 'graphql-tools.png')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('.sky-tool-details').scrollIntoViewIfNeeded()
      await maybeScreenshot(page, 'graphql-phone.png')
      assert({
        given: 'a narrow dark chat with a fenced query, tool parameters and a narrated query',
        should: 'display all queries safely with no horizontal overflow',
        actual: [
          await page.locator('.sky-body pre .sky-gql-string').allTextContents(),
          await page.locator('.sky-tool-details pre code').allTextContents(),
          await page
            .locator('.sky-gql-code')
            .evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
          errors,
        ],
        expected: [['"Atlas & <notes>"'], [tool, query], true, []],
      })
    },
  )
})
