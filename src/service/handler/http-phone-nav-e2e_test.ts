import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { syncNotebookProjects } from '#lib/workstreams/notebookProjects.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'
import ChatSession from '#shared/models/Chat/ChatSession/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { prettyModel } from '#universal/ai/modelName.ts'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { SETTINGS_PAGES } from '../../web/client/settings/settingsRoutes.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text ?? '') : ''))
      .join('')
  return ''
}

test(
  {
    name: 'phone navigation — the bar, More, the Settings list, the days sheet, search, and live chats replace the drawer',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-phone-nav-'))
    // Projects reads its work from Sky's own storage and its project folders from the notebook.
    const projects = new WorkstreamStore(
      path.join(root, 'state', 'content', 'workstreams'),
      path.join(root, 'state'),
      root,
      undefined,
      path.join(root, 'state', 'content'),
    )
    const unavailable = async (): Promise<never> => {
      throw new Error('This fixture has no model or external executor.')
    }
    const app = new Hono()
    app.get('/settings/_api/settings', (c) =>
      c.json({
        theme: 'system',
        textSize: 'default',
        models: [{ role: 'chat', label: 'New chats', value: '', profile: 'sol' }],
        profiles: [{ name: 'sol', builtin: true, provider: 'openai', model: 'gpt-6.1-sol', roles: ['chat'] }],
        experimental: { contextPreflight: false },
      }),
    )
    app.get('/settings/_api/writing-voice/edits', (c) => c.json({ edits: [] }))
    app.route(
      '/',
      createTestHttpApp([path.join(root, 'time'), path.join(root, 'projects')], {
        workstreams: {
          store: projects,
          setup: async () => ({}),
          automation: async () => null,
          draft: unavailable,
          run: unavailable,
          planDay: unavailable,
          syncProjects: (place) =>
            syncNotebookProjects({ store: projects, projectsDir: path.join(root, 'projects'), place }),
        },
        chat: {
          timeDir: path.join(root, 'time'),
          settings: {
            defaultModel: 'test',
            readingBudget: () => 0,
            choices: () => [{ name: 'test', label: 'Test model', provider: 'Test', roles: ['Thinking'] }],
            resolve: () => ({ model: {} as ResolvedModel, profile: { model: 'test' } }),
          },
          title: async () => 'Atlas API migration',
          createSession: async (_id, onEvent, _prefs, ask, restore) =>
            new ChatSession({
              today: new PlainDate('2026-01-27'),
              startTime: restore?.startTime ?? new PlainDateTime('2026-01-27 13:40'),
              days: 0,
              baseDir: root,
              timeDir: path.join(root, 'time'),
              chatLogDir: path.join(root, 'state', 'logs'),
              contextTokens: 0,
              resume: restore?.resume ?? null,
              restore: restore?.resume ? undefined : restore?.state,
              parent: restore?.resume ? null : restore?.parent,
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
              approvalHandler: async ({ toolName }) => ask({ toolName, lines: ['Synthetic action'] }),
              autosavePath: null,
              onEvent,
              now: async () => new PlainDateTime('2026-01-27 13:42'),
              logError: async () => {},
              invokeModel: async ({ messages, sink }) => {
                const reply = textOf(messages.at(-1)?.content).includes('Atlas')
                  ? 'Atlas rollout summary is ready.'
                  : 'Done.'
                sink.write(reply)
                return {
                  text: reply,
                  content: [],
                  steps: [],
                  responseMessages: [{ role: 'assistant', content: reply }],
                }
              },
            }),
        },
      }),
    )
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = `http://127.0.0.1:${address.port}`
      const screenshots = env.get('SKY_PHONE_NAV_SCREENSHOTS')
      const capture = async (name: string) => {
        if (screenshots) await page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled' })
      }
      const overflows = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      const bar = page.getByRole('navigation', { name: 'Main' })
      const side = page.locator('.sky-side')

      // 1. A wide window keeps the sidebar, its days included, and has no bar.
      await page.goto(`${base}/`)
      await side.locator('.sky-side-dates').waitFor()
      assert({
        given: 'Today in a wide window',
        should: 'keep the sidebar with its days and leave the bar out',
        actual: [
          await side.isVisible(),
          await side.getByText('Past days', { exact: true }).isVisible(),
          await bar.isVisible(),
        ],
        expected: [true, true, false],
      })

      const footer = side.getByRole('group', { name: 'Sidebar shortcuts' })
      const desktopMore = footer.getByRole('button', { name: 'More' })
      const panel = page.getByRole('dialog', { name: 'More', exact: true })
      const pins = () =>
        footer.getByRole('link').evaluateAll((links) => links.map((link) => link.getAttribute('aria-label')))
      await desktopMore.click()
      await panel.waitFor()
      await capture('desktop-more')
      if (screenshots) await side.screenshot({ path: path.join(screenshots, 'desktop-sidebar.png') })
      const desktopRows = await panel.getByRole('link').allTextContents()
      assert({
        given: 'More at the foot of the desktop sidebar',
        should: 'keep three defaults outside and put named notebook destinations first and Settings last inside',
        actual: [await pins(), desktopRows.slice(0, 7), desktopRows.at(-1)],
        expected: [
          ['Whiteboard', 'Automations', 'Explorer'],
          ['Projects', 'Agents', 'Collections', 'People', 'Organizations', 'Places', 'Recurring'],
          'Settings',
        ],
      })
      await panel.getByRole('link', { name: 'Projects' }).click()
      await page.getByRole('heading', { name: 'What do you want to get done?' }).waitFor()
      await capture('empty-projects')
      const emptyTitle = await page.title()
      await mkdir(path.join(root, 'projects/open/Atlas'), { recursive: true })
      await writeFile(path.join(root, 'projects/open/Atlas/Brief.md'), '# Atlas brief\n')
      await page.goto(`${base}/projects/`)
      const atlas = page.locator('[data-workstream="Atlas"] .sky-workstreams-card-open')
      await atlas.click()
      await page.waitForFunction(() => document.title === 'sky · Atlas')
      const folder = await page.getByRole('link', { name: 'Open project folder ↗' }).getAttribute('href')
      await page.goBack()
      await atlas.waitFor()
      await page.waitForFunction(() => document.title === 'sky · Projects')
      assert({
        given: 'an empty notebook and then an open project folder',
        should: 'name Projects on entry and on Back, show the folder as a project, and link to it in Explorer',
        actual: [emptyTitle, await page.title(), folder],
        expected: ['sky · Projects', 'sky · Projects', '/explorer/projects/open/Atlas'],
      })
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · Atlas')
      // The open project is a dialog over the page; close it to reach the sidebar.
      await page.getByRole('button', { name: 'Close project', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · Projects')
      await desktopMore.click()
      await panel.getByRole('button', { name: 'Edit shortcuts' }).click()
      const editor = page.getByRole('dialog', { name: 'Edit shortcuts' })
      await editor.getByLabel('Shortcut 2').selectOption('/projects')
      await capture('desktop-edit-shortcuts')
      await editor.getByRole('button', { name: 'Save' }).click()
      await page.reload()
      const projectPin = footer.getByRole('link', { name: 'Projects' })
      await projectPin.click()
      await atlas.waitFor()
      await desktopMore.click()
      await panel.waitFor()
      assert({
        given: 'Projects swapped for Automations and the page reloaded',
        should: 'keep the selected shortcuts, highlight Projects and make Automations available in More',
        actual: [
          await pins(),
          await projectPin.getAttribute('aria-current'),
          await panel.getByRole('link', { name: 'Automations' }).count(),
          await panel.getByRole('link', { name: 'Projects' }).count(),
        ],
        expected: [['Whiteboard', 'Projects', 'Explorer'], 'page', 1, 0],
      })
      await panel.getByRole('button', { name: 'Edit shortcuts' }).click()
      await editor.getByLabel('Shortcut 1').selectOption('/explorer')
      const swapped = await editor.getByLabel('Shortcut 3').inputValue()
      await editor.getByRole('button', { name: 'Cancel' }).click()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      assert({
        given: 'an existing shortcut selected in another slot, then canceled',
        should: 'exchange the slots in the editor, preserve the saved order and return focus to desktop More',
        actual: [swapped, await pins(), await desktopMore.evaluate((el) => el === document.activeElement)],
        expected: ['/whiteboard', ['Whiteboard', 'Projects', 'Explorer'], true],
      })

      // 2. A phone: the bar replaces the sidebar, and search waits behind its button.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/`)
      await bar.waitFor()
      const todayTab = bar.getByRole('link', { name: 'Today', exact: true })
      const searchField = page.getByRole('combobox', { name: 'Search anything' })
      assert({
        given: 'Today on a phone',
        should: 'show the bar with Today current, hide the sidebar and the search field, and fit the screen',
        actual: [
          await side.isVisible(),
          await todayTab.getAttribute('aria-current'),
          await searchField.isVisible(),
          await overflows(),
        ],
        expected: [false, 'page', false, false],
      })
      await capture('today')

      // 3. The date opens the days the sidebar listed; choosing one goes there.
      await page.locator('.sky-day-date').click()
      const days = page.getByRole('dialog', { name: 'Go to a day' })
      await days.waitFor()
      await capture('days')
      const tomorrow = days.getByRole('button', { name: /^Tomorrow/ })
      const tomorrowYmd = await tomorrow.locator('time').getAttribute('datetime')
      await tomorrow.click()
      await page.waitForURL(`${base}/${tomorrowYmd}`)
      await days.waitFor({ state: 'hidden' })
      assert({
        given: 'Tomorrow chosen in the days sheet',
        should: 'open that day, close the sheet, and keep Today current in the bar',
        actual: [new URL(page.url()).pathname, await todayTab.getAttribute('aria-current')],
        expected: [`/${tomorrowYmd}`, 'page'],
      })

      // 4. More opens everything else; tapping outside or Escape closes it.
      const more = bar.getByRole('button', { name: 'More', exact: true })
      await more.click()
      await panel.waitFor()
      await capture('more')
      const rows = await panel.locator('.sky-list-label').allInnerTexts()
      assert({
        given: 'More tapped',
        should: 'open the panel with the tools and the records the drawer held',
        actual: [await more.getAttribute('aria-expanded'), rows.slice(0, 10), rows.at(-1)],
        expected: [
          'true',
          [
            'Projects',
            'Agents',
            'Collections',
            'People',
            'Organizations',
            'Places',
            'Whiteboard',
            'Automations',
            'Explorer',
            'Recurring',
          ],
          'Settings',
        ],
      })
      await page.mouse.click(195, 60)
      await panel.waitFor({ state: 'hidden' })
      await more.click()
      await panel.waitFor()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      assert({
        given: 'More closed by tapping outside, then by Escape',
        should: 'close the panel and hand focus back to More',
        actual: [
          await more.getAttribute('aria-expanded'),
          await page.evaluate(() => document.activeElement?.getAttribute('aria-controls')),
        ],
        expected: ['false', 'sky-more-panel'],
      })

      await more.click()
      await panel.getByRole('link', { name: 'Organizations', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · Organizations')
      await more.click()
      const orgCurrent = await panel.getByRole('link', { name: 'Organizations' }).getAttribute('aria-current')
      await panel.getByRole('link', { name: 'Places', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · Places')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Organizations')
      assert({
        given: 'Organizations and Places opened from the phone menu',
        should: 'highlight Organizations separately and restore its route and title on Back',
        actual: [orgCurrent, new URL(page.url()).pathname, await more.getAttribute('aria-current')],
        expected: ['page', '/orgs', 'page'],
      })

      // 5. Settings on a phone is a list of every section, each with a way back.
      await more.click()
      await panel.getByRole('link', { name: 'Settings', exact: true }).click()
      const home = page.locator('[data-settings-section="home"]')
      // The current theme and chat model fill in once the settings have loaded.
      await home.locator('.sky-list-value').nth(1).waitFor()
      await capture('settings')
      assert({
        given: 'Settings opened from More',
        should: 'list every section with the theme and chat model, mark More, and name the tab',
        actual: [
          await page.title(),
          await more.getAttribute('aria-current'),
          await home.locator('.sky-list-row').count(),
          await home.locator('.sky-list-value').allInnerTexts(),
          await panel.isVisible(),
        ],
        expected: [
          'sky · Settings',
          'page',
          Object.keys(SETTINGS_PAGES).length,
          ['System', prettyModel('gpt-6.1-sol')],
          false,
        ],
      })
      await home.getByRole('link', { name: /^Appearance/ }).click()
      await page.getByRole('heading', { name: 'Appearance', exact: true }).waitFor()
      const back = page.getByRole('button', { name: '‹ Settings', exact: true })
      assert({
        given: 'a settings section on a phone',
        should: 'offer the way back to the list in place of the trail',
        actual: [
          new URL(page.url()).pathname,
          await back.isVisible(),
          await page.locator('.sky-set-breadcrumb').isVisible(),
          await page.title(),
        ],
        expected: ['/settings/appearance', true, false, 'sky · Appearance'],
      })
      await capture('appearance')
      await back.click()
      await home.waitFor()

      // 6. The round button opens search full screen, ready to type.
      await bar.getByRole('button', { name: 'Search', exact: true }).click()
      await searchField.waitFor()
      assert({
        given: 'the search button',
        should: 'open search with its field focused',
        actual: [
          await searchField.isVisible(),
          await searchField.evaluate((field) => field === document.activeElement),
        ],
        expected: [true, true],
      })
      await capture('search')
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await searchField.waitFor({ state: 'hidden' })

      // 7. A conversation takes the whole screen; its way back depends on where it began.
      await todayTab.click()
      const chatTab = bar.getByRole('button', { name: 'Chat', exact: true })
      await chatTab.click()
      await page.waitForFunction(() => document.title === 'sky:chat - New chat')
      await page.getByText('Ask a question, or hand Sky a task.').waitFor()
      const composer = page.locator('.sky-composer-shell')
      await composer.locator('[role="textbox"]').fill('Summarize the Atlas rollout checklist.')
      await composer.getByRole('button', { name: 'Send', exact: true }).click()
      await page.getByText('Atlas rollout summary is ready.', { exact: true }).waitFor()
      const chatBack = page.locator('.sky-chat-back')
      assert({
        given: 'a conversation started from Today on a phone',
        should: 'step the bar aside and go back to Today',
        actual: [await bar.isVisible(), (await chatBack.innerText()).trim()],
        expected: [false, '‹ Today'],
      })
      await capture('conversation')
      await chatBack.click()
      await chatTab.click()
      const live = page.getByRole('region', { name: 'Live chats' })
      await live.waitFor()
      await capture('chat')
      assert({
        given: 'the Chat page with one live chat',
        should: 'list it above the message box with Chat current',
        actual: [
          await live.locator('.sky-live-chat-title').allInnerTexts(),
          await chatTab.getAttribute('aria-current'),
        ],
        expected: [['Atlas API migration'], 'page'],
      })
      await live.getByRole('link', { name: /Atlas API migration/ }).click()
      await page.getByText('Atlas rollout summary is ready.', { exact: true }).waitFor()
      assert({
        given: 'a live chat opened from the Chat page',
        should: 'go back to the Chat page',
        actual: (await chatBack.innerText()).trim(),
        expected: '‹ Chat',
      })
      await chatBack.click()
      await live.waitFor()
      assert({
        given: 'the whole walk through the phone layout',
        should: 'stay within the screen and raise no page errors',
        actual: [await overflows(), errors],
        expected: [false, []],
      })
    } finally {
      await browser?.close()
      server.close()
      await rm(root, { recursive: true, force: true })
    }
  },
)
