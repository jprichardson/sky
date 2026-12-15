import { afterAll } from 'bun:test'
import { chromium, type Browser } from 'playwright'
import { browserBinary } from '../mcp/browserDriver.ts'

/**
 * Lazily launches one sandboxed headless Chromium per test file and closes it in `afterAll`.
 * Each test still receives its own isolated `BrowserContext` (and profile directory), keeping
 * full browser-sandbox and cookie/storage isolation while avoiding dozens of Chromium startups.
 */
export function useSharedBrowser(extraArgs: string[] = []): () => Promise<Browser> {
  let pending: Promise<Browser> | undefined
  afterAll(async () => {
    const browser = await pending?.catch(() => undefined)
    pending = undefined
    await browser?.close().catch(() => {})
  })
  return () =>
    (pending ??= (async () => {
      const executablePath = await browserBinary()
      if (!executablePath) throw new Error('Browser unavailable')
      return chromium.launch({
        executablePath,
        headless: true,
        chromiumSandbox: true,
        ignoreDefaultArgs: ['--enable-automation'],
        args: ['--disable-blink-features=AutomationControlled', ...extraArgs],
      })
    })())
}
