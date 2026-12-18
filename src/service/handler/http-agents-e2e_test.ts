import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import { agentKey, pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, PNG_1X1_BASE64 } from './httpWysiwygE2eTestHelpers.ts'

function fixture() {
  const rows: AgentSummary[] = []
  const agents: AgentsHost = {
    identity: () => undefined,
    assignmentPort: async () => {
      throw new Error('No guest in this fixture')
    },
    async portrait(key) {
      return rows.some((a) => a.key === key) ? Buffer.from(PNG_1X1_BASE64, 'base64') : null
    },
    async list() {
      return { agents: rows, available: true, timezone: 'UTC' }
    },
    async create(brief) {
      const key = agentKey(brief.name)
      rows.push({
        ...brief,
        key,
        portraitVersion: 1,
        timezone: 'UTC',
        port: 19001,
        status: 'running',
        message: 'Ready',
      })
      return { key }
    },
    async control(key, action) {
      const agent = rows.find((a) => a.key === key)!
      agent.status = action === 'stop' ? 'stopped' : 'running'
      agent.message = action === 'stop' ? 'Agent stopped' : 'Ready'
    },
  }
  return { agents, rows }
}

test('the agent API accepts only local briefs, without host configuration or command overrides', async () => {
  const { agents, rows } = fixture()
  const app = createTestHttpApp(['/sample/time'], { agents })
  const post = (input: unknown, origin = 'http://localhost') =>
    app.request('http://localhost/agents/_api', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  const foreign = await post(pressRelations, 'https://example.org')
  const pathInput = await post({ ...pressRelations, name: '../outside' })
  const override = await post({ ...pressRelations, command: 'other', mounts: [] })
  const ok = await post(pressRelations)
  assert({
    given: 'a cross-origin request, an invalid name, a command override and a valid brief',
    should: 'only start the requested valid agent',
    actual: [foreign.status, pathInput.status, override.status, ok.status, rows.length],
    expected: [403, 400, 400, 202, 1],
  })
})

test(
  {
    name: 'Agents creates a PR agent from the Markdown editor and keeps its controls, navigation and titles in sync',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-agents-browser-'))
    const { agents, rows } = fixture()
    const app = createTestHttpApp([path.join(root, 'time')], {
      agents,
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1380, height: 920 } })
      page.setDefaultTimeout(8000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = 'http://127.0.0.1:' + addr.port
      await page.goto(base + '/agents')
      const main = page.locator('.sky-agents')
      await main.getByRole('button', { name: /New agent/ }).click()
      const name = main.getByRole('textbox', { name: 'Name', exact: true })
      await name.waitFor()
      assert({
        given: 'an empty directory',
        should: 'offer press relations first',
        actual: [
          await page.title(),
          await name.inputValue(),
          await main.getByRole('textbox', { name: 'Role', exact: true }).inputValue(),
        ],
        expected: ['sky · New agent', pressRelations.name, pressRelations.role],
      })
      await name.fill('Atlas')
      const portrait = main.getByRole('img', { name: 'AI agent' })
      assert({
        given: 'a new agent without a photo',
        should: 'label the initials as AI',
        actual: [
          await portrait.locator('.sky-agent-portrait-initials').textContent(),
          await portrait.getByText('AI', { exact: true }).isVisible(),
        ],
        expected: ['A', true],
      })
      const success = main.getByRole('textbox', { name: 'What does success look like?' })
      await success.click()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.type(' Confirm the date.')
      await main.getByRole('button', { name: 'Create agent' }).click()
      const notebook = main.getByRole('link', { name: /Open notebook/ })
      await notebook.waitFor()
      assert({
        given: 'a revised success criterion',
        should: 'submit Markdown and open the created profile with a separate notebook',
        actual: [
          rows[0]?.success.includes('Confirm the date.'),
          await page.title(),
          await notebook.getAttribute('href'),
        ],
        expected: [true, 'sky · Chat · Atlas · Agents', 'http://127.0.0.1:19001/'],
      })
      await main.getByRole('button', { name: 'Stop agent' }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Stop agent' }).click()
      await main.getByRole('button', { name: 'Start agent' }).click()
      await notebook.waitFor()
      await page.goBack()
      await name.waitFor()
      const back = await page.title()
      await page.goForward()
      await notebook.waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await notebook.waitFor()
      const checkPortrait = async () => {
        await portrait.locator('img').evaluate((img) => (img as HTMLImageElement).decode())
        return portrait.evaluate((element) => {
          const photo = element.querySelector('img')!.getBoundingClientRect()
          const badge = element.querySelector('.sky-agent-portrait-badge')!
          const mark = badge.getBoundingClientRect()
          return [
            badge.textContent,
            Math.abs(mark.left + mark.right - photo.left - photo.right) < 1,
            mark.width > 0 && mark.top > photo.top + photo.height / 2 && mark.bottom < photo.bottom,
          ]
        })
      }
      const mobileProfile = await checkPortrait()
      assert({
        given: 'back, forward and a narrow direct reload',
        should: 'retain the profile and the correct browser title',
        actual: [back, await page.title(), await main.evaluate((e) => e.scrollWidth <= e.clientWidth), errors],
        expected: ['sky · New agent', 'sky · Chat · Atlas · Agents', true, []],
      })
      await main.getByRole('button', { name: /All agents/ }).click()
      await page.setViewportSize({ width: 1380, height: 920 })
      assert({
        given: 'a saved portrait in the phone profile and desktop directory',
        should: 'keep one AI badge centered inside the bottom of each photo',
        actual: [mobileProfile, await checkPortrait()],
        expected: [
          ['AI', true, true],
          ['AI', true, true],
        ],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Only an agent notebook identifies itself in the sidebar and phone menu',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-agent-identity-'))
    const config = path.join(root, 'config.jsonc')
    const agents = createAgentsHost({
      DIR_SKY_LOCAL: root,
      agentRoots: () => {
        throw new Error('This notebook has no managed agents')
      },
    })
    const reading = { date: '2026-01-01', time: '09:00', timezone: 'UTC' }
    const app = createTestHttpApp([path.join(root, 'time')], {
      agents,
      clock: {
        now: () => ({ calendarDay: true, notebook: reading, system: reading }),
        convert: async () => {
          throw new Error('No conversion requested')
        },
      },
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1320, height: 820 }, timezoneId: 'Asia/Tokyo' })
      page.setDefaultTimeout(8000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = 'http://127.0.0.1:' + addr.port
      await writeFile(config, JSON.stringify({ headless: true }))
      await writeFile(path.join(root, 'portrait.png'), Buffer.from(PNG_1X1_BASE64, 'base64'))
      await page.goto(base + '/clock')
      const side = page.locator('.sky-side')
      await side.locator('.sky-ambient').waitFor()
      assert({
        given: 'a headless personal notebook, even with an image in local storage',
        should: 'keep the normal brand and clock and withhold the agent portrait',
        actual: [
          await side.locator('.sky-agent-header').count(),
          (await page.request.get(base + '/agents/_api/_self/portrait')).status(),
        ],
        expected: [0, 404],
      })
      const role = 'Public relations & "editorial" <team>'
      await writeFile(
        config,
        JSON.stringify({ headless: true, agent: { name: 'Atlas', role, extra: 'hidden-setting' } }),
      )
      await page.reload()
      const profile = side.locator('.sky-agent-identity')
      await profile.locator('img').evaluate((img) => (img as HTMLImageElement).decode())
      await side.getByText('Your time').waitFor()
      assert({
        given: 'a configured identity and a browser in a different time zone',
        should: 'show a local portrait and separate clock access beside Today without leaking other settings',
        actual: [
          await profile.locator('strong').textContent(),
          await profile.locator('small').textContent(),
          await profile.locator('.sky-agent-portrait-badge').textContent(),
          await side.locator('.sky-agent-today .sky-agent-clock').isVisible(),
          await side.locator('.sky-brand').getAttribute('href'),
          (await page.content()).includes('hidden-setting'),
        ],
        expected: ['Atlas', role, 'AI', true, '/settings/about', false],
      })
      await profile.click()
      await page.waitForFunction(() => document.title === 'sky · About me')
      await side.locator('.sky-agent-clock').click()
      await page.waitForFunction(() => document.title === 'sky · Clock')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · About me')
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · Clock')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: /More · Atlas/ }).click()
      const menu = page.getByRole('dialog', { name: 'More' })
      await menu.locator('.sky-agent-identity').waitFor()
      assert({
        given: 'the phone menu after navigating to About me and back to Clock',
        should: 'show the same badged identity and a working clock destination',
        actual: [
          await menu.locator('.sky-agent-identity strong').textContent(),
          await page.locator('.sky-bar .sky-agent-portrait-badge').textContent(),
          await menu.locator('.sky-agent-clock').isVisible(),
          await page.title(),
          errors,
        ],
        expected: ['Atlas', 'AI', true, 'sky · Clock', []],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test('Only the owner can change shared model access for an agent', async () => {
  const { agents } = fixture()
  const grant = { enabled: true, dailyRequests: 12, dailyImages: 1 }
  const route = 'http://localhost/agents/_api/atlas/inference'
  const seen: unknown[] = []
  agents.inference = {
    start: () => () => {},
    async settings(key, update) {
      if (update) seen.push({ key, ...update })
      return { ...grant, connected: true, usage: { day: '2026-01-01', requests: 0, images: 0, models: {} } }
    },
  }
  const app = createTestHttpApp(['/sample/time'], { agents })
  const send = (body: unknown, origin = 'http://localhost') =>
    app.request(route, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const foreign = await send(grant, 'https://example.org')
  const extra = await send({ ...grant, url: 'https://example.org' })
  const outOfRange = await send({ ...grant, dailyImages: -1 })
  const owner = await send(grant)
  agents.identity = () => ({ name: 'Atlas', role: 'Editor', key: '_self' })
  const guest = await send(grant)
  assert({
    given: 'cross-origin, destination override, invalid limit, owner and nested agent attempts',
    should: 'accept only the explicit local grant',
    actual: [foreign.status, extra.status, outOfRange.status, owner.status, guest.status, seen],
    expected: [403, 400, 400, 200, 404, [{ key: 'atlas', ...grant }]],
  })
})
