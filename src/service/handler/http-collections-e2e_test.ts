import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { fixture } from './collections/fixture.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'

for (const width of [1440, 393])
  test(
    {
      name: `Collections opens from More, filters in place and shares a selection at ${width}px`,
      ignore: env.get('SKY_BROWSER_TESTS') !== '1',
      timeout: 75000,
    },
    async () => {
      const question = 'Atlas calls where we discussed trail signs'
      const questions: string[] = []
      let release: () => void = () => {}
      const delayed = new Promise<void>((resolve) => {
        release = resolve
      })
      const f = await fixture(async ({ query }) => {
        questions.push(query)
        if (query === 'offline') throw new Error('Unavailable')
        if (query === 'all meetings') {
          await delayed
          return '{ meetings { path } }'
        }
        if (query === question) return '{meetings(where: {series:"Atlas Call", bodyContains:"trail signs"}) {path}}'
        if (query === 'meetings or library')
          return '{ meetings { path } documents(where:{pathContains:"/library/"}) { path } }'
        return 'NONE'
      })
      const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0 })
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('No address')
      const url = 'http://127.0.0.1:' + addr.port
      let browser
      try {
        browser = await launchSharedBrowser()
        const page = await browser.newPage({
          viewport: { width, height: width === 393 ? 852 : 960 },
          reducedMotion: 'reduce',
        })
        page.setDefaultTimeout(5500)
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        const capture = async (name: string) => {
          const dir = env.get('SKY_COLLECTION_SCREENSHOTS')
          if (dir) await page.screenshot({ path: path.join(dir, name + '-' + width + '.png'), animations: 'disabled' })
        }
        const button = (name: string) => page.getByRole('button', { name, exact: true }).last()
        const title = async (name: string) => page.waitForFunction((t) => document.title === 'sky · ' + t, name)
        const label = width === 393 ? 'Field calls' : 'Team calls'
        try {
          await page.goto(url + '/collections/new')
          await title('New collection')
          await button('More').click()
          await page.getByRole('link', { name: 'Collections', exact: true }).click()
          await title('Collections')
          const empty = page.locator('.skc-empty')
          await empty.getByRole('button', { name: 'New collection' }).waitFor()
          await page.evaluate(() => document.fonts.ready.then(() => true))
          await capture('Empty')
          const centered = await empty.evaluate((el) => {
            const center = (node: Element) => {
              const rect = node.getBoundingClientRect()
              return rect.left + rect.width / 2
            }
            return [...el.querySelectorAll('h2,p,button')].map((child) => Math.abs(center(child) - center(el)) < 1)
          })
          assert({
            given: 'an empty collection list opened from More',
            should: 'center the heading, description and action and leave Collections out of primary navigation',
            actual: [
              centered,
              await page.locator('.sky-side-primary').getByText('Collections', { exact: true }).count(),
            ],
            expected: [[true, true, true], 0],
          })
          await button('New collection').click()
          const field = page.getByRole('textbox', { name: 'Search documents' })
          await field.waitFor()
          await title('New collection')
          const interpreting = page.waitForRequest((req) => req.url().endsWith('/_api/interpret'))
          await field.fill('all meetings')
          await interpreting
          await field.fill('Atlas calls where')
          await field.fill(question)
          const filtered = page.getByRole('group', { name: 'Notebook query' })
          await filtered.getByText(/Meetings · series .* · text /).waitFor()
          release()
          await page.getByText('1 document', { exact: true }).first().waitFor()
          await capture('Interpreted')
          await page.keyboard.press('Control+k')
          assert({
            given: 'a long search and the search shortcut',
            should: 'wrap the text at the available width and select it in place',
            actual: await field.evaluate((el: HTMLTextAreaElement) => [
              el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
              document.activeElement === el,
              el.selectionEnd - el.selectionStart,
            ]),
            expected: [true, true, question.length],
          })
          assert({
            given: 'a delayed interpretation and quick edits to the search',
            should: 'only use the latest query, show the matching transcript, and fit the screen',
            actual: [
              questions.slice(),
              await page.locator('.skc-doc mark').first().innerText(),
              await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            ],
            expected: [['all meetings', question], 'trail signs', false],
          })
          await button('Search as typed').click()
          await page.getByText('No matching documents').waitFor()
          await field.fill('offline')
          await page.getByText('Couldn’t build a notebook query. Searching as typed.').waitFor()
          await page.getByText('2 documents', { exact: true }).first().waitFor()
          await field.fill(question)
          await field.press('Enter')
          const removeQuery = button('Remove Notebook query ' + question)
          await removeQuery.waitFor()
          await button('Edit search').click()
          await filtered.getByRole('button', { name: /^Meetings · series/ }).click()
          await filtered.locator('pre').filter({ hasText: 'bodyContains: "trail signs"' }).waitFor()
          await capture('Query')
          assert({
            given: 'the interpreted query opened under its summary',
            should: 'keep actions above the code, wrap within the screen and distinguish fields, arguments and strings',
            actual: await filtered.evaluate((group) => {
              const code = group.querySelector('pre')!
              const colors = ['name', 'arg', 'string'].map(
                (type) => getComputedStyle(code.querySelector('.sky-gql-' + type)!).color,
              )
              return [
                group.querySelector('.skc-query-actions')!.getBoundingClientRect().bottom <=
                  code.getBoundingClientRect().top,
                code.scrollWidth <= code.clientWidth + 1 && group.scrollWidth <= group.clientWidth + 1,
                new Set(colors).size,
              ]
            }),
            expected: [true, true, 3],
          })
          await button('Add filter').click()
          await button('Close filters').click()
          await removeQuery.click()
          await field.fill('atlas call')
          await page.getByRole('option', { name: /Meeting series.*Atlas Call/ }).waitFor()
          await capture('Suggestions')
          await field.press('ArrowDown')
          await field.press('Enter')
          await page.getByText('2 documents', { exact: true }).first().waitFor()
          await button('Browse filters').click()
          const picker = page.locator('.skc-category strong')
          await picker.first().waitFor()
          const starts = await picker.evaluateAll((rows) => rows.map((el) => el.getBoundingClientRect().left))
          assert({
            given: 'all five filter types on a ' + width + 'px screen',
            should: 'line up every label in a single column',
            actual: [starts.length, new Set(starts).size],
            expected: [5, 1],
          })
          await capture('Filters')
          await button('Project').click()
          await button('Close filters').click()
          await field.fill('trail signs')
          await page.getByText('1 document', { exact: true }).first().waitFor()
          await page.locator('.skc-doc').first().click()
          await title('Atlas Call · Summer roadmap')
          await page.getByText('Transcript · Notes.vtt', { exact: true }).waitFor()
          const match = async (term: string) =>
            page.waitForFunction(
              (text) => CSS.highlights.get('sky-find-current')?.values().next().value?.toString() === text,
              term,
            )
          await match('trail signs')
          await button('Close document').click()
          await title('New collection')
          await field.fill('offline maps')
          await page.getByText('2 documents', { exact: true }).first().waitFor()
          await page.locator('.skc-doc').first().click()
          await match('offline maps')
          await button('Close document').click()
          await title('New collection')
          await field.fill('')
          await page.getByRole('checkbox', { name: 'Atlas Call · A new trail guide' }).click()
          await button('Add documents').click()
          await page.getByRole('dialog').getByRole('checkbox', { name: 'Employee handbook' }).click()
          await button('Include 1 document').click()
          await button('Save collection').click()
          await page.getByRole('textbox', { name: /^Name/ }).fill(label)
          await page.getByRole('dialog').getByRole('button', { name: 'Save collection' }).click()
          await title(label)
          await capture('Collection')
          await page.reload()
          await title(label)
          await button('Share').click()
          await title('Share collections · Connection')
          await page.locator('.skc-switch label').filter({ hasText: 'Agent' }).click()
          await page.getByRole('combobox', { name: 'Agent', exact: true }).selectOption('eleanor')
          await button('Review access').click()
          const dialog = page.getByRole('dialog')
          await dialog.getByText('2 documents', { exact: true }).first().waitFor()
          await capture('Review')
          await dialog.getByRole('button', { name: 'Share collections' }).click()
          await button('Done').click()
          await title(label)
          await button('Edit collection').click()
          await title('Edit ' + label)
          await page.goBack()
          await title(label)
          await page.goForward()
          await title('Edit ' + label)
          const key = page.url().split('/').at(-1)!
          await page.goto(url + '/agents/new?collection=' + key)
          await page.getByRole('checkbox', { name: label }).waitFor()
          assert({
            given: 'a reviewed share and navigation to new agent setup',
            should: 'keep the expected collection selected without page errors or overflow',
            actual: [
              await page.getByRole('checkbox', { name: label }).isChecked(),
              errors,
              await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            ],
            expected: [true, [], false],
          })
          await button('New collection').click()
          await title('New collection')
          await field.fill('atlas')
          await page.locator('.skc-doc').first().waitFor()
          await button('Share collections').click()
          await title('New agent')
          await page.goto(url + '/search?q=trail')
          await button('Save as collection').click()
          await title('New collection')
          await page.locator('.skc-doc').first().waitFor()
          assert({
            given: 'a search saved from the results page',
            should: 'keep the query',
            actual: await field.inputValue(),
            expected: 'trail',
          })
          await field.fill('meetings or library')
          await filtered.waitFor()
          await page.getByText('4 documents', { exact: true }).first().waitFor()
          await button('Save collection').click()
          await page.getByRole('textbox', { name: /^Name/ }).fill('Selected sources')
          await page.getByRole('dialog').getByRole('button', { name: 'Save collection' }).click()
          await title('Selected sources')
          await page.reload()
          await page.locator('.skc-query-details').getByText('meetings or library', { exact: true }).waitFor()
          await button('meetings or library').press('Enter')
          await page.locator('.skc-query-details .sky-gql-string').waitFor()
          await page.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', {
              value: { writeText: () => Promise.reject(new Error('Clipboard unavailable')) },
            })
          })
          await button('Copy query').click()
          await page.getByText('Couldn’t copy the query. Select the code below to copy it.').waitFor()
          await page.getByText('4 documents', { exact: true }).first().waitFor()
          assert({
            given: 'a model-suggested union saved directly from the preview',
            should: 'persist the GraphQL selection without repeating the model call on reload',
            actual: [
              (await page.locator('.skc-query-details pre').textContent())?.includes('pathContains: "/library/"'),
              questions.filter((q) => q === 'meetings or library').length,
            ],
            expected: [true, 1],
          })
          await page.goto(url + '/collections/share?id=' + key)
          await title('Share collections · Connection')
          await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Jane Doe')
          await page.getByRole('textbox', { name: 'Email address' }).fill('jane@example.com')
          await button('Review access').click()
          await dialog.getByText('Notes.vtt', { exact: true }).waitFor()
          await button('Create invitation').click()
          await title('Shared with Jane Doe')
          const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue()
          await button('Done').click()
          await title(label)
          await page.getByRole('button', { name: /Jane Doe.*jane@example.com/ }).waitFor()
          await button('All collections').click()
          await button('Connections').click()
          await title('Connections')
          await page.getByText('jane@example.com', { exact: true }).first().waitFor()
          await page.locator('.skc-line').filter({ hasText: label }).first().click()
          await dialog.locator('summary').click()
          await dialog.getByText('Notes.vtt', { exact: true }).waitFor()
          await button('Remove access').click()
          await button('Confirm removal').click()
          await dialog.waitFor({ state: 'hidden' })
          const res = await f.app.request(link, { headers: { 'tailscale-user-login': 'jane@example.com' } })
          assert({
            given: 'a removed connection',
            should: 'immediately block that invitation without browser errors',
            actual: [res.status, errors],
            expected: [403, []],
          })
        } catch (e) {
          await capture('Failure')
          throw e
        } finally {
          await page.close()
        }
      } finally {
        await browser?.close()
        if ('closeAllConnections' in server) server.closeAllConnections()
        server.close()
        await f.close()
      }
    },
  )
