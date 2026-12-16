import * as path from 'node:path'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { loadSkyConfig } from '#shared/config/loader.ts'
import { assert, test } from '#test'
import { EFFORTS, type Effort } from '#universal/ai/effort.ts'
import { replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'the chat picker offers the current choice, notices repeat use and saves only new chat defaults',
    timeout: 60000,
  },
  async (t) => {
    const presets = [
      { name: 'starter', label: 'Starter', provider: 'openai', model: 'gpt-6.1-sol' },
      { name: 'atlas', label: 'Atlas', provider: 'anthropic', model: 'claude-opus-5-5' },
    ]
    let profile = 'starter'
    let effort: Effort | undefined
    let writes = 0
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Atlas',
        tempPrefix: 'sky-chat-defaults-',
        chat: (root) => ({
          ...replyThreadTestHost(root),
          settings: {
            get defaultModel() {
              return profile
            },
            get defaultEffort() {
              return effort
            },
            choices: () =>
              presets.map((preset) => ({ ...preset, roles: [], effort: { default: 'medium', levels: EFFORTS } })),
            readingBudget: () => 0,
            resolve: (name) => ({ model: {} as ResolvedModel, profile: { model: name } }),
          },
        }),
        settings: (root) => {
          const file = path.join(root, 'config.jsonc')
          const config = loadSkyConfig(file)
          return {
            load: () => {
              config.ai.roles = { chat: profile, reasoning: 'atlas' }
              config.ai.chatEffort = effort
              return { config, home: root, path: file, file: null, env: {} }
            },
            models: () => [
              { role: 'chat', label: 'Chat', value: 'Starter', profile: 'starter' },
              { role: 'reasoning', label: 'Reasoning', value: 'Atlas', profile: 'atlas' },
            ],
            builtinProfiles: () => presets,
            providers: () => presets.map((preset) => preset.provider),
            write: async (key, value, preset, chat) => {
              if (key !== 'ai.roles.chat' || !chat || preset) throw new Error('Unexpected shared setting')
              profile = value
              effort = chat.effort
              writes++
            },
            voices: () => ({ current: 'marin', groups: { male: [], female: ['marin'] } }),
            editors: async () => [],
            about: async () => ({ version: null, date: null }),
            memoryNotes: async () => 0,
            writeProfile: async () => {},
            deleteProfile: async () => {},
            writeTaskAssignment: async () => {},
            writeAccountCategory: async () => {},
            reveal: async () => {},
          }
        },
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(6000)
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const toggle = button('Chat settings')
        const makeDefault = button('Make default for new chats')
        const suggestion = button('Make default')
        const input = page.getByRole('textbox', { name: 'Message sky…', exact: true })
        const controls = page.locator('.sky-chat-controls')
        const picker = page.getByRole('combobox', { name: 'Model' })
        const send = async (message: string) => {
          const replies = page.getByText('All five agreements have been reviewed together.', { exact: true })
          const before = await replies.count()
          await input.click()
          await page.keyboard.type(message)
          await page.keyboard.press('Enter')
          await replies.nth(before).waitFor()
        }
        const pickAtlas = async () => {
          await toggle.click()
          await picker.click()
          await page.getByRole('option', { name: 'Atlas' }).click()
          await makeDefault.waitFor()
        }
        await page.goto(`${origin}/thread/draft`)
        await toggle.click()
        assert({
          given: 'a new chat on the current default',
          should: 'open without a suggestion',
          actual: [await page.title(), await makeDefault.count(), await suggestion.count()],
          expected: ['sky:chat - New chat', 0, 0],
        })
        await page.getByRole('radio', { name: 'Low' }).click()
        await makeDefault.click()
        await button('Undo').waitFor()
        assert({
          given: 'a change in effort alone',
          should: 'offer Undo in place',
          actual: [profile, effort, writes],
          expected: ['starter', 'low', 1],
        })
        await button('Undo').click()
        await makeDefault.waitFor()
        await toggle.click()
        await pickAtlas()
        await maybeScreenshot(controls, 'chat-default-picker.png')
        await page.setViewportSize({ width: 390, height: 844 })
        await maybeScreenshot(controls, 'chat-default-phone.png')
        assert({
          given: 'the phone layout',
          should: 'keep the action visible without horizontal scrolling',
          actual: [await makeDefault.isVisible(), await controls.evaluate((el) => el.scrollWidth <= el.clientWidth)],
          expected: [true, true],
        })
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(`${origin}/thread/temporary`)
        await page.getByRole('switch', { name: 'Temporary chat' }).click()
        await pickAtlas()
        await send('Temporary example')
        const suggestions: boolean[] = []
        for (let i = 1; i <= 3; i++) {
          await page.goto(`${origin}/thread/atlas-${i}`)
          await pickAtlas()
          await page.getByRole('radio', { name: 'High', exact: true }).click()
          await send(`Review Atlas ${i}`)
          if (i === 1) await send('Check again')
          suggestions.push(await suggestion.isVisible())
        }
        assert({
          given: 'an unsent draft, a temporary chat and three ordinary chats including one follow-up',
          should: 'show the quiet shortcut only on the third accepted message without saving automatically',
          actual: [suggestions, writes, profile, effort],
          expected: [[false, false, true], 2, 'starter', undefined],
        })
        await maybeScreenshot(controls, 'chat-default-repeat.png')
        await suggestion.click()
        await button('Undo').waitFor()
        await maybeScreenshot(controls, 'chat-default-undo.png')
        await button('New chat').click()
        await toggle.filter({ hasText: 'High effort' }).waitFor()
        await toggle.click()
        assert({
          given: 'Make default after the model and effort are locked',
          should: 'open the next chat with that choice and no prompt',
          actual: [await picker.inputValue(), await makeDefault.count(), writes],
          expected: ['Atlas', 0, 3],
        })
        await page.goto(`${origin}/settings/ai/models`)
        await page.locator('[data-kind="chat"] .sky-model-effort').filter({ hasText: 'High effort' }).waitFor()
        const modelsTitle = await page.title()
        await page.getByRole('link', { name: 'Change preset', exact: true }).click()
        await page.getByRole('radio', { name: 'High', exact: true, checked: true }).waitFor()
        const dialogTitle = await page.title()
        await button('Use preset default').click()
        await button('Save changes').click()
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        await page.goBack()
        await toggle.filter({ hasText: 'Medium effort' }).waitFor()
        await page.goBack()
        await toggle.filter({ hasText: 'High effort' }).waitFor()
        const title = await page.title()
        await page.goForward()
        await toggle.filter({ hasText: 'Medium effort' }).waitFor()
        assert({
          given: 'the chat override reset in Models and navigation back through both chats',
          should: 'preserve the sent chat, follow the preset in new chats and keep the tab title in sync',
          actual: [modelsTitle, dialogTitle, title, await page.title(), effort, errors],
          expected: [
            'sky · Models',
            'sky · New chat preset',
            'sky:chat - Review Atlas 3',
            'sky:chat - New chat',
            undefined,
            [],
          ],
        })
        await page.clock.install()
        for (let i = 1; i <= 3; i++) {
          await page.goto(`${origin}/thread/effort-${i}`)
          await toggle.click()
          await page.getByRole('radio', { name: 'Low' }).click()
          await makeDefault.waitFor()
          await send(`Brief review ${i}`)
        }
        await suggestion.waitFor()
        await page.clock.fastForward(13000)
        await suggestion.waitFor({ state: 'hidden' })
        await toggle.click()
        assert({
          given: 'an ignored effort suggestion after three chats',
          should: 'fade out, leave the explicit action in the panel and keep the existing default',
          actual: [await makeDefault.isVisible(), await picker.isDisabled(), profile, effort, writes, errors],
          expected: [true, true, 'atlas', undefined, 4, []],
        })
      },
    )
  },
)
