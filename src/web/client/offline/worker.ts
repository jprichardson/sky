/**
 * The service worker: the browser runs this file beside Sky's pages and lets it answer their
 * requests. It keeps the app, and what its pages read, for when the Mac is out of reach; savedApp.ts
 * holds the rule.
 *
 * Built as its own script beside the page's (web/bundle.ts) and served at /sw.js: a worker may
 * answer only for pages at or below its own address, so it lives at the root. It must stay a plain
 * script with nothing exported, which is how browsers load a worker by default.
 */

import { clientBuild, SYNC_TAG } from '../../protocol.ts'
import { sendWaitingNow } from '../day/sendWaiting.ts'
import { answerName, createSavedApp, standInFor, toDrop } from './savedApp.ts'
import { canKeepChanges, startWaiting, waiting } from './waiting.ts'

/** The few worker events used here; the page's type library does not describe a worker. */
interface LastingEvent {
  waitUntil(work: Promise<unknown>): void
}
interface RequestEvent extends LastingEvent {
  request: Request
  /** The page that asked; empty for the request that opens a page */
  clientId: string
  respondWith(answer: Promise<Response>): void
}
interface WorkerScope {
  location: { origin: string }
  clients: {
    claim(): Promise<void>
    get(id: string): Promise<{ postMessage(message: unknown): void } | undefined>
  }
  addEventListener(type: 'install' | 'activate', listener: (event: LastingEvent) => void): void
  addEventListener(type: 'fetch', listener: (event: RequestEvent) => void): void
  addEventListener(type: 'sync', listener: (event: LastingEvent & { tag: string }) => void): void
}

const worker = self as unknown as WorkerScope

/** The app's own files stay in the browser's store for a site's pages and scripts. */
const SAVED_APP = 'sky-saved-app-' + clientBuild()

/**
 * What comes from the notebook is kept as files in the browser's private file system for this site:
 * the Mac's last answer to each address a page read, one file each (answerName). A file opens with
 * its address on a line of its own, so an answer is only ever read back for the address it was given to.
 */
const ANSWERS = 'answers'
const answers = async (create: boolean): Promise<FileSystemDirectoryHandle> =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(ANSWERS, { create })

/**
 * Saves since this worker started. The browser stops a worker soon after its pages go quiet, so
 * the folder is gone through at a worker's first save and at every fiftieth after.
 */
let saves = 0

/** Goes through the folder: the answers not refreshed for the longest make room (toDrop). */
async function tidy(folder: FileSystemDirectoryHandle): Promise<void> {
  const names: string[] = []
  for await (const name of (folder as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name)
  // Most times nothing has to go, and then no file is opened to see how old it is.
  if (toDrop(names.map((name) => ({ name, modified: 0 }))).length === 0) return
  const files: Array<{ name: string; modified: number }> = []
  for (const name of names) {
    const modified = await folder
      .getFileHandle(name)
      .then((handle) => handle.getFile())
      .then(
        (file) => file.lastModified,
        () => null,
      )
    if (modified !== null) files.push({ name, modified })
  }
  for (const name of toDrop(files)) await folder.removeEntry(name).catch(() => undefined)
}

const app = createSavedApp({
  build: clientBuild(),
  fetch: (request, init) => fetch(request, init),
  app: {
    // The script and stylesheet are served by what the browser accepts; a copy answers any of them.
    saved: async (path) => (await caches.open(SAVED_APP)).match(path, { ignoreVary: true }),
    save: async (path, response) => (await caches.open(SAVED_APP)).put(path, response),
  },
  reads: {
    saved: async (address) => {
      try {
        const text = await (await (await (await answers(false)).getFileHandle(answerName(address))).getFile()).text()
        const cut = text.indexOf('\n')
        return cut >= 0 && text.slice(0, cut) === address ? text.slice(cut + 1) : undefined
      } catch {
        // No answer has been kept for this address yet.
        return undefined
      }
    },
    save: async (address, text) => {
      const folder = await answers(true)
      const writable = await (await folder.getFileHandle(answerName(address), { create: true })).createWritable()
      await writable.write(`${address}\n${text}`)
      await writable.close()
      if (saves++ % 50 === 0) await tidy(folder)
    },
  },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => performance.now(),
  // The page whose read it was hears it (reach.ts).
  tell: (page, away) =>
    void worker.clients
      .get(page)
      .then((client) => client?.postMessage({ sky: 'reach', away }))
      .catch(() => undefined),
})

// Let the browser wait until the last old page closes. No forced reload can interrupt a draft.
worker.addEventListener('install', (event) => event.waitUntil(app.saveAll()))
worker.addEventListener('activate', (event) => event.waitUntil(activate()))

async function activate() {
  await worker.clients.claim()
  for (const key of await caches.keys()) {
    if (key !== SAVED_APP && /^sky-saved-app(?:-[a-f0-9]{64})?$/.test(key)) await caches.delete(key)
  }
}

worker.addEventListener('sync', (event) => {
  if (event.tag !== SYNC_TAG) return
  event.waitUntil(
    (async () => {
      startWaiting()
      await sendWaitingNow()
      if (canKeepChanges()) await waiting.load()
      if (waiting.snapshot().some((item) => !item.problem))
        throw new Error('Still waiting for Sky to confirm these changes.')
    })(),
  )
})

worker.addEventListener('fetch', (event) => {
  const standIn = standInFor(event.request, worker.location.origin)
  // Anything without a saved copy goes to the Mac as if this worker were not here.
  if (standIn) event.respondWith(app.answer(event.request, standIn, (work) => event.waitUntil(work), event.clientId))
})
