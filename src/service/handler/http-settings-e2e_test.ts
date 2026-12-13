import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { chromium } from 'playwright'
import { TRANSCRIPTION_MODELS, type MacWhisperModels } from '#commands/all/audio/transcript/lib/models.ts'
import { writeJson } from '#lib/jobs/files.ts'
import { writeWav } from '#lib/podcast/wav.ts'
import { digest, installation } from '#lib/upgrade/state.ts'
import { report } from '#lib/upgrade/status.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PODCAST_VOICE_GROUPS } from '#universal/ai/podcastVoices.ts'
import { PODCAST_MODEL } from '#universal/ai/speech.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { createAboutMeRoutes } from './settings/aboutMe.ts'
import type { BuildCheck } from './settings/build.ts'
import { createAboutMeHost } from './settings/createAboutMeHost.ts'
import type { SettingsData } from './settings/mod.ts'
import { createUpdateRoutes } from './settings/updates.ts'

test(
  {
    name: 'Settings groups, profile learning, saved drafts, experimental navigation, and legacy links work on desktop and mobile',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-settings-browser-'))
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
      decisions: {
        provider: 'typesafe',
        providerLabel: 'TypeSafe Jev',
        model: 'jev-1.13.0',
        locked: true,
        configured: false,
      },
      transcription: {
        value: 'openai/gpt-transcribe',
        choices: TRANSCRIPTION_MODELS.map((model) => ({ ...model, configured: model.provider === 'openai' })),
      },
      podcast: {
        model: PODCAST_MODEL,
        configured: true,
        voices: { A: 'Aoede', B: 'Zubenelgenubi' },
        groups: PODCAST_VOICE_GROUPS,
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
    const app = new Hono()
    let refuseTranscriptionSave = false
    let refusePodcastSample = false
    let refuseOutboxSave = false
    let persistBeforeRefusal = false
    let settingsReads = 0
    let modelRequests = 0
    const podcastSamples: unknown[] = []
    const sampleWav = writeWav({ bytes: new Uint8Array(2400), rate: 24000 })
    let localModels: MacWhisperModels = {
      available: true,
      models: [
        { id: 'whisperkit:sample-small', name: 'Sample Small', size: '100 MB', current: true },
        { id: 'whisper-cpp:sample-large', name: 'Sample Large', size: '1.5 GB', current: false },
      ],
      error: null,
    }
    app.get('/settings/_api/transcription/macwhisper', (c) => {
      modelRequests++
      return c.json(localModels)
    })
    app.post('/settings/_api/podcast/sample', async (c) => {
      const body = await c.req.json()
      podcastSamples.push(body)
      if (refusePodcastSample) return c.json({ message: 'Gemini sample service unavailable.' }, 503)
      return c.body(new Uint8Array(sampleWav), 200, { 'content-type': 'audio/wav' })
    })
    app.route('/settings/_api/about-me', createAboutMeRoutes(host))
    const testCode = await mkdtemp(path.join(tmpdir(), 'sky-settings-code-'))
    const testHome = await mkdtemp(path.join(tmpdir(), 'sky-settings-home-'))
    const install = installation(testCode, root, testHome)
    app.route('/settings/_api/updates', createUpdateRoutes(install, false))
    const build: BuildCheck = {
      head: { version: 'abcd123', date: '2030-01-15' },
      origin: { version: 'abcd456', date: '2030-01-18' },
      counts: { ahead: 1, behind: 3 },
      cached: false,
    }
    let buildChecks = 0
    app.post('/settings/_api/build', (c) => {
      buildChecks++
      return c.json(build)
    })
    app.get('/settings/_api/settings', (c) => {
      settingsReads++
      return c.json(settings)
    })
    app.post('/settings/_api/set', async (c) => {
      const input = await c.req.json()
      if (input.key === 'ai.models.transcription') {
        if (refuseTranscriptionSave) return c.json({ message: 'This setting could not be saved.' }, 503)
        settings.transcription.value = input.value
      }
      if (input.key.startsWith('dayReview.')) {
        const base = {
          idleHours: 5,
          autoRefreshSummaries: false,
          autoCloseDays: false,
          autoCloseAfterDays: 2,
          meetingExpireDays: 0,
          multiDayCatchUp: false,
          ...settings.dayReview,
        }
        if (input.key === 'dayReview.idleHours') settings.dayReview = { ...base, idleHours: Number(input.value) }
        if (input.key === 'dayReview.autoRefreshSummaries')
          settings.dayReview = { ...base, autoRefreshSummaries: input.value === true || input.value === 'true' }
        if (input.key === 'dayReview.autoCloseDays')
          settings.dayReview = { ...base, autoCloseDays: input.value === true || input.value === 'true' }
        if (input.key === 'dayReview.autoCloseAfterDays')
          settings.dayReview = { ...base, autoCloseAfterDays: Number(input.value) }
        if (input.key === 'dayReview.meetingExpireDays')
          settings.dayReview = { ...base, meetingExpireDays: Number(input.value) }
        if (input.key === 'dayReview.multiDayCatchUp')
          settings.dayReview = { ...base, multiDayCatchUp: input.value === true || input.value === 'true' }
      }
      if (input.key === 'reminders.autoRollover') {
        settings.reminders = {
          autoRollover: input.value === true || input.value === 'true',
          expireDays: settings.reminders?.expireDays ?? 3,
        }
      }
      if (input.key === 'reminders.expireDays') {
        settings.reminders = {
          autoRollover: settings.reminders?.autoRollover ?? true,
          expireDays: Number(input.value),
        }
      }
      if (input.key === 'web.theme') settings.theme = input.value
      if (input.key === 'voice.voice') settings.voice.current = input.value
      if (input.key === 'podcast.voices.A' && settings.podcast) settings.podcast.voices.A = input.value
      if (input.key === 'podcast.voices.B' && settings.podcast) settings.podcast.voices.B = input.value
      if (input.key === 'web.textSize') settings.textSize = input.value
      if (input.key === 'openSavedIn') settings.notebook.openSavedIn = input.value
      if (input.key === 'experimental.outbox') {
        if (persistBeforeRefusal) settings.experimental.outbox = input.value === true || input.value === 'true'
        if (refuseOutboxSave) return c.json({ message: 'This setting could not be saved.' }, 503)
        settings.experimental.outbox = input.value === true || input.value === 'true'
      }
      return c.json({ ok: true })
    })
    app.get('/settings/_api/writing-voice', (c) =>
      c.json({
        rules: { text: 'Use clear language.', revision: 'rules', folding: [] },
        edits: [],
        compacting: false,
        compactionError: null,
      }),
    )
    app.get('/settings/_api/connections', (c) =>
      c.json({ google: { client: false, accounts: [], setup: [] }, secrets: [] }),
    )
    app.get('/settings/_api/connections/slack', (c) => c.json({ installed: false }))
    app.get('/settings/_api/prompts/list', (c) => c.json({ prompts: [] }))
    app.route('/', createTestHttpApp([path.join(root, 'journal')]))
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test address')
    let browser
    try {
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = `http://127.0.0.1:${address.port}`
      const nav = page.locator('.sky-settings-nav')
      const sidebar = page.locator('.sky-side')
      const openDesktopSettings = async () => {
        await sidebar.getByRole('button', { name: 'More', exact: true }).click()
        await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Settings', exact: true }).click()
      }
      const outbox = sidebar.getByRole('button', { name: 'Outbox', exact: true })
      const returnToday = () =>
        page.locator('.sky-main > .sky-head').getByRole('button', { name: '‹ Today', exact: true }).click()
      const setOutbox = async (enabled: boolean) => {
        const saved = page.waitForResponse(
          (response) =>
            response.url().endsWith('/settings/_api/set') &&
            response.request().method() === 'POST' &&
            response.request().postDataJSON().key === 'experimental.outbox',
        )
        await page
          .locator('[aria-label="Outbox"]')
          .getByText(enabled ? 'On' : 'Off', { exact: true })
          .click()
        return (await saved).status()
      }
      const screenshots = env.get('SKY_SETTINGS_SCREENSHOTS')
      const capture = async (name: string) => {
        if (screenshots)
          await page.screenshot({ path: path.join(screenshots, `${name}.png`), fullPage: true, animations: 'disabled' })
      }
      await page.goto(`${base}/settings`)
      await page.getByRole('heading', { name: 'Appearance', exact: true }).waitFor()
      assert({
        given: 'normal startup and opening Settings',
        should: 'leave the remote alone',
        actual: buildChecks,
        expected: 0,
      })
      await sidebar.getByRole('link', { name: 'About Sky' }).click()
      await page.getByText('3 commits behind origin/main · 1 commit ahead', { exact: true }).waitFor()
      assert({
        given: 'the sky wordmark and a checkout with changes on both sides',
        should: 'open About Sky with the current commit date and hash',
        actual: [
          page.url(),
          await page.title(),
          await page.getByText('2030-01-15 · abcd123', { exact: true }).isVisible(),
        ],
        expected: [`${base}/settings/about`, 'sky · About Sky', true],
      })
      const enableUpdateOption = async (label: string) => {
        const saved = page.waitForResponse(
          (response) => response.url().endsWith('/settings/_api/updates') && response.request().method() === 'PUT',
        )
        await page.locator(`[aria-label="${label}"]`).getByText('On', { exact: true }).click()
        return (await (await saved).json()).policy
      }
      assert({
        given: 'the owner first enables overnight upgrades, then permits file changes',
        should: 'save the two permissions separately, keep the personal schedule and explain the full CI gate',
        actual: [
          await enableUpdateOption('Update overnight'),
          await enableUpdateOption('Allow notebook changes'),
          await page.getByText(/full CI suite \(personal-ready\)/).isVisible(),
        ],
        expected: [{ mode: 'personal', migrate: false }, { mode: 'personal', migrate: true }, true],
      })
      await capture('about-sky-desktop')
      const checkAgain = page.getByRole('button', { name: 'Check again' })
      build.cached = true
      await checkAgain.click()
      await page.getByText('3 commits behind the last fetched origin/main · 1 commit ahead').waitFor()
      await page.route('**/settings/_api/build', (route) => route.fulfill({ status: 503 }), { times: 1 })
      await checkAgain.click()
      await page.getByText('Check unavailable', { exact: true }).waitFor()
      build.cached = false
      build.counts = { ahead: 1, behind: 0 }
      await checkAgain.click()
      await page.getByText('1 commit ahead of origin/main', { exact: true }).waitFor()
      build.head = build.origin
      build.counts = { ahead: 0, behind: 0 }
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Appearance')
      await page.goForward()
      await page.getByText('Up to date with origin/main').waitFor()
      await page.waitForFunction(() => document.title === 'sky · About Sky')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Appearance')
      await page.route(
        '**/settings/_api/set',
        (route) => route.fulfill({ status: 503, json: { message: 'Save failed' } }),
        {
          times: 1,
        },
      )
      const restoredAppearance = page.waitForResponse('**/settings/_api/settings')
      await page.getByText('Dark', { exact: true }).click()
      await restoredAppearance
      await page.locator('input[value="light"]:checked').waitFor({ state: 'attached' })
      assert({
        given: 'a theme change the service refused',
        should: 'restore the saved appearance when Settings reads it back',
        actual: await page.locator('html').getAttribute('data-mantine-color-scheme'),
        expected: 'light',
      })
      await nav.getByRole('button', { name: 'Me', exact: true }).click()
      await page.getByLabel('Your name', { exact: true }).fill('Jane Doe')
      await page.getByLabel('About you', { exact: true }).click()
      await page.keyboard.insertText('I build tools for small teams.')
      await nav.getByRole('button', { name: 'Models', exact: true }).click()
      await page.getByRole('heading', { name: 'Models', exact: true }).waitFor()
      assert({
        given: 'the Models page',
        should: 'show the selected child and keep configuration details tucked away',
        actual: [
          await nav.locator('[aria-current="page"]').innerText(),
          await page.getByText('sample-model', { exact: false }).count(),
        ],
        expected: ['Models', 0],
      })
      await capture('models-light')
      await page.getByRole('link', { name: 'Preset library', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · Preset library')
      await page.locator('a[href$="/edit/sample"]').click()
      await page.getByRole('combobox', { name: 'Preset model', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await page.getByRole('searchbox', { name: 'Search presets', exact: true }).fill('TypeSafe')
      await page.getByRole('link', { name: /TypeSafe Jev/ }).click()
      const decision = page.getByRole('dialog', { name: 'Background decisions' })
      await page.waitForFunction(() => document.title === 'sky · Background decisions')
      await decision.getByRole('link', { name: 'Open TypeSafe connection' }).waitFor()
      assert({
        given: 'the decision model in the preset library without a TypeSafe key',
        should: 'identify the pinned release and link to its connection',
        actual: [
          await decision.getByText('TypeSafe Jev', { exact: true }).isVisible(),
          await decision.getByText(/jev-1\.13\.0 · Pinned release/).isVisible(),
          await decision.getByText('API key needed', { exact: true }).isVisible(),
          await decision.getByRole('link', { name: 'Open TypeSafe connection' }).getAttribute('href'),
        ],
        expected: [true, true, true, '/settings/connections/typesafe'],
      })
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Preset library')
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · Background decisions')
      await decision.getByRole('button', { name: 'Done' }).click()
      await page.getByRole('link', { name: 'Assignments', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · Models')
      const openFiles = async () => {
        await nav.getByRole('button', { name: 'Speech & audio', exact: true }).click()
        await page.getByRole('link', { name: 'Open File transcription' }).click()
      }
      const configure = (name: string) => page.getByRole('link', { name: `Configure ${name}`, exact: true }).click()
      const providerDialog = page.getByRole('dialog')
      const fileHero = page.locator('.sky-speech-hero')
      await openFiles()
      await configure('Mistral')
      await providerDialog.getByText('MISTRAL_API_KEY', { exact: true }).waitFor()
      assert({
        given: 'Mistral without a key',
        should: 'keep the current file provider while explaining setup',
        actual: [
          await providerDialog.getByRole('button', { name: 'Use Mistral' }).isDisabled(),
          settings.transcription.value,
        ],
        expected: [true, 'openai/gpt-transcribe'],
      })
      await providerDialog.getByRole('button', { name: 'Back to providers' }).click()
      settings.transcription.choices.find((p) => p.provider === 'mistral')!.configured = true
      await nav.getByRole('button', { name: 'Models', exact: true }).click()
      await openFiles()
      await configure('Mistral')
      await providerDialog.getByRole('button', { name: 'Use Mistral' }).click()
      await providerDialog.waitFor({ state: 'hidden' })
      await fileHero.getByText('Mistral', { exact: true }).waitFor()
      assert({
        given: 'a configured cloud provider',
        should: 'save its model and upload cap without probing local models',
        actual: [settings.transcription.value, await fileHero.getByText('500 MB per file').isVisible(), modelRequests],
        expected: ['mistral/voxtral-mini-latest', true, 0],
      })
      await capture('transcription-desktop')
      await configure('MacWhisper')
      const localModel = providerDialog.getByRole('combobox', { name: 'MacWhisper model', exact: true })
      await localModel.click()
      await page.getByRole('option', { name: 'Sample Large · 1.5 GB', exact: true }).click()
      await providerDialog.getByRole('button', { name: 'Use MacWhisper' }).click()
      await providerDialog.waitFor({ state: 'hidden' })
      await nav.getByRole('button', { name: 'Models', exact: true }).click()
      await openFiles()
      await fileHero.getByText('On the Mac running Sky · Sample Large', { exact: true }).waitFor()
      assert({
        given: 'MacWhisper is selected and an installed model is chosen',
        should: 'retain the model when revisited and show its local file limit',
        actual: [settings.transcription.value, await fileHero.getByText('No provider upload limit').isVisible()],
        expected: ['macwhisper/whisper-cpp:sample-large', true],
      })
      await capture('macwhisper-desktop')
      await configure('MacWhisper')
      await page.setViewportSize({ width: 390, height: 844 })
      await localModel.waitFor()
      const localBox = await localModel.boundingBox()
      assert({
        given: 'the installed-model picker on a phone',
        should: 'fit in the viewport',
        actual: !!localBox && localBox.x >= 0 && localBox.x + localBox.width <= 390,
        expected: true,
      })
      await capture('macwhisper-mobile')
      await page.setViewportSize({ width: 1440, height: 1100 })
      const installed = localModels
      localModels = { available: true, models: [], error: null }
      await page.getByRole('button', { name: 'Refresh models', exact: true }).click()
      await page
        .getByText('Download a local transcription model in MacWhisper, then refresh the models here.', { exact: true })
        .waitFor()
      assert({
        given: 'the saved model has been removed',
        should: 'disable an empty picker and explain the missing model',
        actual: [
          await localModel.isDisabled(),
          await page.getByText('The saved model is no longer installed.', { exact: false }).isVisible(),
        ],
        expected: [true, true],
      })
      localModels = { available: false, models: [], error: 'Open MacWhisper and try again.' }
      await page.getByRole('button', { name: 'Refresh models', exact: true }).click()
      await page.getByRole('alert').filter({ hasText: 'Open MacWhisper and try again.' }).waitFor()
      localModels = installed
      await page.getByRole('button', { name: 'Refresh models', exact: true }).click()
      await page.waitForFunction(
        () => !(document.querySelector('[aria-label="MacWhisper model"]') as HTMLInputElement)?.disabled,
      )
      await providerDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await configure('Mistral')
      await providerDialog.getByRole('button', { name: 'Use Mistral' }).click()
      await providerDialog.waitFor({ state: 'hidden' })
      await fileHero.getByText('Mistral', { exact: true }).waitFor()
      refuseTranscriptionSave = true
      await configure('OpenAI')
      await providerDialog.getByRole('button', { name: 'Use OpenAI' }).click()
      await providerDialog.getByRole('alert').filter({ hasText: 'This setting could not be saved.' }).waitFor()
      assert({
        given: 'a refused provider save',
        should: 'retain the saved provider',
        actual: settings.transcription.value,
        expected: 'mistral/voxtral-mini-latest',
      })
      await providerDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      refuseTranscriptionSave = false
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForFunction(() => document.querySelector('.sky-side')!.getBoundingClientRect().right <= 0)
      await capture('transcription-mobile')
      assert({
        given: 'the transcription page on a phone',
        should: 'fit without horizontal scrolling',
        actual: await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        expected: true,
      })
      await page.setViewportSize({ width: 1440, height: 1100 })
      await nav.getByRole('button', { name: 'Collapse Me', exact: true }).click()
      assert({
        given: 'a collapsed group',
        should: 'hide its children independently',
        actual: await nav.getByRole('button', { name: 'About me', exact: true }).isVisible(),
        expected: false,
      })
      await nav.getByRole('button', { name: 'Me', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · About me')
      assert({
        given: 'a return to About me',
        should: 'keep the unsaved profile draft',
        actual: (await page.getByLabel('About you', { exact: true }).innerText()).trim(),
        expected: 'I build tools for small teams.',
      })
      await page.getByLabel('Profile link 1', { exact: true }).fill('https://example.com/about')
      await page.getByRole('button', { name: 'Learn about me', exact: true }).click()
      await page.getByLabel('Suggested profile', { exact: true }).waitFor()
      assert({
        given: 'a suggested profile',
        should: 'wait for the user to save it',
        actual: (await host.read()).text,
        expected: '',
      })
      await nav.getByRole('button', { name: 'Models', exact: true }).click()
      await nav.getByRole('button', { name: 'About me', exact: true }).click()
      await page.getByLabel('Suggested profile', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Use this profile', exact: true }).click()
      await page.getByRole('button', { name: 'Save about me', exact: true }).click()
      await page.getByText('Saved. Sky will use this context in new conversations.', { exact: true }).waitFor()
      await page.reload()
      await page.getByLabel('Your name', { exact: true }).waitFor()
      await page.waitForFunction(() => document.title === 'sky · About me')
      assert({
        given: 'a saved profile after reload',
        should: 'retain the profile as Markdown, show it formatted, and keep the source link',
        actual: [
          (await host.read()).text,
          (await page.getByLabel('About you', { exact: true }).innerText()).trim(),
          await page.getByLabel('About you', { exact: true }).locator('a').count(),
          await page.getByLabel('Profile link 1', { exact: true }).inputValue(),
        ],
        expected: [
          'I build tools for small teams.\n\nI lead [Atlas](https://example.com/about).',
          'I build tools for small teams.\n\nI lead Atlas.',
          1,
          'https://example.com/about',
        ],
      })
      assert({
        given: 'About me after Day review moved to Notebook',
        should: 'keep About me focused on the profile without day review controls',
        actual: await page.getByLabel('Idle hours', { exact: true }).count(),
        expected: 0,
      })
      await capture('about-me-light')
      await page.getByLabel('Profile link 1', { exact: true }).scrollIntoViewIfNeeded()
      await capture('about-me-links-light')
      await page.getByLabel('About you', { exact: true }).click()
      await page.keyboard.press('ControlOrMeta+A')
      await page.keyboard.insertText('My unsaved local edit.')
      const saved = await host.read()
      await host.save({ ...saved, text: 'An edit from the notebook.' })
      await page.getByRole('button', { name: 'Save about me', exact: true }).click()
      await page.getByRole('button', { name: 'Load saved profile', exact: true }).waitFor()
      assert({
        given: 'a concurrent edit',
        should: 'keep both the local draft and the newer notebook content',
        actual: [(await page.getByLabel('About you', { exact: true }).innerText()).trim(), (await host.read()).text],
        expected: ['My unsaved local edit.', 'An edit from the notebook.'],
      })
      await page.getByRole('button', { name: 'Load saved profile', exact: true }).click()
      await page.getByRole('button', { name: 'Save about me', exact: true }).waitFor({ state: 'visible' })
      await page.getByRole('button', { name: 'Load saved profile', exact: true }).waitFor({ state: 'detached' })
      assert({
        given: 'Load saved profile after a concurrent edit',
        should: 'show the notebook version in the editor',
        actual: (await page.getByLabel('About you', { exact: true }).innerText()).trim(),
        expected: 'An edit from the notebook.',
      })
      for (const [route, title] of [
        ['/settings/writing-voice', 'Writing style'],
        ['/settings/ai', 'Models'],
        ['/settings/ai/decisions', 'Background decisions'],
        ['/settings/decisions', 'Background decisions'],
        ['/settings/voice', 'Voice chat'],
        ['/settings/ai/podcasts', 'Podcasts'],
        ['/settings/ai/transcription', 'File transcription'],
        ['/settings/prompts', 'Prompts'],
        ['/settings/connections', 'Connections'],
        ['/settings/notebook', 'Files & folders'],
        ['/settings/notebook/files-folders', 'Files & folders'],
        ['/settings/notebook/day-review', 'Day review & catch-up'],
        ['/settings/notebook/reminders', 'Reminders'],
        ['/settings/advanced', 'Advanced'],
        ['/settings/experimental', 'Experimental'],
        ['/settings/about', 'About Sky'],
      ]) {
        await page.goto(`${base}${route}`)
        if (route === '/settings/about') {
          await page.getByText('Up to date with origin/main').waitFor()
          await page.waitForFunction(() => document.title === 'sky · About Sky')
        }
        if (title === 'Background decisions') {
          await page.getByRole('dialog', { name: title }).waitFor()
          await page.waitForFunction(() => document.title === 'sky · Background decisions')
          await page.getByRole('button', { name: 'Done', exact: true }).click()
          await page.waitForFunction(() => document.title === 'sky · Models')
        } else {
          await page.getByRole('heading', { name: title, exact: true }).waitFor()
        }
        if (route === '/settings/notebook/files-folders') {
          await page.waitForFunction(() => document.title === 'sky · Files & folders')
          const openSavedControl = page.locator('[aria-label="Open saved items in"]')
          await openSavedControl.locator('input[value="browser"]:checked').waitFor({ state: 'attached' })
          const savedChoice = page.waitForResponse(
            (response) =>
              response.url().endsWith('/settings/_api/set') &&
              response.request().method() === 'POST' &&
              response.request().postDataJSON().key === 'openSavedIn',
          )
          await openSavedControl.getByText('Code', { exact: true }).click()
          await savedChoice
          await page.reload()
          await openSavedControl.locator('input[value="code"]:checked').waitFor({ state: 'attached' })
          const savedNone = page.waitForResponse(
            (response) =>
              response.url().endsWith('/settings/_api/set') &&
              response.request().method() === 'POST' &&
              response.request().postDataJSON().key === 'openSavedIn',
          )
          await openSavedControl.getByText('None', { exact: true }).click()
          await savedNone
          assert({
            given: 'updated openSavedIn under Notebook -> Files & folders',
            should: 'save and reload the preference',
            actual: settings.notebook.openSavedIn,
            expected: 'none',
          })
        }
        if (route === '/settings/notebook/day-review') {
          await page.waitForFunction(() => document.title === 'sky · Day review & catch-up')
          const idleHours = page.getByLabel('Idle hours', { exact: true })
          await idleHours.fill('2.5')
          await page.getByRole('button', { name: 'Save day review settings', exact: true }).click()
          await page.getByText('Saved', { exact: true }).waitFor()
          await page.reload()
          await idleHours.waitFor()
          assert({
            given: 'a changed idle preference under Notebook -> Day review & catch-up',
            should: 'save and reload it with all recovery toggles off by default',
            actual: [await idleHours.inputValue(), settings.dayReview],
            expected: [
              '2.5',
              {
                idleHours: 2.5,
                autoRefreshSummaries: false,
                autoCloseDays: false,
                autoCloseAfterDays: 2,
                meetingExpireDays: 0,
                multiDayCatchUp: false,
              },
            ],
          })
          await page.getByLabel('Multi-day Catch-Up', { exact: true }).getByText('On', { exact: true }).click()
          await page.getByLabel('Expire unfiled meetings', { exact: true }).getByText('On', { exact: true }).click()
          await page.getByLabel('Unfiled meeting expiry days', { exact: true }).waitFor({ state: 'visible' })
          await page.getByLabel('Refreshable closed days', { exact: true }).getByText('On', { exact: true }).click()
          await page.getByLabel('Auto-close untouched days', { exact: true }).getByText('On', { exact: true }).click()
          await page.getByLabel('Auto-close after days', { exact: true }).waitFor({ state: 'visible' })
          await page.reload()
          await idleHours.waitFor()
          assert({
            given: 'all four catch-up and closed-day settings enabled under Notebook -> Day review & catch-up',
            should: 'persist every toggle and show default day thresholds across reloads',
            actual: [
              settings.dayReview,
              await page.getByLabel('Unfiled meeting expiry days', { exact: true }).inputValue(),
              await page.getByLabel('Auto-close after days', { exact: true }).inputValue(),
            ],
            expected: [
              {
                idleHours: 2.5,
                autoRefreshSummaries: true,
                autoCloseDays: true,
                autoCloseAfterDays: 2,
                meetingExpireDays: 7,
                multiDayCatchUp: true,
              },
              '7',
              '2',
            ],
          })
        }
        if (route === '/settings/notebook/reminders') {
          await page.waitForFunction(() => document.title === 'sky · Reminders')
          const expireDays = page.getByLabel('Days until expiry', { exact: true })
          const saveReminders = page.getByRole('button', { name: 'Save reminder settings', exact: true })
          const defaultRule = page.getByText(/roughly 3 days after they are added/)
          await defaultRule.waitFor()
          await expireDays.fill('5')
          await defaultRule.waitFor()
          await saveReminders.click()
          const savedRule = page.getByText(/roughly 5 days after they are added/)
          await savedRule.waitFor()
          await page.reload()
          await savedRule.waitFor()
          assert({
            given: 'updated reminder expiry days under Notebook -> Reminders',
            should: 'reload the saved preference and explain when it applies',
            actual: [await expireDays.inputValue(), settings.reminders],
            expected: ['5', { autoRollover: true, expireDays: 5 }],
          })
          await expireDays.fill('0')
          await saveReminders.click()
          await page.getByText(/Automatic expiry is off for all reminders/).waitFor()
          await page.getByLabel('Roll over reminders automatically').getByText('Off', { exact: true }).click()
          await page.getByText(/Turn on automatic rollover to set when reminders expire/).waitFor()
          assert({
            given: 'automatic reminder rollover is off',
            should: 'disable the expiry control',
            actual: await expireDays.isDisabled(),
            expected: true,
          })
        }
        if (route === '/settings/voice') {
          await page.waitForFunction(() => document.title === 'sky · Voice chat')
          await nav.getByRole('button', { name: 'Models', exact: true }).click()
          await page.getByRole('heading', { name: 'Models', exact: true }).waitFor()
          await page.goBack()
          await page.waitForFunction(() => document.title === 'sky · Voice chat')
          await page.goForward()
          await page.getByRole('heading', { name: 'Models', exact: true }).waitFor()
          await nav.getByRole('button', { name: 'Speech & audio', exact: true }).click()
          await page.getByRole('link', { name: 'Open Voice chat' }).click()
          await page.waitForFunction(() => document.title === 'sky · Voice chat')
        }
        if (route === '/settings/ai/podcasts') {
          await page.waitForFunction(() => document.title === 'sky · Podcasts')
          await fileHero.getByText('Aoede & Zubenelgenubi', { exact: true }).waitFor()
          const femaleSample = page.waitForResponse('**/settings/_api/podcast/sample')
          await page.getByRole('button', { name: 'Play Kore sample', exact: true }).click()
          await femaleSample
          const maleSample = page.waitForResponse('**/settings/_api/podcast/sample')
          await page.getByRole('button', { name: 'Play Puck sample', exact: true }).click()
          await maleSample
          const pairSample = page.waitForResponse('**/settings/_api/podcast/sample')
          await page.getByRole('button', { name: 'Play host conversation sample', exact: true }).click()
          await pairSample
          assert({
            given: 'female, male, and two-host podcast voice samples played before saving',
            should: 'request each sample from the service without changing the saved hosts',
            actual: [podcastSamples, settings.podcast?.voices],
            expected: [
              [{ voice: 'Kore' }, { voice: 'Puck' }, { hostA: 'Aoede', hostB: 'Zubenelgenubi' }],
              { A: 'Aoede', B: 'Zubenelgenubi' },
            ],
          })
          const filter = page.locator('[aria-label="Filter voices by gender"]')
          await filter.getByText('Female', { exact: true }).click()
          const femaleCount = await page.locator('.sky-podcast-voice').count()
          await filter.getByText('Male', { exact: true }).click()
          const maleCount = await page.locator('.sky-podcast-voice').count()
          await filter.getByText('All', { exact: true }).click()
          assert({
            given: 'filtering podcast voices by Female and Male',
            should: 'show all 14 female voices and all 16 male voices',
            actual: [femaleCount, maleCount],
            expected: [14, 16],
          })
          refusePodcastSample = true
          await page.getByRole('button', { name: 'Play Zephyr sample', exact: true }).click()
          await page.getByRole('alert').filter({ hasText: 'Gemini sample service unavailable.' }).waitFor()
          refusePodcastSample = false
          await page.getByRole('button', { name: 'Use Kore for Host A', exact: true }).click()
          await fileHero.getByText('Kore & Zubenelgenubi', { exact: true }).waitFor()
          await page.getByRole('button', { name: 'Use Puck for Host B', exact: true }).click()
          await fileHero.getByText('Kore & Puck', { exact: true }).waitFor()
          await page.reload()
          await fileHero.getByText('Kore & Puck', { exact: true }).waitFor()
          await page.getByRole('button', { name: 'Swap Host A and Host B voices', exact: true }).click()
          await fileHero.getByText('Puck & Kore', { exact: true }).waitFor()
          await capture('podcasts-desktop')
          assert({
            given: 'selecting new Host A and Host B voices, reloading, and swapping hosts',
            should: 'persist each host change and swap cleanly',
            actual: settings.podcast?.voices,
            expected: { A: 'Puck', B: 'Kore' },
          })
        }
      }
      await returnToday()
      assert({
        given: 'the ordinary sidebar with experimental Outbox off by default',
        should: 'omit its entry and always offer Projects',
        actual: [await outbox.count(), await sidebar.getByRole('button', { name: 'Projects', exact: true }).count()],
        expected: [0, 1],
      })
      await openDesktopSettings()
      await nav.getByRole('button', { name: 'Experimental', exact: true }).click()
      await page
        .getByText('Show Outbox in the sidebar to review replies Sky drafts for your messages.', { exact: true })
        .waitFor()
      await page.evaluate(() => {
        document.documentElement.dataset.settingsSession = 'same-document'
      })
      const enabled = await setOutbox(true)
      await capture('experimental-outbox-desktop')
      await returnToday()
      await outbox.waitFor({ state: 'visible' })
      assert({
        given: 'Outbox is enabled from Settings and the owner returns to Today',
        should: 'show the sidebar entry immediately without a document reload',
        actual: [
          enabled,
          settings.experimental.outbox,
          await page.locator('html').getAttribute('data-settings-session'),
        ],
        expected: [200, true, 'same-document'],
      })
      const readsBeforeReload = settingsReads
      await page.reload()
      await outbox.waitFor({ state: 'visible' })
      await page.waitForResponse('**/chat')
      assert({
        given: 'Today is reloaded with Outbox enabled and its chat list refreshes',
        should: 'read settings once and keep the saved sidebar entry visible',
        actual: [settingsReads - readsBeforeReload, await outbox.count()],
        expected: [1, 1],
      })
      assert({
        given: 'the served app has rendered and refreshed in an open tab',
        should: 'leave React development traces out of the browser performance timeline',
        actual: await page.evaluate(() =>
          performance.getEntriesByType('measure').some((entry) => {
            const track = (entry as PerformanceMeasure).detail?.devtools
            return track?.track === 'Components ⚛' || track?.trackGroup === 'Scheduler ⚛'
          }),
        ),
        expected: false,
      })
      await openDesktopSettings()
      await nav.getByRole('button', { name: 'Experimental', exact: true }).click()
      refuseOutboxSave = true
      const refused = await setOutbox(false)
      await page.waitForFunction(
        () => document.querySelector<HTMLInputElement>('[aria-label="Outbox"] input[value="on"]')?.checked,
      )
      await returnToday()
      await outbox.waitFor({ state: 'visible' })
      assert({
        given: 'the service refuses a Outbox setting change',
        should: 'restore the switch and keep the previously saved sidebar entry',
        actual: [refused, settings.experimental.outbox, await outbox.count()],
        expected: [503, true, 1],
      })
      refuseOutboxSave = false
      await openDesktopSettings()
      await nav.getByRole('button', { name: 'Experimental', exact: true }).click()
      await setOutbox(false)
      await returnToday()
      await outbox.waitFor({ state: 'detached' })
      assert({
        given: 'Outbox is switched off again',
        should: 'remove only its optional sidebar entry',
        actual: [
          settings.experimental.outbox,
          await outbox.count(),
          await sidebar.getByRole('button', { name: 'Today', exact: true }).isVisible(),
        ],
        expected: [false, 0, true],
      })
      await openDesktopSettings()
      await nav.getByRole('button', { name: 'Experimental', exact: true }).click()
      refuseOutboxSave = true
      persistBeforeRefusal = true
      const lostResponse = await setOutbox(true)
      await page.waitForFunction(
        () => document.querySelector<HTMLInputElement>('[aria-label="Outbox"] input[value="on"]')?.checked,
      )
      await returnToday()
      await outbox.waitFor({ state: 'visible' })
      assert({
        given: 'the service saves Outbox but its success response is lost',
        should: 'recover the saved value and update the sidebar from the settings reload',
        actual: [lostResponse, settings.experimental.outbox, await outbox.count()],
        expected: [503, true, 1],
      })
      refuseOutboxSave = false
      persistBeforeRefusal = false
      await openDesktopSettings()
      await nav.getByRole('button', { name: 'Experimental', exact: true }).click()
      await setOutbox(false)
      await returnToday()
      await outbox.waitFor({ state: 'detached' })
      settings.theme = 'dark'
      await page.goto(`${base}/settings/me/writing-style`)
      await page.getByLabel('Your writing rules', { exact: true }).waitFor()
      await capture('writing-style-dark')
      await page.goto(`${base}/settings/ai/transcription`)
      await fileHero.getByText('Cloud · voxtral-mini-latest', { exact: true }).waitFor()
      assert({
        given: 'a fresh page load',
        should: 'load the saved transcription provider',
        actual: await fileHero.locator(':scope > strong').innerText(),
        expected: 'Mistral',
      })
      await capture('transcription-dark')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/settings/me`)
      await page.getByLabel('Your name', { exact: true }).waitFor()
      await capture('about-me-mobile-dark')
      await page.getByLabel('Profile link 1', { exact: true }).scrollIntoViewIfNeeded()
      await capture('about-me-links-mobile-dark')
      // A phone reaches the sections through the Settings list, and the tools through More.
      const bar = page.getByRole('navigation', { name: 'Main' })
      const more = page.getByRole('dialog', { name: 'More' })
      const phoneOutbox = more.getByRole('link', { name: 'Outbox', exact: true })
      const settingsList = page.locator('[data-settings-section="home"]')
      const backToSettings = page.getByRole('button', { name: '‹ Settings', exact: true })
      await bar.getByRole('button', { name: 'More', exact: true }).click()
      await more.getByRole('link', { name: 'About Sky' }).click()
      await page.getByText('Up to date with origin/main').waitFor()
      assert({
        given: 'tapping sky inside More on a phone',
        should: 'close More and show the same comparison without horizontal scrolling',
        actual: [
          await more.count(),
          await page.title(),
          await page.evaluate(() => document.body.scrollWidth <= innerWidth),
        ],
        expected: [0, 'sky · About Sky', true],
      })
      await capture('about-sky-mobile-dark')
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
        { gate: 'personal-ready', runUrl: ciRunUrl },
      )
      await page.getByText('Update notice', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Show history' }).click()
      await page.getByRole('button', { name: 'Hide' }).waitFor()
      await capture('about-sky-mobile-notice')
      const ciLinks = page.getByRole('link', { name: 'View CI run', exact: true })
      await ciLinks.first().waitFor()
      await page.getByRole('button', { name: 'Review plan' }).click()
      await page.getByText(proposal.assessment.summary).waitFor()
      await page.getByText(`sky upgrade:plan --id ${id}`, { exact: true }).waitFor()
      assert({
        given: 'a pending upgrade with a CI gate, run link and long plan ID on a phone',
        should: 'show the gate and CI run link in notice and history without changing the title or widening the page',
        actual: [
          await page.title(),
          await page.evaluate(() => document.body.scrollWidth <= innerWidth),
          await ciLinks.count(),
          await ciLinks.first().getAttribute('href'),
          await ciLinks.first().getAttribute('target'),
          await ciLinks.first().getAttribute('rel'),
          await page.getByText('personal-ready', { exact: true }).count(),
        ],
        expected: ['sky · About Sky', true, 2, ciRunUrl, '_blank', 'noreferrer', 2],
      })
      await capture('about-sky-mobile-plan')
      await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
      await page.getByText('Update notice', { exact: true }).waitFor({ state: 'detached' })
      await backToSettings.click()
      await settingsList
        .getByRole('region', { name: 'Notebook' })
        .getByRole('link', { name: 'Reminders', exact: true })
        .click()
      await page.waitForFunction(() => document.title === 'sky · Reminders')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Settings')
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · Reminders')
      await backToSettings.click()
      await settingsList.getByRole('link', { name: 'Speech & audio', exact: true }).click()
      await page.getByRole('link', { name: 'Open Dictation' }).waitFor()
      await capture('speech-mobile')
      await page.getByRole('link', { name: 'Open Dictation' }).click()
      await page.getByRole('textbox', { name: 'Example to-do' }).fill('Review the sample draft.')
      await page.waitForFunction(() => document.title === 'sky · Dictation')
      assert({
        given: 'dictation while file transcription uses Mistral',
        should: 'identify the separate live engine and offer an editable example',
        actual: [
          await page.getByText('GPT Live Transcribe', { exact: true }).isVisible(),
          settings.transcription.value,
          settings.voice.current,
        ],
        expected: [true, 'mistral/voxtral-mini-latest', 'marin'],
      })
      await capture('dictation-mobile')
      await page.getByRole('button', { name: '‹ Speech & audio', exact: true }).click()
      await page.getByRole('link', { name: 'Open Voice chat' }).click()
      await page.getByRole('heading', { name: 'Voice chat', exact: true }).waitFor()
      await page.route('**/voice/_api/audition/session', (route) =>
        route.fulfill({ status: 503, json: { error: 'Sample service unavailable.' } }),
      )
      const audition = page.waitForRequest('**/voice/_api/audition/session')
      await page.getByRole('button', { name: 'Play Ash sample' }).click()
      const sampleVoice = (await audition).postDataJSON().voice
      assert({
        given: 'previewing another voice',
        should: 'send the selected sample to the audition service and keep the call preference',
        actual: [sampleVoice, settings.voice.current],
        expected: ['ash', 'marin'],
      })
      await page.getByRole('button', { name: 'Use Ash for calls' }).click()
      await fileHero.getByText('Ash', { exact: true }).waitFor()
      await page.getByText('Devices on this browser', { exact: true }).click()
      await capture('voice-mobile')
      await page.getByRole('button', { name: '‹ Speech & audio', exact: true }).click()
      await page.getByRole('link', { name: 'Open Podcasts' }).click()
      await page.getByRole('heading', { name: 'Podcasts', exact: true }).waitFor()
      await page.waitForFunction(() => document.title === 'sky · Podcasts')
      await capture('podcasts-mobile')
      assert({
        given: 'a phone-sized settings page',
        should: 'reach another section through the Settings list without overflow or browser errors',
        actual: [
          await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
          await page.getByRole('button', { name: '‹ Speech & audio', exact: true }).isVisible(),
          errors,
        ],
        expected: [false, true, []],
      })
      await bar.getByRole('button', { name: 'More', exact: true }).click()
      await more.waitFor()
      assert({
        given: 'More on a phone with Outbox off',
        should: 'use the same saved visibility preference',
        actual: await phoneOutbox.count(),
        expected: 0,
      })
      await more.getByRole('link', { name: 'Settings', exact: true }).click()
      await settingsList.getByRole('link', { name: 'Experimental', exact: true }).click()
      await setOutbox(true)
      await capture('experimental-outbox-mobile')
      await bar.getByRole('button', { name: 'More', exact: true }).click()
      await phoneOutbox.waitFor({ state: 'visible' })
      assert({
        given: 'Outbox is enabled from mobile Settings',
        should: 'show one usable entry in More',
        actual: [await phoneOutbox.count(), await phoneOutbox.isVisible()],
        expected: [1, true],
      })
      await more.getByRole('link', { name: 'Settings', exact: true }).click()
      await settingsList.getByRole('link', { name: 'Experimental', exact: true }).click()
      await setOutbox(false)
      await bar.getByRole('button', { name: 'More', exact: true }).click()
      await more.waitFor()
      assert({
        given: 'Outbox is disabled again on mobile',
        should: 'hide the entry without overflow or browser errors',
        actual: [
          await phoneOutbox.count(),
          settings.experimental.outbox,
          await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
          errors,
        ],
        expected: [0, false, false, []],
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
