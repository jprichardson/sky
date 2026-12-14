import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { Page } from 'playwright'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { getThemeAsset, OFFLINE_WORKER, renderAppHtml } from '../../web/bundle.ts'
import { ACK_HEADER, API_HEADER, BUILD_HEADER, QUEUE_HEADER, REQUEST_HEADER, SYNC_TAG } from '../../web/protocol.ts'
import { startWorker, waitForStorage } from './httpOfflineE2eTestHelpers.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const version = (page: Page) =>
  page.evaluate(() => [
    document.documentElement.dataset.build,
    (globalThis as { __SKY_BUILD__?: string }).__SKY_BUILD__,
    getComputedStyle(document.documentElement).getPropertyValue('--test-build').trim(),
  ])

const update = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    const result = new Promise<string>((resolve) => {
      registration.addEventListener(
        'updatefound',
        () => {
          const worker = registration.installing!
          worker.addEventListener('statechange', () => {
            if (worker.state === 'redundant' || worker.state === 'installed') resolve(worker.state)
          })
        },
        { once: true },
      )
    })
    await registration.update()
    return result
  })

test(
  { name: 'A phone keeps one complete Sky build through a failed download and a later host upgrade', timeout: 90000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n',
        tempPrefix: 'sky-client-update-',
        file: `time/${dayFile(new PlainDate('2030-04-08'))}`,
        day: true,
        now: new ZonedDateTime('2030-04-08T10:00:00', 'UTC'),
      },
      async ({ page, origin, file: dayPath }) => {
        const first = 'a'.repeat(64)
        const last = 'c'.repeat(64)
        let build = first
        let interrupted = false
        const app = new Hono()
        // Serve the real bundles with distinct version stamps. The middle download mixes releases.
        app.on('GET', ['/', '/projects'], (c) => {
          c.header(BUILD_HEADER, build)
          return c.html(renderAppHtml('sky · Today').replace('<html ', `<html data-build="${build}" `))
        })
        app.on('GET', ['/_assets/:name', OFFLINE_WORKER.path], async (c) => {
          const file = c.req.param('name') ?? OFFLINE_WORKER.asset
          const asset = await getThemeAsset(file)
          if (!asset) return c.notFound()
          const text = new TextDecoder().decode(asset.content)
          const css = file.endsWith('.css')
          const content = css ? text + `\n:root { --test-build: ${build}; }` : text.replace(asset.build, build)
          return new Response(content, {
            headers: {
              'content-type': asset.type,
              'cache-control': 'no-store',
              [BUILD_HEADER]: interrupted && css ? first : build,
            },
          })
        })
        // Delay transmission while checking that a legacy edit survives the transition.
        let ready = false
        const receipts: string[][] = []
        app.get('/service/compatibility', async (c) => (ready ? fetch(origin + c.req.path) : c.text('retry', 503)))
        app.post('/day/:date/item/add', async (c) => {
          const headers = new Headers({ 'Content-Type': 'application/json' })
          for (const key of [API_HEADER, BUILD_HEADER, QUEUE_HEADER, REQUEST_HEADER])
            headers.set(key, c.req.header(key) ?? '')
          const answer = await fetch(origin + c.req.path, { method: 'POST', headers, body: await c.req.text() })
          receipts.push([headers.get(BUILD_HEADER)!, headers.get(QUEUE_HEADER)!, answer.headers.get(ACK_HEADER) ?? ''])
          return answer
        })
        app.get('*', async (c) => {
          const url = new URL(c.req.url)
          return fetch(origin + url.pathname + url.search)
        })
        const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('Missing test address.')
        const root = `http://127.0.0.1:${address.port}`
        const browser = page.context().browser()!
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
        try {
          // Chromium can fire a one-shot background sync without a Sky client.
          // Keep a blank tab as the test driver's target, outside the worker's scope.
          const control = await context.newPage()
          const cdp = await context.newCDPSession(control)
          let registrationId = ''
          const activated = new Set<string>()
          cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
            for (const v of versions) {
              if (v.scriptURL !== root + OFFLINE_WORKER.path || v.status !== 'activated') continue
              registrationId = v.registrationId
              activated.add(v.versionId)
            }
          })
          await cdp.send('ServiceWorker.enable')
          const phone = await context.newPage()
          await phone.goto(root)
          await startWorker(phone)
          await phone.waitForFunction(() => !!navigator.serviceWorker.controller)
          const requestId = crypto.randomUUID()
          const data = [
            [
              'changes',
              'waiting.json',
              JSON.stringify([
                {
                  id: requestId,
                  ymd: '2030-04-08',
                  op: 'add',
                  input: { kind: 'todos', category: 'Professional', text: 'Review Atlas' },
                },
              ]),
            ],
            ['drafts', 'Atlas.md', 'Draft in progress'],
            ['attachments', 'Atlas.txt', 'Attachment contents'],
          ]
          await phone.evaluate(async (data) => {
            for (const [dir, name, text] of data) {
              const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(dir, { create: true })
              const writable = await (await folder.getFileHandle(name, { create: true })).createWritable()
              await writable.write(text)
              await writable.close()
            }
          }, data)
          interrupted = true
          build = 'b'.repeat(64)
          const failed = await update(phone)
          interrupted = false
          build = last
          const staged = await update(phone)
          const other = await context.newPage()
          await other.goto(root + '/projects')
          assert({
            given:
              'one failed installation, one staged replacement and a deep link opened with an older tab still running',
            should: 'use the first shell, script and stylesheet on both pages until all old pages close',
            actual: [failed, staged, await version(phone), await version(other)],
            expected: ['redundant', 'installed', [first, first, first], [first, first, first]],
          })
          await other.close()
          await phone.close()
          // A navigation in the same instant as the last tab's teardown can still
          // receive the previous complete shell. Wait for the activation boundary.
          for (let n = 0; n < 100 && activated.size < 2; n++) await delay(50)
          if (activated.size !== 2) throw new Error(`Expected two complete activations, got ${activated.size}.`)
          const next = await context.newPage()
          await next.goto(root)
          await waitForStorage(
            next,
            () =>
              next.evaluate(
                async (build) =>
                  (await caches.keys()).filter((key) => key.startsWith('sky-saved-app-')).join('') ===
                  'sky-saved-app-' + build,
                last,
              ),
            'The replacement worker did not retire the previous build.',
          )
          const saved = await next.evaluate(
            async (data) =>
              Promise.all(
                data.map(async ([dir, name]) => {
                  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(dir)
                  return (await (await folder.getFileHandle(name)).getFile()).text()
                }),
              ),
            data,
          )
          assert({
            given: 'the first visit after closing both tabs',
            should: 'activate the replacement, retire the previous cache and retain every pending byte',
            actual: [await version(next), saved],
            expected: [[last, last, last], data.map((item) => item[2])],
          })
          await next.close()
          ready = true
          if (!registrationId) throw new Error('Missing service worker registration.')
          const sync = () =>
            cdp.send('ServiceWorker.dispatchSyncEvent', {
              origin: root,
              registrationId,
              tag: SYNC_TAG,
              lastChance: true,
            })
          await sync()
          let worker: ReturnType<typeof context.serviceWorkers>[number] | undefined
          for (const candidate of context.serviceWorkers()) {
            if (candidate.url() !== root + OFFLINE_WORKER.path) continue
            const candidateBuild = await candidate
              .evaluate(() => (globalThis as { __SKY_BUILD__?: string }).__SKY_BUILD__)
              .catch(() => null)
            if (candidateBuild === last) {
              worker = candidate
              break
            }
          }
          if (!worker) throw new Error('Missing installed worker.')
          let queue = ''
          for (let attempt = 0; attempt < 100; attempt++) {
            queue = await worker.evaluate(async () => {
              const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('changes')
              return (await (await dir.getFileHandle('waiting.json')).getFile()).text()
            })
            if (queue === '[]') break
            await delay(50)
          }
          await worker.evaluate(async (tag) => {
            await navigator.locks.request('sky-waiting-send', () => {})
            const scope = globalThis as unknown as { __secondSync?: Promise<void> }
            scope.__secondSync = new Promise<void>((resolve) => {
              const onSync = (event: Event & { tag?: string }) => {
                if (event.tag !== tag) return
                self.removeEventListener('sync', onSync)
                resolve()
              }
              self.addEventListener('sync', onSync)
            })
          }, SYNC_TAG)
          await sync()
          await worker.evaluate(async () => {
            await (globalThis as unknown as { __secondSync?: Promise<void> }).__secondSync
            await navigator.locks.request('sky-waiting-send', () => {})
          })
          assert({
            given: 'the host returns after the last Sky page has closed and the browser fires sync twice',
            should: 'replay the original queue once with the new worker and persist its confirmation',
            actual: [
              context.pages().map((tab) => tab.url()),
              receipts,
              queue,
              (await readFile(dayPath, 'utf8')).split('Review Atlas').length - 1,
            ],
            expected: [['about:blank'], [[last, '1', requestId]], '[]', 1],
          })
        } finally {
          await context.close()
          server.close()
        }
      },
    )
  },
)
