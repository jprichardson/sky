// What the browser tests of Sky away from its Mac share: a link that can be cut, and the worker's start.

import * as net from 'node:net'
import type { Page } from 'playwright'
import { WORKER_URL } from '../../web/client/offline/register.ts'

/**
 * The network between a phone and the Mac, as one address in front of the app's own: connections
 * pass through, are refused (no connection at all), or are taken and never answered (a Mac asleep).
 */
export async function linkTo(appOrigin: string) {
  const app = new URL(appOrigin)
  let state: 'up' | 'down' | 'silent' = 'up'
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    if (state === 'down') return void socket.destroy()
    if (state === 'silent') return
    const upstream = net.connect(Number(app.port), app.hostname)
    sockets.add(upstream)
    upstream.on('close', () => sockets.delete(upstream))
    upstream.on('error', () => socket.destroy())
    socket.pipe(upstream).pipe(socket)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const drop = () => sockets.forEach((socket) => socket.destroy())
  return {
    origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    /** Open connections end with each change, so nothing rides a connection made in the earlier state. */
    set(next: typeof state) {
      state = next
      drop()
    },
    async close() {
      drop()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/**
 * The page starts its worker only when opened from another device. This browser is on the app's own
 * machine, so a test starts the same worker itself, and waits until the app and the open day are saved.
 */
export async function startWorker(page: Page): Promise<void> {
  await page.evaluate(async (url) => {
    await navigator.serviceWorker.register(url)
    await navigator.serviceWorker.ready
  }, WORKER_URL)
}

/** Playwright's waitForFunction tests the promise itself for truthiness. Await
 * the actual result of each asynchronous storage read before deciding to stop. */
export async function waitForStorage(page: Page, check: () => Promise<boolean>, failure: string) {
  const deadline = performance.now() + 30_000
  while (performance.now() < deadline) {
    if (await check()) return
    await page.waitForTimeout(25)
  }
  throw new Error(failure)
}

/** Waits until the worker has kept an answer to an address that starts as given. */
export async function keptAnswerTo(page: Page, address: string): Promise<void> {
  await waitForStorage(
    page,
    () =>
      page.evaluate(async (wanted) => {
        try {
          const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('answers')
          for await (const handle of (
            folder as unknown as { values(): AsyncIterable<FileSystemFileHandle> }
          ).values()) {
            // An answer's file opens with the address it answers.
            if ((await (await handle.getFile()).text()).startsWith(wanted)) return true
          }
        } catch {
          // Nothing has been kept yet.
        }
        return false
      }, address),
    `The worker kept no answer to ${address}.`,
  )
}
