import { execFileSync } from 'node:child_process'
import { mkdir, readlink, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { chromium } from 'playwright'
import type { BrowserContext, Page } from 'playwright'
import { exists } from '#shared/fs/mod.ts'

// A generic, batch-oriented persistent browser profile. A command signs the
// user in once (headed) and the cookies persist in the profile dir; later
// runs launch headless against the same profile and reach an authenticated
// site through a real browser — the only way past bot walls (Cloudflare) and
// login captchas that refuse a scripted POST. This is the plumbing under
// features an app's API won't expose to a script; the app-specific bits
// (which URL, how to tell signed-in from signed-out) live in the caller.
//
// Unlike the Google automation session (commands/all/google/lib), this has no
// warm-pool or cross-process lock: it is meant for a lone daily batch, so each
// call is a clean launch → use → close. Do not point two concurrent flows at
// the same profile dir — Chromium allows one process per profile.

const CHROMIUM_PATHS = [
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
]

/** First installed Chromium-family browser, or null when none is present. */
export async function findChromiumBrowser(): Promise<string | null> {
  const paths =
    process.platform === 'linux'
      ? [
          chromium.executablePath(),
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/google-chrome',
          '/usr/bin/brave-browser',
        ]
      : CHROMIUM_PATHS
  for (const binary of paths) {
    if (await exists(binary)) return binary
  }
  return null
}

export class NoBrowserError extends Error {
  constructor() {
    super(
      process.platform === 'linux'
        ? 'No Chromium browser found. Run bunx --no-install playwright install --with-deps chromium from the Sky src directory.'
        : 'No Chromium-family browser found — install Brave, Google Chrome, Chromium, or Edge',
    )
    this.name = 'NoBrowserError'
  }
}

export interface JsonResponse<T> {
  status: number
  ok: boolean
  /** Final URL after redirects — a redirect to a login page reveals a dead session. */
  url: string
  /** Parsed body, or null when the response was not JSON. */
  json: T | null
  /** Raw body — useful for diagnosing a non-JSON (challenge page) response. */
  text: string
}

/** What a caller does with an open, cookie-bearing browser profile. */
export interface BrowserSession {
  /**
   * Navigate a real page. This is what refreshes a bot-wall clearance cookie
   * (Cloudflare's cf_clearance): the page runs the challenge JS that a bare
   * request cannot. Returns the URL actually landed on (after redirects).
   */
  visit(
    url: string,
    opts?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeoutMs?: number },
  ): Promise<string>
  /**
   * GET JSON with custom headers (such as a Bearer token). A connected browser
   * fetches through its owned tab, using same-origin cookies and normal CORS.
   * A dedicated profile uses APIRequestContext with the profile's cookies.
   * Never throws on HTTP status; inspect `ok`. Caveat: a response that
   * *redirects* while setting a cookie can trip a Set-Cookie parse bug in
   * playwright and reject — use {@link navigateForJson} to probe endpoints
   * that redirect when signed out.
   */
  getJson<T = unknown>(url: string, headers?: Record<string, string>): Promise<JsonResponse<T>>
  /**
   * GET JSON by navigating a real page. Follows redirects natively (so a dead
   * session lands on the login page — read it off `url`) and sidesteps the
   * APIRequestContext redirect bug, but cannot send custom headers. Use it to
   * probe sign-in state; use {@link getJson} for authenticated API calls.
   */
  navigateForJson<T = unknown>(url: string): Promise<JsonResponse<T>>
  /**
   * The primary page's current URL, read live (no navigation, no request). Poll
   * it to watch where an interactive sign-in has taken the user — the only way
   * to track sign-in progress without an HTTP call that would trip the redirect
   * bug or a navigation that would yank the page out from under them.
   */
  currentUrl(): string
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

/** Bind every navigation and read to the integration's own page, never a person's existing tab. */
export function browserSessionForPage(page: Page, fetchInPage = false): BrowserSession {
  return {
    async visit(url, opts) {
      await page.goto(url, { waitUntil: opts?.waitUntil ?? 'domcontentloaded', timeout: opts?.timeoutMs ?? 60_000 })
      return page.url()
    },
    async getJson<T = unknown>(url: string, headers?: Record<string, string>): Promise<JsonResponse<T>> {
      if (fetchInPage) {
        const response = await page.evaluate(
          async ({ url, headers }) => {
            const result = await fetch(url, {
              headers,
              credentials: 'same-origin',
              signal: AbortSignal.timeout(60_000),
            })
            return { status: result.status, ok: result.ok, url: result.url, text: await result.text() }
          },
          { url, headers },
        )
        return { ...response, json: parseJson<T>(response.text) }
      }
      const result = await page.context().request.get(url, { headers, failOnStatusCode: false })
      const text = await result.text()
      return { status: result.status(), ok: result.ok(), url: result.url(), text, json: parseJson<T>(text) }
    },
    async navigateForJson<T = unknown>(url: string): Promise<JsonResponse<T>> {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      const status = response?.status() ?? 0
      const text = response ? await response.text() : ''
      return { status, ok: status >= 200 && status < 300, url: page.url(), text, json: parseJson<T>(text) }
    },
    currentUrl: () => page.url(),
  }
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0) // signal 0 = liveness probe; throws if the pid is gone
    return true
  } catch {
    return false
  }
}

/** Full command line of a pid, or null when it can't be read (usually: just died). */
function commandLineOf(pid: number): string | null {
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
  } catch {
    return null
  }
}

/**
 * A SingletonLock left by a previous run blocks every future launch. If the pid
 * it names is dead, clear the lock files. If it's alive it holds the profile —
 * normally leave it (launch should fail loudly, not race a real browser), but
 * with `takeover` the caller asserts this profile is theirs alone, so a live
 * holder can only be their own crash orphan: kill it (after confirming its
 * command line names this profile dir, never an unrelated pid-reuse) and clear.
 */
export async function clearProfileLock(profileDir: string, takeover: boolean): Promise<void> {
  try {
    const target = await readlink(path.join(profileDir, 'SingletonLock'))
    const pid = Number.parseInt(target.split('-').pop() ?? '', 10)
    if (Number.isFinite(pid) && isAlive(pid)) {
      if (!takeover) return // a live browser holds the profile; don't disturb it
      const command = commandLineOf(pid)
      if (!command || !command.includes(profileDir)) return // not ours — leave it
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already gone, or not ours to kill — fall through and try to clear
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  } catch {
    return // no SingletonLock to clear
  }
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    await rm(path.join(profileDir, name), { force: true }).catch(() => undefined)
  }
}

/**
 * A profile Sky drives never offers to save a password — the person signs
 * in to it once and the bubble is noise — and never asks to restore pages
 * after a run stopped it. Chromium reads these from the profile's
 * Preferences file, written once before the first launch.
 */
export async function quietProfilePreferences(profileDir: string): Promise<void> {
  const file = path.join(profileDir, 'Default', 'Preferences')
  if (await exists(file)) return
  await mkdir(path.dirname(file), { recursive: true })
  const prefs = {
    credentials_enable_service: false,
    profile: { password_manager_enabled: false, exit_type: 'Normal' },
  }
  await writeFile(file, JSON.stringify(prefs), 'utf8')
}

/**
 * Open a persistent browser profile, hand the caller a {@link BrowserSession},
 * and always close the browser afterward. Headless by default; pass
 * `headless: false` for an interactive sign-in window. Pass `takeover: true`
 * when the profile is this feature's alone, so a browser left behind by a
 * crashed run is killed instead of blocking the launch.
 */
export async function withPersistentBrowser<T>(
  opts: {
    profileDir: string
    headless?: boolean
    timeoutMs?: number
    takeover?: boolean
    /** A particular browser binary; otherwise the first installed Chromium-family browser */
    executablePath?: string
  },
  fn: (session: BrowserSession, context: BrowserContext) => Promise<T>,
): Promise<T> {
  const executablePath = opts.executablePath ?? (await findChromiumBrowser())
  if (!executablePath) throw new NoBrowserError()

  await clearProfileLock(opts.profileDir, opts.takeover ?? false)
  await quietProfilePreferences(opts.profileDir)

  const context = await chromium.launchPersistentContext(opts.profileDir, {
    executablePath,
    headless: opts.headless ?? true,
    viewport: { width: 1280, height: 900 },
    timeout: opts.timeoutMs ?? 60_000,
    // Playwright defaults the sandbox off; keep it up for a profile that loads
    // real third-party web pages.
    chromiumSandbox: true,
    // Strip the automation fingerprint. The point of this helper is to look
    // like a real browser to the site, and bot walls (Cloudflare Turnstile on
    // a login form) reject the tells Playwright adds by default: the
    // `--enable-automation` switch and `navigator.webdriver`. Nothing is
    // masked on top: a redefined `navigator.webdriver` is itself a tell (see
    // docs/README.md, "Looking like a normal browser").
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--disable-blink-features=AutomationControlled'],
  })

  try {
    const page: Page = context.pages()[0] ?? (await context.newPage())
    return await fn(browserSessionForPage(page), context)
  } finally {
    await context.close().catch(() => undefined)
  }
}
