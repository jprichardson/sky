// The web app's end-to-end harness: a temp notebook, the app served on a free port, a headless
// browser driving its pages — Brave where a Mac has it, Playwright's Chromium elsewhere, which is
// what CI's "web browser tests" job runs. Left out of `dev:test:unit`; `bun run dev:test:web:browser`
// runs every `service/handler/*e2e_test.ts`, or name one file. The editor tests are named by the
// behavior specification's ids.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { serve } from '@hono/node-server'
import type { ServerType } from '@hono/node-server'
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  chromium,
  type Locator,
  type Page,
  type PageScreenshotOptions,
  type Response as PlaywrightResponse,
} from 'playwright'
import { listAudioConversations, readAudioConversation } from '#commands/all/message/_lib/savedAudioConversation.ts'
import type { CalendarSchedulerHost } from '#lib/calendarScheduler/types.ts'
import type { MostImportantAI } from '#lib/mostImportant/types.ts'
import { exists } from '#shared/fs/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { env } from '#shared/sys/mod.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { releaseTimed } from '../activity.ts'
import { NotebookChanges } from '../notebookChanges.ts'
import { Store } from '../store.ts'
import type { ChatRoutesOptions } from './chat/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import type { ImportRoutesOptions } from './import/mod.ts'
import { readText, readTranscript, readUnknown, sourceOf } from './import/readback.ts'
import type { MapsHost } from './places/types.ts'
import { pollNotebookFixture } from './pollNotebookFixture.ts'
import { createWebSocketHandler } from './websocket.ts'
import type { WeekCommands } from './week/mod.ts'

interface TestContext {
  skip: (message?: string) => void
}

interface RunningServer {
  origin: string
  reconnectNotebook: () => void
  close: () => Promise<void>
}

export interface WysiwygE2eFixture {
  reconnectNotebook: () => void
  origin: string
  page: Page
  /** The file under edit on disk. */
  file: string
  /** The file's notebook-relative path — what the explorer opens. */
  relativePath: string
  /** The user-data directory the app was given: day attachments and the media mirror land here. */
  userDataDir: string
  /** Stands in for Downloads: the look for a dropped file's original checks here, and nowhere else. */
  downloads: string
  /** Stands in for the Trash: a deleted file lands here. */
  trash: string
  /** Uncaught page errors and console errors so far — an assertion can demand none. */
  errors: string[]
}

/**
 * The browser the tests drive: a chosen executable (`SKY_BROWSER_EXECUTABLE`, as the
 * self-launching tests read, or `BRAVE_EXECUTABLE_PATH`), else Brave where a Mac has it,
 * else Playwright's own Chromium — which is what CI installs.
 */
const BRAVE_EXECUTABLE_PATH = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'

async function browserExecutable(): Promise<string | undefined> {
  const chosen = env.get('SKY_BROWSER_EXECUTABLE') || env.get('BRAVE_EXECUTABLE_PATH')
  if (chosen) return chosen
  return (await exists(BRAVE_EXECUTABLE_PATH)) ? BRAVE_EXECUTABLE_PATH : undefined
}

/** Fallback repaint settle when a page was opened outside the shared harness. */
const SETTLE_MS = 350
/** Fallback autosave wait when a page has no Explorer editor status badge. */
const AUTOSAVE_MS = 1400

export const ROOT = '.sky-wysiwyg[contenteditable]'

/**
 * A scoped handle on a shared headless Chromium process. Every context or page
 * created through it is isolated and torn down on `close()` while the Chromium
 * process itself stays warm for the rest of the test run.
 */
export interface SharedBrowserSession {
  /** Underlying shared Playwright Browser (do not call `.close()` on it directly). */
  browser: Browser
  /** Opens an isolated BrowserContext closed when `session.close()` runs. */
  newContext(options?: BrowserContextOptions): Promise<BrowserContext>
  /** Opens a Page in a fresh isolated BrowserContext closed by `session.close()`. */
  newPage(options?: BrowserContextOptions): Promise<Page>
  /** Closes every context created through this session without stopping Chromium. */
  close(): Promise<void>
}

const sharedBrowsers = new Map<string, Promise<Browser>>()
let cleanupRegistered = false

/** Closes all shared headless browsers opened by the e2e harness. */
export async function closeSharedBrowsers(): Promise<void> {
  const entries = [...sharedBrowsers.entries()]
  sharedBrowsers.clear()
  await Promise.all(
    entries.map(async ([, pending]) => {
      try {
        const browser = await pending
        if (browser.isConnected()) await browser.close()
      } catch {
        // Launch already failed or browser already exited.
      }
    }),
  )
}

function registerProcessCleanup() {
  if (cleanupRegistered) return
  cleanupRegistered = true
  process.on('beforeExit', () => {
    void closeSharedBrowsers()
  })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void closeSharedBrowsers()
    })
  }
}

/**
 * Passively tracks finite short UI debounce timers (repaint 200 ms, busy repaint 500 ms,
 * Explorer find 60/120 ms, outline 250 ms) without changing timer semantics or interfering
 * with Playwright's `page.clock` (which replaces `setTimeout` when installed).
 */
async function installSettleTracker(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    type SkyWindow = Window & { __skyWaitForSettle?: (limitMs?: number) => Promise<void> }
    const win = window as SkyWindow
    if (win.__skyWaitForSettle) return
    const nativeSetTimeout = window.setTimeout.bind(window)
    const nativeClearTimeout = window.clearTimeout.bind(window)
    const pending = new Map<number, number>()
    const waiters = new Set<() => void>()
    const activeLimit = () =>
      document.querySelector('.sky-wysiwyg')?.getAttribute('contenteditable') === 'false' ? 500 : 200
    const hasPending = () => {
      const limit = activeLimit()
      for (const delay of pending.values()) {
        if (delay <= limit) return true
      }
      return false
    }
    const notify = () => {
      if (hasPending()) return
      for (const done of waiters) done()
      waiters.clear()
    }
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      const ms = Number(timeout) || 0
      if (typeof handler === 'function' && ms > 0 && ms <= 500) {
        let id = 0
        id = nativeSetTimeout(
          (...cbArgs: unknown[]) => {
            pending.delete(id)
            try {
              handler(...cbArgs)
            } finally {
              notify()
            }
          },
          timeout,
          ...args,
        )
        pending.set(id, ms)
        return id
      }
      return nativeSetTimeout(handler, timeout, ...args)
    }) as typeof window.setTimeout
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined && pending.delete(id)) notify()
      return nativeClearTimeout(id)
    }) as typeof window.clearTimeout
    win.__skyWaitForSettle = (limitMs = 5000) =>
      new Promise<void>((resolve, reject) => {
        let settled = false
        const timer = nativeSetTimeout(() => {
          if (settled) return
          settled = true
          waiters.delete(flushFrames)
          reject(new Error(`waitForSettle timed out after ${limitMs} ms`))
        }, limitMs)
        const finish = () => {
          if (settled) return
          settled = true
          nativeClearTimeout(timer)
          resolve()
        }
        const flushFrames = () => {
          if (settled) return
          requestAnimationFrame(() => {
            if (settled) return
            if (hasPending()) {
              waiters.add(flushFrames)
              return
            }
            requestAnimationFrame(() => {
              if (settled) return
              if (hasPending()) {
                waiters.add(flushFrames)
                return
              }
              finish()
            })
          })
        }
        if (!hasPending()) flushFrames()
        else waiters.add(flushFrames)
      })
  })
}

/**
 * Acquires the lazily-launched Chromium process shared across tests and files in this
 * `bun test` process. Callers must create isolated contexts via `browser.newContext(...)`
 * and close the context — never call `browser.close()` directly.
 */
export async function acquireSharedBrowser(
  options: { popupBlocking?: boolean; t?: TestContext } = {},
): Promise<Browser> {
  const executablePath = await browserExecutable()
  const popupBlocking = options.popupBlocking ?? false
  const key = `${executablePath ?? ''}:${popupBlocking ? 'popupBlocking' : 'default'}`
  const existing = sharedBrowsers.get(key)
  if (existing) {
    try {
      const browser = await existing
      if (browser.isConnected()) return browser
    } catch {
      // Previous launch failed; clear and retry below.
    }
    if (sharedBrowsers.get(key) === existing) sharedBrowsers.delete(key)
  }
  const launched = chromium
    .launch({
      headless: true,
      executablePath,
      ignoreDefaultArgs: popupBlocking ? ['--disable-popup-blocking'] : undefined,
    })
    .then((browser) => {
      registerProcessCleanup()
      browser.on('disconnected', () => {
        if (sharedBrowsers.get(key) === launched) sharedBrowsers.delete(key)
      })
      return browser
    })
    .catch((error) => {
      if (sharedBrowsers.get(key) === launched) sharedBrowsers.delete(key)
      if (
        options.t &&
        error instanceof Error &&
        (error.message.includes("Executable doesn't exist") || error.message.includes('Failed to launch'))
      ) {
        options.t.skip(`Unable to launch a browser for the e2e test (${executablePath ?? "Playwright's Chromium"})`)
      }
      throw error
    })
  sharedBrowsers.set(key, launched)
  return await launched
}

/**
 * Drop-in shared-browser session for tests that create their own Hono server instead of
 * `runWysiwygE2e`. Supports `newPage()`, `newContext()`, and `close()` (which tears down
 * only this session's contexts while keeping Chromium warm).
 */
export async function launchSharedBrowser(
  options: { popupBlocking?: boolean; t?: TestContext } = {},
): Promise<SharedBrowserSession> {
  const browser = await acquireSharedBrowser(options)
  const contexts = new Set<BrowserContext>()
  const openContext = async (contextOptions?: BrowserContextOptions) => {
    const context = await browser.newContext(contextOptions)
    await installSettleTracker(context)
    contexts.add(context)
    context.once('close', () => contexts.delete(context))
    return context
  }
  return {
    browser,
    newContext: openContext,
    async newPage(contextOptions?: BrowserContextOptions) {
      const context = await openContext(contextOptions)
      return await context.newPage()
    },
    async close() {
      const open = [...contexts]
      contexts.clear()
      await Promise.all(open.map((context) => context.close().catch(() => {})))
    },
  }
}

/**
 * Opens an isolated `BrowserContext` + `Page` on the shared Chromium instance.
 * Calling `close()` tears down only this context (cookies, storage, SW, routes, clocks).
 */
export async function openSharedBrowserPage(
  contextOptions?: BrowserContextOptions,
  options?: { popupBlocking?: boolean; t?: TestContext },
): Promise<{ browser: Browser; context: BrowserContext; page: Page; close: () => Promise<void> }> {
  const session = await launchSharedBrowser(options)
  const context = await session.newContext(contextOptions)
  const page = await context.newPage()
  return { browser: session.browser, context, page, close: () => session.close() }
}

/** Runs `run` with an isolated context and page on the shared browser, closing the context in `finally`. */
export async function withSharedBrowserContext<T>(
  contextOptions: BrowserContextOptions | undefined,
  run: (session: { browser: Browser; context: BrowserContext; page: Page }) => Promise<T>,
  options?: { popupBlocking?: boolean; t?: TestContext },
): Promise<T> {
  const session = await openSharedBrowserPage(contextOptions, options)
  try {
    return await run({ browser: session.browser, context: session.context, page: session.page })
  } finally {
    await session.close()
  }
}

/**
 * Writes a debug screenshot only when `SKY_E2E_SCREENSHOTS` (or an explicit `envVar`) is set.
 * When the env var is a directory path (anything other than `'1'` or `'true'`), the PNG lands
 * under that directory; otherwise it lands under `os.tmpdir()`.
 */
export async function maybeScreenshot(
  target: Page | Locator,
  filename: string,
  options?: Omit<PageScreenshotOptions, 'path'> & { envVar?: string },
): Promise<void> {
  const { envVar, ...shotOptions } = options ?? {}
  const chosen = (envVar ? env.get(envVar) : undefined) || env.get('SKY_E2E_SCREENSHOTS')
  if (!chosen) return
  const baseDir = chosen === '1' || chosen === 'true' ? os.tmpdir() : chosen
  const targetPath = path.join(baseDir, filename)
  await mkdir(path.dirname(targetPath), { recursive: true })
  await target.screenshot({ ...shotOptions, path: targetPath })
}

/**
 * Runs an action and awaits the matching save response (`PUT` by default) deterministically,
 * avoiding fixed-duration sleeps after user edits.
 */
export async function waitForSaveResponse(
  page: Page,
  urlMatch: string | RegExp | ((url: string) => boolean),
  action: () => Promise<unknown>,
  options?: { method?: string; timeout?: number },
): Promise<PlaywrightResponse> {
  const method = (options?.method ?? 'PUT').toUpperCase()
  const matches = (url: string) =>
    typeof urlMatch === 'string'
      ? url.includes(urlMatch)
      : urlMatch instanceof RegExp
        ? urlMatch.test(url)
        : urlMatch(url)
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => res.request().method().toUpperCase() === method && matches(res.url()),
      options?.timeout ? { timeout: options.timeout } : undefined,
    ),
    action(),
  ])
  await response.finished()
  return response
}

function startAppServer(
  app: { fetch: (request: Request) => Response | Promise<Response> },
  store: Store,
  changes: NotebookChanges,
): RunningServer {
  const server: ServerType = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  let ws = createWebSocketHandler(store, changes)
  server.on('upgrade', ws.handleUpgrade)
  const addr = server.address()
  const port = addr && typeof addr === 'object' ? addr.port : 0
  return {
    origin: `http://127.0.0.1:${port}`,
    reconnectNotebook() {
      server.off('upgrade', ws.handleUpgrade)
      ws.close()
      ws = createWebSocketHandler(store, changes)
      server.on('upgrade', ws.handleUpgrade)
    },
    close() {
      ws.close()
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    },
  }
}

/**
 * The day page on the temp notebook: its routes ride on a chat host, though no
 * session ever starts here, and a drop on it needs the import routes — the
 * read-back is the real one for a transcript or a text, and nothing ever runs.
 */
function dayHosts(
  notebookBaseDir: string,
  userDataDir: string,
  imports: Partial<ImportRoutesOptions> = {},
): { chat: ChatRoutesOptions; imports: ImportRoutesOptions } {
  return {
    chat: {
      createSession: () => Promise.reject(new Error('a test never opens a chat')),
      timeDir: path.join(notebookBaseDir, 'time'),
    },
    imports: {
      audioConversations: {
        list: (day) =>
          listAudioConversations({ DIR_BASE: notebookBaseDir, DIR_TIME: path.join(notebookBaseDir, 'time') }, day),
        get: async (file) =>
          (
            await readAudioConversation(
              { DIR_BASE: notebookBaseDir, DIR_TIME: path.join(notebookBaseDir, 'time') },
              file,
            )
          ).conversation,
      },
      dir: path.join(userDataDir, 'imports'),
      journalTypes: ['Reflection'],
      read: async ({ path: filePath, name }) => {
        const source = sourceOf(name)
        if (source === 'transcript') return readTranscript(await readFile(filePath, 'utf8'), name)
        if (source === 'text') return readText(await readFile(filePath, 'utf8'), name)
        return readUnknown(name)
      },
      suggestWhen: () => '2026-08-05 10:00',
      run: async function* () {
        throw new Error('a test never starts an import')
      },
      ...imports,
    },
  }
}

export async function runWysiwygE2e(
  t: TestContext,
  options: {
    initialMarkdown: string
    tempPrefix: string
    file?: string
    /** More notebook files, by notebook-relative path — people, orgs, other documents */
    files?: Record<string, string>
    /** Build the notebook's store too, so completion and name resolution answer */
    store?: boolean
    /** Serve the People page's routes over that store, so a profile can be saved */
    people?: boolean
    /** Serve the places routes over that store, with scripted Google Maps answers */
    places?: { maps?: MapsHost }
    /** Serve the day page too: its routes, and the import routes a drop on it needs */
    day?: boolean
    /** Watch this isolated notebook for changes made on disk; it is polled either way, 'poll' kept for the tests that name it. */
    watch?: boolean | 'poll'
    dayReview?: import('./day/review/types.ts').ReviewRuntime
    remindersSettings?: () => import('#shared/config/types.ts').RemindersConfig
    /** Use ordinary browser popup restrictions instead of Playwright's permissive default. */
    popupBlocking?: boolean
    now?: ZonedDateTime
    meetings?: (userDataDir: string) => CalendarSchedulerHost
    mostImportant?: MostImportantAI
    /** Script the names live dictation knows and the check it runs on finished text */
    dictation?: import('#lib/dictation/names.ts').DictationNames
    /** Script what the spelling check finds; left out, it finds nothing */
    proofread?: import('./proofread/mod.ts').ProofreadRoutesOptions
    needsResponse?: import('#lib/needsResponse/mod.ts').NeedsResponseHost
    todoPriority?: import('./day/mod.ts').DayRoutesOptions['todoPriority']
    reminderPriority?: import('./day/mod.ts').DayRoutesOptions['reminderPriority']
    journal?: import('./journal/mod.ts').JournalOptions
    /** Script an import's read-back and run when testing the day import flow */
    imports?: Partial<ImportRoutesOptions>
    /** A real chat host with a scripted model, for browser conversation tests. */
    chat?: (notebookBaseDir: string, userDataDir: string) => ChatRoutesOptions
    settings?: (notebookBaseDir: string) => import('./settings/mod.ts').SettingsRoutesOptions
    /** Day start as the pages run it, scripted over the temp notebook */
    week?: (notebookBaseDir: string) => WeekCommands
  },
  run: (fixture: WysiwygE2eFixture) => Promise<void>,
) {
  const notebookBaseDir = await mkdtemp(path.join(os.tmpdir(), options.tempPrefix))
  let context: BrowserContext | undefined
  let server: RunningServer | undefined
  const notebookChanges = new NotebookChanges(notebookBaseDir, path.join(notebookBaseDir, 'time'))
  let stopPolling: (() => Promise<void>) | undefined
  try {
    const relativePath = options.file ?? 'notes/preview.md'
    const file = path.join(notebookBaseDir, relativePath)
    const userDataDir = path.join(notebookBaseDir, 'user-data')
    const downloads = path.join(notebookBaseDir, 'Downloads')
    const trash = path.join(notebookBaseDir, '.trash')
    await mkdir(path.dirname(file), { recursive: true })
    await mkdir(downloads)
    await writeFile(file, options.initialMarkdown)
    const roots = new Set([relativePath.split('/')[0]!])
    for (const [extra, content] of Object.entries(options.files ?? {})) {
      const target = path.join(notebookBaseDir, extra)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content)
      roots.add(extra.split('/')[0]!)
    }
    let markdownStore: MarkdownStore | null = null
    if (options.store) {
      for (const dir of ['people', 'orgs', 'time']) await mkdir(path.join(notebookBaseDir, dir), { recursive: true })
      markdownStore = await MarkdownStore.build({
        peopleDirs: [path.join(notebookBaseDir, 'people')],
        orgDirs: [path.join(notebookBaseDir, 'orgs')],
        timeDirs: [path.join(notebookBaseDir, 'time')],
        libraryDir: path.join(notebookBaseDir, 'library'),
        placesDir: path.join(notebookBaseDir, 'places'),
        projectsDir: path.join(notebookBaseDir, 'projects'),
      })
    }
    const store = new Store()
    const app = createTestHttpApp(
      [...roots].map((root) => path.join(notebookBaseDir, root)),
      {
        store,
        userDataDir,
        markdownStore,
        keep: { searchDirs: [downloads], spotlight: false },
        trashDir: trash,
        ...(options.day ? dayHosts(notebookBaseDir, userDataDir, options.imports) : {}),
        ...(options.people
          ? {
              people: {
                peopleDir: path.join(notebookBaseDir, 'people'),
                orgsDir: path.join(notebookBaseDir, 'orgs'),
                stateDir: path.join(userDataDir, 'state'),
                now: options.now ? () => options.now! : undefined,
              },
            }
          : {}),
        ...(options.places
          ? {
              places: {
                placesDir: path.join(notebookBaseDir, 'places'),
                stateDir: path.join(userDataDir, 'state'),
                now: options.now ? () => options.now! : undefined,
                maps: options.places.maps,
              },
            }
          : {}),
        meetings: options.meetings?.(userDataDir),
        mostImportant: options.mostImportant,
        dictation: options.dictation,
        proofread: options.proofread,
        needsResponse: options.needsResponse,
        reminderPriority: options.reminderPriority ?? {
          rank: async ({ tasks }) => tasks.map(() => 0),
          context: async () => [],
        },
        todoPriority: options.todoPriority ?? {
          rank: async ({ tasks }) => tasks.map(() => 0),
          context: async () => [],
        },
        journal: options.journal,
        dayReview: options.dayReview,
        remindersSettings: options.remindersSettings,
        now: options.now ? () => options.now! : undefined,
        ...(options.chat ? { chat: options.chat(notebookBaseDir, userDataDir) } : {}),
        settings: options.settings?.(notebookBaseDir),
        ...(options.week ? { week: options.week(notebookBaseDir) } : {}),
      },
    )
    if (options.watch ?? options.day) {
      // Polled on every platform. Bun's recursive fs.watch drops events under bun test: on macOS a
      // page's save went unheard in about one run in three, and on Linux a second watcher can stay
      // silent. The fixture is tiny, so a 50 ms scan is cheap and certain. The production watcher
      // keeps its own tests in service/MarkdownWatcher.
      const dirs = [...roots].map((root) => path.join(notebookBaseDir, root))
      stopPolling = await pollNotebookFixture(dirs, (file, contents) => {
        if (contents === undefined) markdownStore?.delete(file)
        else markdownStore?.set(file, contents)
        notebookChanges.changed(file)
      })
    }
    const browser = await acquireSharedBrowser({ popupBlocking: options.popupBlocking, t })
    server = startAppServer(app, store, notebookChanges)
    context = await browser.newContext()
    await installSettleTracker(context)
    const page = await context.newPage()
    // Category suggestions are scripted per test; the default never uses a real model or keychain.
    await page.route('**/day/*/item/category', (route) => route.fulfill({ json: { category: null } }))
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('404')) errors.push(`console: ${message.text()}`)
    })
    try {
      await run({
        origin: server.origin,
        page,
        file,
        relativePath,
        userDataDir,
        downloads,
        trash,
        errors,
        reconnectNotebook: server.reconnectNotebook,
      })
    } finally {
      if (errors.length > 0) console.error(`[e2e page errors]\n${errors.join('\n')}`)
    }
  } finally {
    await stopPolling?.()
    notebookChanges.close()
    if (context) await context.close().catch(() => {})
    if (server) await server.close()
    releaseTimed()
    await rm(notebookBaseDir, { recursive: true, force: true })
  }
}

export async function openEditor(page: Page, origin: string, relativePath = 'notes/preview.md') {
  await page.goto(`${origin}/explorer/${relativePath.split('/').map(encodeURIComponent).join('/')}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.waitForSelector(ROOT)
}

export function openDocumentMenu(page: Page) {
  return page.locator('.sky-doc-column > .sky-head').getByRole('button', { name: 'More', exact: true }).click()
}

/** Puts a collapsed caret at a character offset of a leaf block — hidden syntax counts. */
export async function placeCaret(page: Page, selector: string, offset: number) {
  await page.evaluate(
    ({ selector, offset }) => {
      const leaf = document.querySelector(selector)
      if (!(leaf instanceof HTMLElement)) throw new Error(`No leaf at ${selector}`)
      const root = leaf.closest<HTMLElement>('[contenteditable="true"]')
      root?.focus()
      const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          node instanceof Element
            ? node.hasAttribute('data-chrome')
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_SKIP
            : NodeFilter.FILTER_ACCEPT,
      })
      let total = 0
      let last: Text | null = null
      const range = document.createRange()
      let placed = false
      for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
        if (offset <= total + text.length) {
          range.setStart(text, offset - total)
          placed = true
          break
        }
        total += text.length
        last = text
      }
      if (!placed) {
        if (last) range.setStart(last, last.length)
        else range.setStart(leaf, 0)
      }
      range.collapse(true)
      const selection = document.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    },
    { selector, offset },
  )
}

/** The text of every element the selector matches, as the editor reads it: chrome such as a fence's language box left out. */
export async function leafTexts(page: Page, selector: string): Promise<string[]> {
  return await page.evaluate((selector) => {
    return [...document.querySelectorAll(selector)].map((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          node instanceof Element
            ? node.hasAttribute('data-chrome')
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_SKIP
            : NodeFilter.FILTER_ACCEPT,
      })
      let text = ''
      for (let n = walker.nextNode(); n; n = walker.nextNode()) text += (n as Text).data
      return text
    })
  }, selector)
}

/** Selects words in a rich text editor as a drag over them would; `end` leaves the caret right after them instead. */
export async function selectWords(editor: Locator, words: string, end = false) {
  await editor.click()
  await editor.evaluate(
    (root, { words, end }) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
        const at = text.data.indexOf(words)
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(text, at)
        range.setEnd(text, at + words.length)
        if (end) range.collapse(false)
        const selection = document.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
        return
      }
      throw new Error(`The editor does not show "${words}"`)
    },
    { words, end },
  )
}

/** Types over words in a rich text editor the way a person does: selects them, then types the replacement. */
export async function retype(editor: Locator, words: string, replacement: string) {
  await selectWords(editor, words)
  await editor.page().keyboard.insertText(replacement)
}

/** What a chat composer holds, as a person reads it: paragraphs a blank line apart, no closing break. */
export async function composerText(input: Locator): Promise<string> {
  return await input.evaluate((element) => (element as HTMLElement).innerText.replace(/\n+$/, ''))
}

/** Writes into a chat composer the way a person does: each paragraph typed, Shift+Enter between them. */
export async function writeInComposer(input: Locator, text: string) {
  await input.click()
  for (const [index, paragraph] of text.split('\n\n').entries()) {
    if (index > 0) await input.page().keyboard.press('Shift+Enter')
    await input.page().keyboard.insertText(paragraph)
  }
}

/** The Markdown a chat's composer keeps as its draft — what Send would send, links and quote marks included. */
export async function composerDraft(page: Page, chatId: string): Promise<string> {
  return await page.evaluate(
    (id) =>
      (JSON.parse(localStorage.getItem(`sky-chat-draft:${id}`) ?? 'null') as { text?: string } | null)?.text ?? '',
    chatId,
  )
}

/** Whether a chat composer has the focus, its caret collapsed after the last character. */
export async function caretAtComposerEnd(input: Locator): Promise<boolean> {
  return await input.evaluate((element) => {
    const selection = document.getSelection()
    const anchor = selection?.anchorNode
    if (!selection?.isCollapsed || !anchor || !element.contains(anchor)) return false
    const after = document.createRange()
    after.setStart(anchor, selection.anchorOffset)
    after.setEnd(element, element.childNodes.length)
    return element.contains(document.activeElement) && after.toString() === ''
  })
}

/** The caret's character offset inside its leaf, and the leaf's node id. */
export async function caretOffset(page: Page): Promise<{ block: string | null; offset: number }> {
  return await page.evaluate(() => {
    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0) return { block: null, offset: -1 }
    const range = selection.getRangeAt(0)
    const start = range.startContainer
    const element = start instanceof Element ? start : start.parentElement
    const leaf = element?.closest<HTMLElement>('.end-block')
    if (!leaf) return { block: null, offset: -1 }
    const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node instanceof Element
          ? node.hasAttribute('data-chrome')
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP
          : NodeFilter.FILTER_ACCEPT,
    })
    let total = 0
    for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
      if (text === start) return { block: leaf.dataset.node ?? null, offset: total + range.startOffset }
      total += text.length
    }
    return { block: leaf.dataset.node ?? null, offset: total }
  })
}

/**
 * Waits until pending short editor/UI debounce timers (repaint, Explorer find, outline)
 * and the two subsequent animation frames have settled — resolving in ~20 ms when no
 * debounce timer is queued, and deterministically right after repaint finishes when one is.
 */
export async function waitForSettle(page: Page, options?: { timeout?: number }) {
  const hasTracker = await page.evaluate(
    () => typeof (window as Window & { __skyWaitForSettle?: unknown }).__skyWaitForSettle === 'function',
  )
  if (!hasTracker) {
    await page.waitForTimeout(SETTLE_MS)
    return
  }
  const timeout = options?.timeout ?? 5000
  await page.evaluate(
    (limit) =>
      (window as Window & { __skyWaitForSettle?: (limitMs?: number) => Promise<void> }).__skyWaitForSettle!(limit),
    timeout,
  )
}

/**
 * Waits until the open editor has persisted any pending edits to disk.
 * On the Explorer editor, flushes a dirty document immediately via its save shortcut
 * (without moving focus or selection) and waits for the `PUT` save to settle the status
 * badge — replacing the old fixed 1,400 ms sleep.
 */
export async function waitForAutosave(page: Page, options?: { timeout?: number }) {
  const timeout = options?.timeout ?? 10_000
  // Wait for short UI/repaint/find debounce timers (<= 200 ms) so edits and derived DOM
  // state (like FindBox match counts) settle before flushing and returning.
  await waitForSettle(page, { timeout: Math.min(timeout, 5000) })
  const initial = await page.evaluate(
    () => document.querySelector<HTMLElement>('.sky-head-count[data-state]')?.dataset.state ?? null,
  )
  if (initial === null) {
    await page.waitForTimeout(AUTOSAVE_MS)
    return
  }
  const deadline = performance.now() + timeout
  while (performance.now() < deadline) {
    const state = await page.evaluate(
      () => document.querySelector<HTMLElement>('.sky-head-count[data-state]')?.dataset.state ?? null,
    )
    if (state !== 'dirty' && state !== 'saving') return
    if (state === 'dirty') {
      await page.evaluate(() => {
        document
          .querySelector('.sky-wysiwyg')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, cancelable: true }))
      })
    }
    await page.waitForFunction(
      () => {
        const current = document.querySelector<HTMLElement>('.sky-head-count[data-state]')?.dataset.state
        return current !== 'dirty' && current !== 'saving'
      },
      null,
      { timeout: Math.max(500, Math.ceil(deadline - performance.now())) },
    )
  }
}

export async function readMarkdownFromDisk(file: string) {
  return await readFile(file, 'utf-8')
}

export async function writeMarkdownToDisk(file: string, content: string) {
  await writeFile(file, content)
}

/** A 1×1 PNG, base64. */
export const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** A 1×1 PNG next to the file under edit, for image tests; its notebook-relative name. */
export async function writeSiblingPng(file: string, name: string) {
  await writeFile(path.join(path.dirname(file), name), Buffer.from(PNG_1X1_BASE64, 'base64'))
}

/** Pastes a file into the editor the way a screenshot or a copied file arrives: a File on the clipboard data. */
export async function dispatchFilePaste(page: Page, file: { name: string; type: string; base64: string }) {
  await page.evaluate((file) => {
    const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], file.name, { type: file.type }))
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer })
    const selection = document.getSelection()
    const anchor = selection?.anchorNode
    const target =
      (anchor instanceof Element ? anchor : anchor?.parentElement) ?? document.querySelector('.sky-wysiwyg')!
    target.dispatchEvent(event)
  }, file)
}

export interface DraggedFile {
  name: string
  type: string
  text: string
  /** `File.lastModified`, ms since the epoch — the look for an original matches it to the millisecond */
  lastModified?: number
}

/**
 * A file held over an element the way a drag from the Finder arrives — `dragenter`,
 * then `dragover`, with `Files` among the transfer's types — and, with `drop`, let go
 * there. The events go to the element itself, so React's handlers up the tree see them.
 */
export async function dispatchFileDrag(page: Page, selector: string, file: DraggedFile | DraggedFile[], drop = false) {
  await page.evaluate(
    ({ selector, files, drop }) => {
      const target = document.querySelector(selector)
      if (!target) throw new Error(`No element at ${selector}`)
      const transfer = new DataTransfer()
      for (const file of files) {
        const bag: FilePropertyBag = { type: file.type }
        if (file.lastModified !== undefined) bag.lastModified = file.lastModified
        transfer.items.add(new File([new TextEncoder().encode(file.text)], file.name, bag))
      }
      for (const type of drop ? ['dragenter', 'dragover', 'drop'] : ['dragenter', 'dragover']) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
      }
    },
    { selector, files: Array.isArray(file) ? file : [file], drop },
  )
}

/** A file dropped on an element: the drag, then the `drop` carrying the File. */
export function dispatchFileDrop(page: Page, selector: string, file: DraggedFile | DraggedFile[]) {
  return dispatchFileDrag(page, selector, file, true)
}

export function modShortcut(key: string) {
  const normalized = key.length === 1 ? key.toUpperCase() : key
  return process.platform === 'darwin' ? `Meta+${normalized}` : `Control+${normalized}`
}

/** Whether the syntax spans inside a wrapper are shown (display other than none). */
export async function syntaxVisible(page: Page, selector: string): Promise<boolean[]> {
  return await page.evaluate((selector) => {
    return [...document.querySelectorAll(`${selector} .syntax`)].map(
      (span) => getComputedStyle(span).display !== 'none',
    )
  }, selector)
}

/**
 * Fires a copy, cut or paste at the editor with the given flavors, and returns the flavors the
 * editor left on the event — what a real clipboard would hold.
 */
export async function dispatchClipboard(
  page: Page,
  type: 'copy' | 'cut' | 'paste',
  data: Record<string, string> = {},
): Promise<Record<string, string>> {
  return await page.evaluate(
    ({ type, data }) => {
      const transfer = new DataTransfer()
      for (const [flavor, value] of Object.entries(data)) transfer.setData(flavor, value)
      const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: transfer })
      const selection = document.getSelection()
      const anchor = selection?.anchorNode
      const target =
        (anchor instanceof Element ? anchor : anchor?.parentElement) ?? document.querySelector('.sky-wysiwyg')!
      target.dispatchEvent(event)
      const out: Record<string, string> = {}
      for (const flavor of transfer.types) out[flavor] = transfer.getData(flavor)
      return out
    },
    { type, data },
  )
}
