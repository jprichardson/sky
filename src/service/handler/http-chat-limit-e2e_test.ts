import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { jsonSchema, simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { Hono } from 'hono'
import { chromium } from 'playwright'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'

function step(index: number, answer?: string) {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start' as const, warnings: [] },
        ...(answer
          ? [
              { type: 'text-start' as const, id: 'reply' },
              { type: 'text-delta' as const, id: 'reply', delta: answer },
              { type: 'text-end' as const, id: 'reply' },
            ]
          : [
              {
                type: 'tool-call' as const,
                toolCallId: `lookup-${index}`,
                toolName: 'lookup',
                input: JSON.stringify({ index }),
              },
            ]),
        {
          type: 'finish' as const,
          finishReason: { unified: answer ? ('stop' as const) : ('tool-calls' as const), raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ],
    }),
  }
}

test(
  {
    name: 'a tool limit explains the stop and continues the latest answer with its evidence after recovery',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-chat-limit-'))
    const question = 'Review the Atlas launch reports.'
    const answer = 'The reports support a pilot. The delivery date still needs confirmation.'
    const followUp = 'The delivery date is confirmed.'
    const model = new MockLanguageModelV3({
      doStream: [...Array.from({ length: 40 }, (_, i) => step(i)), step(40, answer), step(41, followUp)],
    })
    const makeApp = () => {
      const app = new Hono()
      app.get('/settings/_api/settings', (c) => c.json({ theme: 'light', textSize: 'default' }))
      app.get('/settings/_api/writing-voice/edits', (c) => c.json({ edits: [] }))
      const chat = replyThreadTestHost(root, {
        model: { model },
        tools: async () => ({
          tools: {
            lookup: {
              inputSchema: jsonSchema({ type: 'object', properties: { index: { type: 'number' } } }),
              execute: async ({ index }: { index: number }) => `Atlas finding ${index}`,
            },
          },
          toolApproval: {},
        }),
      })
      app.route('/', createTestHttpApp([root], { chat }))
      return app
    }
    let app = makeApp()
    const server = serve({ fetch: (request, ...rest) => app.fetch(request, ...rest), hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    let browser
    try {
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(`http://127.0.0.1:${address.port}/thread/atlas-reports`)
      const composer = page.locator('.sky-composer [role="textbox"]')
      const notice = page.getByRole('status').filter({ hasText: '40 tool rounds' })
      const more = page.getByRole('button', { name: 'Continue research' })
      await composer.fill(question)
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      await more.waitFor()
      assert({
        given: 'the live reply at the tool limit',
        should: 'keep the answer, explain the limit and offer continuation without a failure',
        actual: [
          await page.getByText(answer).isVisible(),
          await notice.isVisible(),
          await page.getByText('Retry reply').count(),
        ],
        expected: [true, true, 0],
      })
      const screenshot = env.get('SKY_BROWSER_SCREENSHOT')
      if (screenshot) await page.screenshot({ path: screenshot })
      app = makeApp()
      await page.reload()
      await more.waitFor()
      await page.getByRole('button', { name: 'New chat', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky:chat - New chat')
      await page.goBack()
      await more.waitFor()
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky:chat - New chat')
      await page.goBack()
      await more.waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await more.scrollIntoViewIfNeeded()
      if (screenshot) await page.screenshot({ path: screenshot.replace('.png', '-mobile.png') })
      assert({
        given: 'the recovered chat on a phone after navigating away and back',
        should: 'show the same notice once, with its title and without overflow',
        actual: [
          await notice.count(),
          await page.title(),
          await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        ],
        expected: [1, `sky:chat - ${question}`, false],
      })
      const draft = 'Unsent idea for later'
      await composer.fill(draft)
      await more.click()
      await page.getByText(followUp, { exact: true }).waitFor()
      const prompt = model.doStreamCalls.at(-1)!.prompt
      assert({
        given: 'Continue research with a draft in the composer',
        should: 'send one follow-up in this thread, preserve the draft and evidence, and retire the earlier button',
        actual: {
          calls: model.doStreamCalls.length,
          last: JSON.stringify(prompt.at(-1)).includes('Continue the research'),
          findings: prompt.filter((message) => message.role === 'tool').length,
          draft: await composer.innerText(),
          notices: await notice.count(),
          buttons: await more.count(),
          errors,
        },
        expected: { calls: 42, last: true, findings: 40, draft, notices: 1, buttons: 0, errors: [] },
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
    }
  },
)
