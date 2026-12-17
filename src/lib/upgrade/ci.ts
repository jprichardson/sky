import { mkdir, readdir, stat, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { gitText, isCommit } from './git.ts'
import { digest, nowMs, type UpdateMode } from './state.ts'

export type CIGate = 'autonomous-ready' | 'personal-ready'
export const DEFAULT_CI_GATE: CIGate = 'personal-ready'
export type CI = 'passed' | 'pending' | 'failed'

export interface CIResult {
  status: CI
  gate: CIGate
  target: string
  reason: string
  runId?: number
  attempt?: number
  runUrl?: string
}

export interface WorkflowRun {
  id: number
  run_number: number
  run_attempt?: number
  head_branch: string
  head_sha: string
  event: string
  status: string
  conclusion: string | null
  html_url?: string
}

export interface WorkflowJob {
  id?: number
  run_id: number
  run_attempt?: number
  head_sha: string
  name: string
  status: string
  conclusion: string | null
  html_url?: string
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface VerifyCIOptions {
  gate?: CIGate
  signal?: AbortSignal
  cacheDir?: string
  fetch?: FetchLike
  token?: string | null
}

export class CIError extends Error {
  readonly gate: CIGate
  readonly target: string
  readonly runUrl?: string
  readonly retryAfterMs?: number
  readonly result?: CIResult

  constructor(
    message: string,
    info: { gate: CIGate; target: string; runUrl?: string; retryAfterMs?: number; result?: CIResult },
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'CIError'
    this.gate = info.gate
    this.target = info.target
    this.runUrl = validRunUrl(info.runUrl)
    this.retryAfterMs = info.retryAfterMs
    this.result = info.result
  }
}

const TRUSTED_ORIGIN =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)skywrite\/sky(?:\.git)?\/?$/i
const API_BASE = 'https://api.github.com/repos/skywrite/sky/'
const PER_PAGE = '100'
const MAX_PAGES = 10
const MAX_CACHE_ENTRIES = 64
const MAX_CACHE_AGE_MS = 24 * 60 * 60 * 1000

const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function selectGate(options: { automatic: boolean; mode: UpdateMode; headless: boolean }): CIGate {
  return options.automatic && options.mode === 'autonomous' && options.headless ? 'autonomous-ready' : 'personal-ready'
}

export function validRunUrl(url: unknown): string | undefined {
  if (typeof url !== 'string' || !url) return undefined
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.origin !== 'https://github.com') return undefined
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return undefined
  if (!/^\/skywrite\/sky\/actions\/runs\/[1-9]\d*(?:\/(?:attempts\/[1-9]\d*|job\/[1-9]\d*))?$/.test(parsed.pathname)) {
    return undefined
  }
  return parsed.toString()
}

export function formatCIError(result: CIResult): string {
  const short = result.target.slice(0, 8) || result.target
  const reason = result.reason.trim().replace(/\.?$/, '.')
  const url = validRunUrl(result.runUrl)
  const suffix = url ? ` (${url})` : ''
  if (result.status === 'pending') {
    return `Waiting for CI gate ${result.gate} on ${short}: ${reason}${suffix}`
  }
  if (result.status === 'passed') {
    return `CI gate ${result.gate} passed for ${short}.${suffix}`
  }
  return `CI gate ${result.gate} failed for ${short}: ${reason} The installed version was left in place.${suffix}`
}

const finiteNumber = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : -1)

export function selectRun(runs: readonly WorkflowRun[], target: string): WorkflowRun | null {
  const matching = runs.filter((run) => run.head_sha === target && run.head_branch === 'main' && run.event === 'push')
  matching.sort(
    (a, b) => finiteNumber(b.run_number) - finiteNumber(a.run_number) || finiteNumber(b.id) - finiteNumber(a.id),
  )
  return matching[0] ?? null
}

export function resultForGate(
  run: WorkflowRun | null,
  jobs: readonly WorkflowJob[] | null,
  target: string,
  gate: CIGate = DEFAULT_CI_GATE,
): CIResult {
  if (!run) {
    return {
      status: 'pending',
      gate,
      target,
      reason: 'No GitHub Actions push run found on main yet.',
    }
  }
  const base = {
    gate,
    target,
    runId: isPositiveInt(run.id) ? run.id : undefined,
    attempt: isPositiveInt(run.run_attempt) ? run.run_attempt : undefined,
    runUrl: validRunUrl(run.html_url),
  }
  if (run.head_sha !== target || run.head_branch !== 'main' || run.event !== 'push') {
    return {
      ...base,
      status: 'failed',
      reason: 'Selected workflow run does not match the pinned main push commit.',
    }
  }
  if (run.conclusion === 'cancelled') {
    return {
      ...base,
      status: 'failed',
      reason: 'The workflow run was cancelled.',
    }
  }
  if (jobs === null) {
    if (run.status === 'queued') {
      return {
        ...base,
        status: 'pending',
        reason: 'The workflow run is queued.',
      }
    }
    return {
      ...base,
      status: 'failed',
      reason: 'Workflow job results were not loaded.',
    }
  }
  const matches = jobs.filter((job) => job.name === gate && job.head_sha === target && job.run_id === run.id)
  if (matches.length > 1) {
    return {
      ...base,
      status: 'failed',
      reason: `Multiple ${gate} jobs (${matches.length}) matched this workflow run.`,
    }
  }
  if (matches.length === 0) {
    if (run.status !== 'completed') {
      return {
        ...base,
        status: 'pending',
        reason: `Waiting for the ${gate} job to start.`,
      }
    }
    return {
      ...base,
      status: 'failed',
      reason: `No ${gate} job ran in the completed workflow.`,
    }
  }
  const [job] = matches
  if (job.status !== 'completed') {
    return {
      ...base,
      status: 'pending',
      reason: `The ${gate} job is ${job.status || 'in progress'}.`,
    }
  }
  if (job.conclusion === 'success') {
    return {
      ...base,
      status: 'passed',
      reason: `The ${gate} job passed.`,
    }
  }
  return {
    ...base,
    status: 'failed',
    reason: `The ${gate} job concluded ${job.conclusion ?? 'without success'}.`,
  }
}

async function resolveToken(explicit?: string | null): Promise<string | undefined> {
  if (explicit === null) return undefined
  // Recovery imports CI error types before the installed config (loaded by sys/env) is safe to read.
  const { env } = await import('#shared/sys/mod.ts')
  const raw = explicit !== undefined ? explicit : env.get('GITHUB_TOKEN') || env.get('GH_TOKEN')
  const trimmed = raw?.trim()
  return trimmed ? trimmed : undefined
}

function validateApiUrl(raw: string, gate: CIGate, target: string, runUrl?: string): URL {
  const short = target.slice(0, 8) || target
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch (error) {
    throw new CIError(
      `Cannot verify CI gate ${gate} for ${short}: invalid GitHub API pagination URL.`,
      { gate, target, runUrl },
      { cause: error },
    )
  }
  if (
    parsed.origin !== 'https://api.github.com' ||
    parsed.username ||
    parsed.password ||
    !parsed.toString().startsWith(API_BASE)
  ) {
    throw new CIError(`Cannot verify CI gate ${gate} for ${short}: refused untrusted GitHub API URL.`, {
      gate,
      target,
      runUrl,
    })
  }
  return parsed
}

function parseNextLink(header: string | null): string | null {
  if (!header) return null
  for (const match of header.matchAll(/<([^>]+)>([^,]*)/g)) {
    const [, href, params] = match
    if (/;\s*rel\s*=\s*(?:"(?:[^"]*\s)?next(?:\s[^"]*)?"|next(?:\s*;|\s*$))/i.test(params)) {
      return href
    }
  }
  return null
}

function parseRateLimit(
  status: number,
  headers: Headers,
): { rateLimited: boolean; detail: string; retryAfterMs?: number } {
  const remaining = headers.get('x-ratelimit-remaining')?.trim()
  const retryAfterRaw = headers.get('retry-after')?.trim()
  const resetRaw = headers.get('x-ratelimit-reset')?.trim()
  const rateLimited = status === 429 || remaining === '0' || !!retryAfterRaw
  let retryAfterMs: number | undefined
  const parts: string[] = []

  if (retryAfterRaw && /^\d+$/.test(retryAfterRaw)) {
    const seconds = Number(retryAfterRaw)
    if (Number.isSafeInteger(seconds)) {
      retryAfterMs = seconds * 1000
      parts.push(`Retry after ${seconds}s.`)
    }
  }

  const useReset = remaining === '0' || (status === 429 && !remaining && !retryAfterRaw)
  if (useReset && resetRaw && /^\d+$/.test(resetRaw)) {
    const epochSeconds = Number(resetRaw)
    const epochMs = epochSeconds * 1000
    if (Number.isSafeInteger(epochMs)) {
      const waitMs = Math.max(0, epochMs - nowMs())
      if (retryAfterMs === undefined || waitMs > retryAfterMs) retryAfterMs = waitMs
      try {
        parts.push(`Rate limit resets at ${Instant.fromEpochMilliseconds(epochMs).toString()}.`)
      } catch {
        // Ignore out-of-range timestamps when formatting.
      }
    }
  }

  return { rateLimited, detail: parts.join(' '), retryAfterMs }
}

interface CacheEntry {
  url: string
  etag: string
  storedAt: number
  body: unknown
  nextUrl: string | null
}

function cachePath(cacheDir: string, url: string) {
  return path.join(cacheDir, `${digest(url)}.json`)
}

async function readCache(cacheDir: string | undefined, url: string): Promise<CacheEntry | null> {
  if (!cacheDir) return null
  try {
    const entry = await readJson<Partial<CacheEntry>>(cachePath(cacheDir, url))
    if (
      !entry ||
      entry.url !== url ||
      typeof entry.etag !== 'string' ||
      !entry.etag ||
      /[\r\n]/.test(entry.etag) ||
      entry.body === undefined
    ) {
      return null
    }
    return {
      url: entry.url,
      etag: entry.etag,
      storedAt: typeof entry.storedAt === 'number' ? entry.storedAt : 0,
      body: entry.body,
      nextUrl: typeof entry.nextUrl === 'string' ? entry.nextUrl : null,
    }
  } catch {
    return null
  }
}

async function pruneCache(cacheDir: string) {
  const names = (await readdir(cacheDir)).filter((name) => name.endsWith('.json'))
  if (names.length <= MAX_CACHE_ENTRIES) return
  const cutoff = nowMs() - MAX_CACHE_AGE_MS
  const entries = (
    await Promise.all(
      names.map(async (name) => {
        const file = path.join(cacheDir, name)
        try {
          const info = await stat(file)
          return { file, mtimeMs: info.mtimeMs }
        } catch {
          return null
        }
      }),
    )
  ).filter((item): item is { file: string; mtimeMs: number } => item !== null)

  entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
  const excess = entries.length - MAX_CACHE_ENTRIES
  const stale = entries.filter((item, index) => index < excess || item.mtimeMs < cutoff)
  await Promise.all(stale.map((item) => unlink(item.file).catch(() => {})))
}

async function writeCache(cacheDir: string | undefined, entry: CacheEntry) {
  if (!cacheDir) return
  try {
    await mkdir(cacheDir, { recursive: true, mode: 0o700 })
    await writeJson(cachePath(cacheDir, entry.url), entry)
    await pruneCache(cacheDir)
  } catch {
    // Cache persistence is best-effort; never fail verification over cache I/O.
  }
}

interface FetchContext {
  gate: CIGate
  target: string
  signal?: AbortSignal
  cacheDir?: string
  fetchImpl: FetchLike
  token?: string
}

async function fetchPage(
  url: URL,
  ctx: FetchContext,
  runUrl?: string,
): Promise<{ body: unknown; nextUrl: string | null; etag: string | null; fromCache: boolean }> {
  const { gate, target, signal, cacheDir, fetchImpl, token } = ctx
  const short = target.slice(0, 8) || target
  const key = url.toString()
  const cached = await readCache(cacheDir, key)
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'sky-updater',
  }
  if (token) headers.Authorization = `Bearer ${token}`
  if (cached) headers['If-None-Match'] = cached.etag

  let response: Response
  try {
    response = await fetchImpl(url, {
      headers,
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
      redirect: 'error',
    })
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error
    const detail =
      error instanceof Error && /redirect/i.test(error.message)
        ? 'GitHub API redirect refused.'
        : error instanceof Error && error.name === 'TimeoutError'
          ? 'GitHub Actions request timed out.'
          : 'Could not reach GitHub Actions.'
    throw new CIError(
      `Cannot verify CI gate ${gate} for ${short}: ${detail}`,
      { gate, target, runUrl },
      { cause: error },
    )
  }

  if (response.status === 304) {
    if (!cached) {
      throw new CIError(
        `Cannot verify CI gate ${gate} for ${short}: GitHub returned HTTP 304 without a cached response.`,
        { gate, target, runUrl },
      )
    }
    const nextUrl = response.headers.has('link') ? parseNextLink(response.headers.get('link')) : cached.nextUrl
    return { body: cached.body, nextUrl, etag: cached.etag, fromCache: true }
  }

  if (response.status >= 300 && response.status < 400) {
    throw new CIError(
      `Cannot verify CI gate ${gate} for ${short}: GitHub API redirect refused (HTTP ${response.status}).`,
      { gate, target, runUrl },
    )
  }

  if (response.status === 403 || response.status === 429) {
    const limit = parseRateLimit(response.status, response.headers)
    if (limit.rateLimited) {
      const suffix = limit.detail ? ` ${limit.detail}` : ''
      throw new CIError(
        `GitHub Actions rate limit reached while checking CI gate ${gate} for ${short} (HTTP ${response.status}).${suffix} Try again later.`,
        { gate, target, runUrl, retryAfterMs: limit.retryAfterMs },
      )
    }
    throw new CIError(
      `Cannot check GitHub Actions for CI gate ${gate} on ${short} (HTTP ${response.status}). Try again later.`,
      { gate, target, runUrl },
    )
  }

  if (!response.ok) {
    throw new CIError(
      `Cannot check GitHub Actions for CI gate ${gate} on ${short} (HTTP ${response.status}). Try again later.`,
      { gate, target, runUrl },
    )
  }

  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    throw new CIError(
      `Cannot verify CI gate ${gate} for ${short}: GitHub returned invalid JSON.`,
      { gate, target, runUrl },
      { cause: error },
    )
  }

  const nextUrl = parseNextLink(response.headers.get('link'))
  const rawEtag = response.headers.get('etag')?.trim()
  const etag = rawEtag && !/[\r\n]/.test(rawEtag) ? rawEtag : null
  return { body, nextUrl, etag, fromCache: false }
}

async function fetchPaginated<T>(
  initialUrl: URL,
  field: 'workflow_runs' | 'jobs',
  label: string,
  ctx: FetchContext,
  runUrl?: string,
): Promise<T[]> {
  const { gate, target } = ctx
  const short = target.slice(0, 8) || target
  const collected: T[] = []
  const visited = new Set<string>()
  let currentUrl: URL | null = validateApiUrl(initialUrl.toString(), gate, target, runUrl)
  let expectedTotal: number | undefined

  for (let page = 0; page < MAX_PAGES && currentUrl; page++) {
    const key = currentUrl.toString()
    if (visited.has(key)) {
      throw new CIError(`Cannot verify CI gate ${gate} for ${short}: GitHub pagination repeated a ${label} page.`, {
        gate,
        target,
        runUrl,
      })
    }
    visited.add(key)

    const { body, nextUrl, etag, fromCache } = await fetchPage(currentUrl, ctx, runUrl)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new CIError(`Cannot verify CI gate ${gate} for ${short}: GitHub returned malformed ${label}.`, {
        gate,
        target,
        runUrl,
      })
    }
    const record = body as Record<string, unknown>
    const items = record[field]
    if (!Array.isArray(items) || items.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
      throw new CIError(`Cannot verify CI gate ${gate} for ${short}: GitHub returned no ${label}.`, {
        gate,
        target,
        runUrl,
      })
    }
    if (record.total_count !== undefined) {
      if (!isNonNegativeInt(record.total_count)) {
        throw new CIError(`Cannot verify CI gate ${gate} for ${short}: GitHub returned an invalid ${label} count.`, {
          gate,
          target,
          runUrl,
        })
      }
      expectedTotal = expectedTotal === undefined ? record.total_count : Math.max(expectedTotal, record.total_count)
    }

    if (!fromCache && etag) {
      await writeCache(ctx.cacheDir, { url: key, etag, storedAt: nowMs(), body, nextUrl })
    }

    collected.push(...(items as T[]))

    if (nextUrl) {
      if (page + 1 >= MAX_PAGES) {
        throw new CIError(`Cannot verify CI gate ${gate} for ${short}: GitHub ${label} exceeded pagination limit.`, {
          gate,
          target,
          runUrl,
        })
      }
      currentUrl = validateApiUrl(nextUrl, gate, target, runUrl)
    } else {
      currentUrl = null
    }
  }

  if (expectedTotal !== undefined && expectedTotal > collected.length) {
    throw new CIError(
      `Cannot verify CI gate ${gate} for ${short}: GitHub returned incomplete ${label} (${collected.length} of ${expectedTotal}).`,
      { gate, target, runUrl },
    )
  }

  return collected
}

export async function verifyCI(code: string, target: string, options: VerifyCIOptions = {}): Promise<CIResult> {
  const gate = options.gate ?? DEFAULT_CI_GATE
  const short = target.slice(0, 8) || target
  const origin = await gitText(code, 'remote', 'get-url', 'origin')
  if (!isCommit(target) || !TRUSTED_ORIGIN.test(origin)) {
    throw new CIError(
      `Cannot verify CI gate ${gate} for ${short}: Cannot verify the source of this build. Check that origin points to skywrite/sky on GitHub.`,
      { gate, target },
    )
  }

  const ctx: FetchContext = {
    gate,
    target,
    signal: options.signal,
    cacheDir: options.cacheDir,
    fetchImpl: options.fetch ?? fetch,
    token: await resolveToken(options.token),
  }

  const runsUrl = new URL(`${API_BASE}actions/workflows/tests.yml/runs`)
  runsUrl.search = new URLSearchParams({
    head_sha: target,
    branch: 'main',
    event: 'push',
    per_page: PER_PAGE,
  }).toString()

  const runs = await fetchPaginated<WorkflowRun>(runsUrl, 'workflow_runs', 'workflow runs', ctx)
  const matching = runs.filter((run) => run.head_sha === target && run.head_branch === 'main' && run.event === 'push')
  for (const run of matching) {
    if (!isPositiveInt(run.id) || !isPositiveInt(run.run_number) || !isPositiveInt(run.run_attempt)) {
      throw new CIError(
        `Cannot verify CI gate ${gate} for ${short}: GitHub returned an invalid workflow run identifier.`,
        { gate, target, runUrl: validRunUrl(run.html_url) },
      )
    }
  }

  const latest = selectRun(matching, target)
  if (!latest) return resultForGate(null, [], target, gate)

  if (latest.conclusion === 'cancelled' || latest.status === 'queued') {
    return resultForGate(latest, null, target, gate)
  }

  const runUrl = validRunUrl(latest.html_url)
  const jobsUrl = new URL(`${API_BASE}actions/runs/${latest.id}/attempts/${latest.run_attempt}/jobs`)
  jobsUrl.search = new URLSearchParams({ per_page: PER_PAGE }).toString()
  const jobs = await fetchPaginated<WorkflowJob>(jobsUrl, 'jobs', 'workflow jobs', ctx, runUrl)
  return resultForGate(latest, jobs, target, gate)
}
