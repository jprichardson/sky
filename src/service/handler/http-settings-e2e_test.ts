import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { TRANSCRIPTION_MODELS } from '#commands/all/audio/transcript/lib/models.ts'
import { writeJson } from '#lib/jobs/files.ts'
import { digest, installation } from '#lib/upgrade/state.ts'
import { report } from '#lib/upgrade/status.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'
import { createAboutMeRoutes } from './settings/aboutMe.ts'
import type { BuildCheck } from './settings/build.ts'
import { createAboutMeHost } from './settings/createAboutMeHost.ts'
import type { SettingsData } from './settings/mod.ts'
import { createUpdateRoutes } from './settings/updates.ts'

test(
  {
    name: 'Settings shell, theme rollback, About Sky updates, About me conflicts, live sidebar toggle, and mobile layout',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-settings-browser-'))
    const testCode = await mkdtemp(path.join(tmpdir(), 'sky-settings-code-'))
    const testHome = await mkdtemp(path.join(tmpdir(), 'sky-settings-home-'))
    await mkdir(path.join(root, 'journal'))
    const host = createAboutMeHost(
      { FILE_ABOUT_ME: path.join(root, 'me', 'about.md'), DIR_BASE: root, DIR_STATE: path.join(root, '.state') },
      {
        readPage: async () => 'Jane Doe leads Atlas.',
        summarize: async (input) => ({
          name: input.name,
          text: `${input.text}\n\nI lead [Atlas](https://example.com/about).`,
          questions: ['What would you like to focus on next?'],
        }),
      },
    )
    const settings: SettingsData = {
      transcription: {
        value: 'openai/gpt-transcribe',
        choices: TRANSCRIPTION_MODELS.map((model) => ({ ...model, configured: model.provider === 'openai' })),
      },
      calendar: { classifyEvents: false },
      theme: 'light',
      experimental: { contextPreflight: false, outbox: false },
      textSize: 'default',
      voice: { current: 'marin', groups: { male: ['ash'], female: ['marin'] } },
      models: [{ role: 'reasoning', label: 'Reasoning', value: 'Sample model', profile: 'sample' }],
      profiles: [{ name: 'sample', provider: 'ollama', model: 'sample-model', builtin: true, roles: ['Reasoning'] }],
      writingVoice: { profile: 'sample', choices: [{ value: 'sample', label: 'Sample model' }] },
      providers: ['ollama'],
      memoryNotes: 2,
      notebook: {
        dir: '/Notebook',
        userDataDir: '/Notebook-Data',
        inputDir: '/Input',
        outputDir: '/Output',
        editor: 'code',
        editors: ['code'],
        openSavedIn: 'browser',
      },
      about: { version: 'sample', date: '2026-01-15' },
      advanced: { path: '/Config/config.jsonc', exists: true, version: 1, sections: [] },
    }
    const install = installation(testCode, root, testHome)
    const build: BuildCheck = {
      head: { version: 'abcd123', date: '2030-01-15' },
      origin: { version: 'abcd456', date: '2030-01-18' },
      counts: { ahead: 1, behind: 3 },
      cached: false,
    }
    let buildChecks = 0
    const app = new Hono()
    app.route('/settings/_api/about-me', createAboutMeRoutes(host))
    app.route('/settings/_api/updates', createUpdateRoutes(install, false))
    app.post('/settings/_api/build', (c) => {
      buildChecks++
      return c.json(build)
    })
    app.get('/settings/_api/settings', (c) => c.json(settings))
    app.post('/settings/_api/set', async (c) => {
      const input = (await c.req.json()) as { key: string; value: string | boolean }
      if (input.key === 'web.theme' && typeof input.value === 'string')
        settings.theme = input.value as SettingsData['theme']
      if (input.key === 'experimental.outbox')
        settings.experimental.outbox = input.value === true || input.value === 'true'
      return c.json({ ok: true })
    })
    app.get('/settings/_api/connections', (c) =>
      c.json({ google: { client: false, accounts: [], setup: [] }, secrets: [] }),
    )
    app.get('/settings/_api/connections/slack', (c) => c.json({ installed: false }))
    app.route('/', createTestHttpApp([path.join(root, 'journal')]))
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = `http://127.0.0.1:${address.port}`
      const nav = page.locator('.sky-settings-nav')
      const sidebar = page.locator('.sky-side')
      const outbox = sidebar.getByRole('button', { name: 'Outbox', exact: true })

      // 1. Settings shell opens lazily (no remote build check) and rolls back refused theme changes.
      await page.goto(`${base}/settings`)
      await page.getByRole('heading', { name: 'Appearance', exact: true }).waitFor()
      await page.route(
        '**/settings/_api/set',
        (route) => route.fulfill({ status: 503, json: { message: 'Save failed' } }),
        { times: 1 },
      )
      const restoredAppearance = page.waitForResponse('**/settings/_api/settings')
      await page.getByText('Dark', { exact: true }).click()
      await restoredAppearance
      await page.locator('input[value="light"]:checked').waitFor({ state: 'attached' })
      const schemeAfterRefusal = await page.locator('html').getAttribute('data-mantine-color-scheme')
      const savedDark = page.waitForResponse('**/settings/_api/set')
      await page.getByText('Dark', { exact: true }).click()
      await savedDark
      await page.locator('html[data-mantine-color-scheme="dark"]').waitFor()
      assert({
        given: 'opening Settings, a refused theme change, and a saved theme switch',
        should: 'keep build checks lazy, roll back failed appearance writes, and apply saved color schemes',
        actual: [buildChecks, await page.title(), schemeAfterRefusal, settings.theme],
        expected: [0, 'sky · Appearance', 'light', 'dark'],
      })

      // 2. About Sky: commit status, real automatic-updates policy writes, and back/forward titles.
      await sidebar.getByRole('link', { name: 'About Sky' }).click()
      await page.getByText('3 commits behind origin/main · 1 commit ahead', { exact: true }).waitFor()
      const initialBuildVisible = await page.getByText('2030-01-15 · abcd123', { exact: true }).isVisible()
      const enableUpdateOption = async (label: string) => {
        const saved = page.waitForResponse(
          (response) => response.url().endsWith('/settings/_api/updates') && response.request().method() === 'PUT',
        )
        await page.locator(`[aria-label="${label}"]`).getByText('On', { exact: true }).click()
        return (await (await saved).json()).policy
      }
      const overnightPolicy = await enableUpdateOption('Update overnight')
      const migratePolicy = await enableUpdateOption('Allow notebook changes')
      const fullCiVisible = await page.getByText(/full CI suite \(personal-ready\)/).isVisible()
      await maybeScreenshot(page, 'about-sky-desktop.png', { envVar: 'SKY_SETTINGS_SCREENSHOTS', fullPage: true })
      build.head = build.origin
      build.counts = { ahead: 0, behind: 0 }
      await page.getByRole('button', { name: 'Check again' }).click()
      await page.getByText('Up to date with origin/main').waitFor()
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Appearance')
      await page.goForward()
      await page.getByText('Up to date with origin/main').waitFor()
      await page.waitForFunction(() => document.title === 'sky · About Sky')
      assert({
        given: 'About Sky opened from the sidebar with automatic-update controls and history navigation',
        should: 'show the commit hash, save both update permissions separately, and sync browser titles',
        actual: [page.url(), initialBuildVisible, overnightPolicy, migratePolicy, fullCiVisible, buildChecks >= 2],
        expected: [
          `${base}/settings/about`,
          true,
          { mode: 'personal', migrate: false },
          { mode: 'personal', migrate: true },
          true,
          true,
        ],
      })

      // 3. About me: save Markdown profile, reload formatted, and surface concurrent edit conflict safely.
      await nav.getByRole('button', { name: 'Me', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · About me')
      await page.getByLabel('Your name', { exact: true }).fill('Jane Doe')
      await page.getByLabel('About you', { exact: true }).click()
      await page.keyboard.insertText('I build tools for small teams.')
      await page.getByLabel('Profile link 1', { exact: true }).fill('https://example.com/about')
      await page.getByRole('button', { name: 'Save about me', exact: true }).click()
      await page.getByText('Saved. Sky will use this context in new conversations.', { exact: true }).waitFor()
      await page.getByLabel('About you', { exact: true }).click()
      await page.keyboard.press('ControlOrMeta+A')
      await page.keyboard.insertText('My unsaved local edit.')
      const savedProfile = await host.read()
      await host.save({ ...savedProfile, text: 'An edit from the notebook.' })
      await page.getByRole('button', { name: 'Save about me', exact: true }).click()
      await page.getByRole('button', { name: 'Load saved profile', exact: true }).waitFor()
      const conflictState = [
        (await page.getByLabel('About you', { exact: true }).innerText()).trim(),
        (await host.read()).text,
      ]
      await page.getByRole('button', { name: 'Load saved profile', exact: true }).click()
      await page.getByRole('button', { name: 'Load saved profile', exact: true }).waitFor({ state: 'detached' })
      assert({
        given: 'a saved About me profile followed by a concurrent external notebook edit',
        should: 'preserve both versions on conflict and load the saved notebook profile on demand',
        actual: [conflictState, (await page.getByLabel('About you', { exact: true }).innerText()).trim()],
        expected: [['My unsaved local edit.', 'An edit from the notebook.'], 'An edit from the notebook.'],
      })

      // 4. Live experimental Outbox toggle updates sidebar without a document reload, and prod bundle omits dev traces.
      await nav.getByRole('button', { name: 'Experimental', exact: true }).click()
      await page.evaluate(() => {
        document.documentElement.dataset.settingsSession = 'same-document'
      })
      const savedOutbox = page.waitForResponse('**/settings/_api/set')
      await page.locator('[aria-label="Outbox"]').getByText('On', { exact: true }).click()
      await savedOutbox
      await page.locator('.sky-main > .sky-head').getByRole('button', { name: '‹ Today', exact: true }).click()
      await outbox.waitFor({ state: 'visible' })
      const hasDevTraces = await page.evaluate(() =>
        performance.getEntriesByType('measure').some((entry) => {
          const track = (entry as PerformanceMeasure).detail?.devtools
          return track?.track === 'Components ⚛' || track?.trackGroup === 'Scheduler ⚛'
        }),
      )
      assert({
        given: 'enabling experimental Outbox and returning to Today',
        should: 'show the sidebar item in the same SPA session without React dev performance traces',
        actual: [
          settings.experimental.outbox,
          await page.locator('html').getAttribute('data-settings-session'),
          hasDevTraces,
        ],
        expected: [true, 'same-document', false],
      })

      // 5. Phone shell: About Sky blocked-plan notice, CI link hygiene, dismiss, and zero horizontal overflow.
      await page.setViewportSize({ width: 390, height: 844 })
      const proposal = {
        range: { target: 'b'.repeat(40) },
        assessment: {
          summary: 'The new reader looks for habits.',
          changes: [{ kind: 'move', within: '', from: 'streaks', to: 'habits', evidence: 'src/records.ts' }],
        },
        edits: [],
      }
      const id = digest(JSON.stringify(proposal))
      await writeJson(path.join(install.state, 'plans', id + '.json'), { id, ...proposal })
      const ciRunUrl = 'https://github.com/skywrite/sky/actions/runs/987654321'
      await report(
        install,
        'blocked',
        'A record already exists at the destination. Review the plan.',
        proposal.range.target,
        id,
        {
          gate: 'personal-ready',
          runUrl: ciRunUrl,
        },
      )
      const bar = page.getByRole('navigation', { name: 'Main' })
      const more = page.getByRole('dialog', { name: 'More' })
      await bar.getByRole('button', { name: 'More', exact: true }).click()
      await more.getByRole('link', { name: 'About Sky' }).click()
      await page.getByText('Update notice', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Review plan' }).click()
      await page.getByText(`sky upgrade:plan --id ${id}`, { exact: true }).waitFor()
      const ciLink = page.getByRole('link', { name: 'View CI run', exact: true }).first()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      const ciAttrs = [
        await ciLink.getAttribute('href'),
        await ciLink.getAttribute('target'),
        await ciLink.getAttribute('rel'),
      ]
      await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
      await page.getByText('Update notice', { exact: true }).waitFor({ state: 'detached' })
      assert({
        given: 'a blocked upgrade plan on About Sky in a 390px phone viewport',
        should: 'render safe CI links, fit without horizontal overflow, dismiss cleanly, and raise no browser errors',
        actual: [await page.title(), ciAttrs, overflow, errors],
        expected: ['sky · About Sky', [ciRunUrl, '_blank', 'noreferrer'], false, []],
      })

      // The Gmail permissions are per mailbox and only change after a successful save.
      const email = 'jane@example.com'
      const mailbox = {
        email,
        grants: ['Mail', 'Calendar', 'Drive', 'Docs'],
        missing: [],
        sending: false,
        trash: false,
      }
      const changes: unknown[] = []
      await page.route('**/settings/_api/connections?accountsOnly=true', (route) =>
        route.fulfill({ json: { google: { accounts: [mailbox], leftovers: [], setup: [] }, secrets: [] } }),
      )
      await page.route('**/settings/_api/connections/google/trash', (route) => {
        const input = route.request().postDataJSON()
        changes.push(input)
        if (changes.length === 1) return route.fulfill({ status: 409, json: { message: 'Reconnect Mail to retry.' } })
        mailbox.trash = input.enabled
        return route.fulfill({ json: { enabled: mailbox.trash } })
      })
      const trash = page.getByLabel(`Allow moving email to Trash in ${email}`)
      const sending = page.getByLabel(`Allow sending in Gmail from ${email}`)
      await page.goto(`${base}/settings/connections/google`)
      await trash.waitFor({ state: 'attached' })
      const initial = [await page.title(), await trash.isChecked()]
      await trash.press('Space')
      await page.getByText('Reconnect Mail to retry.').waitFor()
      const afterRefusal = await trash.isChecked()
      await trash.press('Space')
      await trash.and(page.locator(':checked')).waitFor({ state: 'attached' })
      await maybeScreenshot(page, 'gmail-trash-phone.png')
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      await page.setViewportSize({ width: 1440, height: 1100 })
      await page.getByRole('button', { name: '‹ Connections' }).click()
      await page.waitForFunction(() => document.title === 'sky · Connections')
      await page.goBack()
      await trash.waitFor({ state: 'attached' })
      const restored = [await page.title(), await trash.isChecked(), await sending.isChecked()]
      await maybeScreenshot(page, 'gmail-trash.png')
      await page.goForward()
      await page.getByRole('button', { name: 'Google settings' }).click()
      await trash.press('Space')
      await trash.and(page.locator(':not(:checked)')).waitFor({ state: 'attached' })
      assert({
        given: 'a refused change, a retry, navigation and turning Gmail Trash off again',
        should: 'preserve the saved choice across history, keep sending off and fit the phone screen',
        actual: [initial, afterRefusal, wide, restored, await page.title(), changes, errors],
        expected: [
          ['sky · Google', false],
          false,
          false,
          ['sky · Google', true, false],
          'sky · Google',
          [true, true, false].map((enabled) => ({ email, enabled })),
          [],
        ],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
      await rm(testCode, { recursive: true, force: true })
      await rm(testHome, { recursive: true, force: true })
    }
  },
)
