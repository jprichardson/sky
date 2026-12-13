/**
 * Deterministic merge helper for Bun `--timings` shard JSON files.
 *
 * After a green sharded CI run, download the timing artifacts and merge each suite into
 * `.github/test-timings/<suite>.json` so future runs balance shards by runtime.
 *
 * Usage (from `src/`):
 *   bun run test/mergeTimings.ts --suite cli --expected-shards 4 \
 *     --out ../.github/test-timings/cli.json /path/to/downloaded-artifacts
 *
 *   bun run test/mergeTimings.ts --expected-shards 4 \
 *     --out ../.github/test-timings/cli.json shard-1.json shard-2.json shard-3.json shard-4.json
 */

import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { outputFile, readTextFile, walk } from '#shared/fs/mod.ts'
import { exit } from '#shared/sys/mod.ts'

export interface TimingsFile {
  version: 1
  files: Record<string, number>
}

export interface NamedShardTimings {
  source: string
  timings: TimingsFile
}

export interface MergeTimingsOptions {
  expectedShards?: number
}

export interface ArtifactIdentity {
  suite: string
  shard: number
  attempt: number
}

export interface DiscoverTimingsOptions {
  suite?: string
  expectedShards?: number
}

export interface SelectShardFilesOptions extends DiscoverTimingsOptions {
  ignoreUnmatched?: boolean
}

export interface SelectedShardFile {
  path: string
  identity?: ArtifactIdentity
}

const ARTIFACT_FILE_RE = /^timings-([a-z0-9-]+)-shard-([1-9]\d*)-attempt-([1-9]\d*)\.json$/
const ARTIFACT_DIR_RE = /^timings-([a-z0-9-]+)-shard-([1-9]\d*)-attempt-([1-9]\d*)$/
const POSITIVE_INT_RE = /^[1-9]\d*$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function assertExpectedShards(expectedShards: number | undefined): void {
  if (expectedShards === undefined) return
  if (!Number.isInteger(expectedShards) || expectedShards < 1) {
    throw new Error(`expectedShards must be a positive integer, got ${String(expectedShards)}`)
  }
}

function matchIdentity(pattern: RegExp, input: string): ArtifactIdentity | null {
  const match = pattern.exec(input)
  if (!match) return null

  const suite = match[1]!
  const shard = Number(match[2]!)
  const attempt = Number(match[3]!)
  if (!Number.isSafeInteger(shard) || !Number.isSafeInteger(attempt)) return null

  return { suite, shard, attempt }
}

/**
 * Extracts `(suite, shard, attempt)` from a downloaded GitHub Actions timing artifact path.
 * Supports both flat files (`timings-<suite>-shard-<n>-attempt-<a>.json`) and
 * `gh run download` subdirectories (`timings-<suite>-shard-<n>-attempt-<a>/<file>.json`).
 */
export function parseArtifactIdentity(filePath: string): ArtifactIdentity | null {
  const fileName = path.basename(filePath)
  const fromFile = matchIdentity(ARTIFACT_FILE_RE, fileName)
  if (fromFile) return fromFile

  const parentDir = path.basename(path.dirname(filePath))
  return matchIdentity(ARTIFACT_DIR_RE, parentDir)
}

/** Validates a parsed Bun `--timings` payload (`version === 1`, finite non-negative durations). */
export function validateTimings(value: unknown, source: string): TimingsFile {
  if (!isPlainObject(value)) {
    throw new Error(`Invalid timings payload in "${source}": expected a JSON object`)
  }

  if (value.version !== 1) {
    throw new Error(`Unsupported timings version in "${source}": expected 1, got ${JSON.stringify(value.version)}`)
  }

  if (!isPlainObject(value.files)) {
    throw new Error(`Invalid timings payload in "${source}": "files" must be an object`)
  }

  const files: Record<string, number> = {}
  for (const [file, duration] of Object.entries(value.files)) {
    if (file.length === 0) {
      throw new Error(`Invalid timings payload in "${source}": test file key must be non-empty`)
    }
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) {
      throw new Error(
        `Invalid duration for "${file}" in "${source}": expected finite non-negative number, got ${String(duration)}`,
      )
    }
    Object.defineProperty(files, file, {
      value: duration,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  return { version: 1, files }
}

/** Parses and validates a raw Bun `--timings` JSON string. */
export function parseTimingsJson(raw: string, source: string): TimingsFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Invalid JSON in "${source}": ${detail}`)
  }
  return validateTimings(parsed, source)
}

/**
 * Merges disjoint shard timing maps into a single deterministically sorted `TimingsFile`.
 * Rejects empty shard maps (guarding against partial `--bail` outputs on failed shards),
 * duplicate/overlapping file keys across shards, and mismatched shard counts.
 */
export function mergeTimings(shards: readonly NamedShardTimings[], options: MergeTimingsOptions = {}): TimingsFile {
  assertExpectedShards(options.expectedShards)

  if (shards.length === 0) {
    throw new Error('At least one shard timings input is required')
  }

  if (options.expectedShards !== undefined && shards.length !== options.expectedShards) {
    throw new Error(`Expected ${options.expectedShards} shard(s), got ${shards.length}`)
  }

  const seen = new Map<string, { duration: number; source: string }>()

  for (const shard of shards) {
    const validated = validateTimings(shard.timings, shard.source)
    const entries = Object.entries(validated.files)

    if (entries.length === 0) {
      throw new Error(`Shard "${shard.source}" has an empty "files" map (refusing to merge partial or --bail output)`)
    }

    for (const [file, duration] of entries) {
      const existing = seen.get(file)
      if (existing) {
        throw new Error(`Overlapping test file "${file}" found in both "${existing.source}" and "${shard.source}"`)
      }
      seen.set(file, { duration, source: shard.source })
    }
  }

  const sortedKeys = [...seen.keys()].sort(compareCodePoints)
  const files: Record<string, number> = {}
  for (const key of sortedKeys) {
    Object.defineProperty(files, key, {
      value: seen.get(key)!.duration,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  return { version: 1, files }
}

/** Serializes a `TimingsFile` as deterministic, `oxfmt`-compatible JSON with a trailing newline. */
export function formatTimingsJson(timings: TimingsFile): string {
  return `${JSON.stringify(timings, null, 2)}\n`
}

function selectIdentifiedShards(
  identified: readonly { path: string; identity: ArtifactIdentity }[],
  suite: string,
  expectedShards: number | undefined,
): SelectedShardFile[] {
  const byShard = new Map<number, { path: string; identity: ArtifactIdentity }>()

  for (const item of identified) {
    const existing = byShard.get(item.identity.shard)
    if (!existing) {
      byShard.set(item.identity.shard, item)
      continue
    }
    if (item.identity.attempt === existing.identity.attempt) {
      throw new Error(
        `Duplicate artifact for suite "${suite}" shard ${item.identity.shard} attempt ${item.identity.attempt}: "${existing.path}" and "${item.path}"`,
      )
    }
    if (item.identity.attempt > existing.identity.attempt) {
      byShard.set(item.identity.shard, item)
    }
  }

  const shardNumbers = [...byShard.keys()].sort((a, b) => a - b)
  const maxShard = shardNumbers[shardNumbers.length - 1] ?? 0
  const targetCount = expectedShards ?? maxShard

  if (expectedShards !== undefined) {
    const outOfRange = shardNumbers.filter((n) => n < 1 || n > expectedShards)
    if (outOfRange.length > 0) {
      throw new Error(
        `Unexpected shard number(s) ${outOfRange.join(', ')} for suite "${suite}" (expected 1..${expectedShards})`,
      )
    }
  }

  const missing: number[] = []
  for (let shard = 1; shard <= targetCount; shard++) {
    if (!byShard.has(shard)) missing.push(shard)
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing shard(s) ${missing.join(', ')} for suite "${suite}" (expected 1..${targetCount}, found: ${shardNumbers.join(', ')})`,
    )
  }

  if (expectedShards !== undefined && shardNumbers.length !== expectedShards) {
    throw new Error(`Expected ${expectedShards} shard(s) for suite "${suite}", got ${shardNumbers.length}`)
  }

  return shardNumbers.map((shard) => byShard.get(shard)!)
}

/**
 * Selects one file per shard from candidate timing JSON paths.
 * When artifact names (`timings-<suite>-shard-<n>-attempt-<a>`) are present, picks the highest
 * attempt per shard and verifies shard contiguity (`1..N`).
 */
export function selectLatestAttemptFiles(
  filePaths: readonly string[],
  options: SelectShardFilesOptions = {},
): SelectedShardFile[] {
  assertExpectedShards(options.expectedShards)

  const identified: { path: string; identity: ArtifactIdentity }[] = []
  const unidentified: string[] = []

  for (const filePath of filePaths) {
    const identity = parseArtifactIdentity(filePath)
    if (identity) {
      identified.push({ path: filePath, identity })
    } else {
      unidentified.push(filePath)
    }
  }

  if (options.suite !== undefined) {
    const forSuite = identified.filter((item) => item.identity.suite === options.suite)
    if (forSuite.length === 0) {
      const available = [...new Set(identified.map((item) => item.identity.suite))].sort(compareCodePoints)
      const hint = available.length > 0 ? ` (available suites: ${available.join(', ')})` : ''
      throw new Error(`No timing artifacts found for suite "${options.suite}"${hint}`)
    }
    return selectIdentifiedShards(forSuite, options.suite, options.expectedShards)
  }

  if (identified.length > 0) {
    if (!options.ignoreUnmatched && unidentified.length > 0) {
      throw new Error(
        `Cannot mix timing artifact files with unlabelled files (${unidentified.join(', ')}); pass --suite or uniform inputs`,
      )
    }
    const suites = [...new Set(identified.map((item) => item.identity.suite))].sort(compareCodePoints)
    if (suites.length > 1) {
      throw new Error(`Multiple suites found (${suites.join(', ')}); pass --suite <name> to select one`)
    }
    return selectIdentifiedShards(identified, suites[0]!, options.expectedShards)
  }

  if (unidentified.length === 0) {
    throw new Error('No timing JSON files found')
  }

  if (options.expectedShards !== undefined && unidentified.length !== options.expectedShards) {
    throw new Error(`Expected ${options.expectedShards} shard(s), got ${unidentified.length}`)
  }

  return [...unidentified].sort(compareCodePoints).map((filePath) => ({ path: filePath }))
}

/**
 * Discovers shard timing files from one or more file or directory paths and selects the highest
 * attempt per shard.
 */
export async function discoverTimingFiles(
  inputs: readonly string[],
  options: DiscoverTimingsOptions = {},
): Promise<SelectedShardFile[]> {
  assertExpectedShards(options.expectedShards)

  if (inputs.length === 0) {
    throw new Error('At least one input file or directory is required')
  }

  const candidates: string[] = []
  let sawDirectory = false

  for (const input of inputs) {
    const info = await stat(input)
    if (info.isDirectory()) {
      sawDirectory = true
      for await (const entry of walk(input, { includeDirs: false, exts: ['.json'] })) {
        candidates.push(entry.path)
      }
    } else if (info.isFile()) {
      candidates.push(input)
    } else {
      throw new Error(`Unsupported input path (not a file or directory): "${input}"`)
    }
  }

  return selectLatestAttemptFiles(candidates, {
    ...options,
    ignoreUnmatched: sawDirectory,
  })
}

/** Loads, validates, selects highest attempts, and merges shard timing files from disk. */
export async function mergeTimingFiles(
  inputs: readonly string[],
  options: DiscoverTimingsOptions = {},
): Promise<{ timings: TimingsFile; selected: SelectedShardFile[] }> {
  const selected = await discoverTimingFiles(inputs, options)
  const shards: NamedShardTimings[] = await Promise.all(
    selected.map(async (item) => ({
      source: item.path,
      timings: parseTimingsJson(await readTextFile(item.path), item.path),
    })),
  )
  const timings = mergeTimings(shards, { expectedShards: options.expectedShards })
  return { timings, selected }
}

const USAGE = `Usage: bun run test/mergeTimings.ts [options] <input...>

Merge disjoint Bun --timings shard JSON files into a deterministic baseline.

Inputs:
  One or more JSON files, or a directory of downloaded GitHub Actions artifacts
  named timings-<suite>-shard-<n>-attempt-<a> (picks the highest attempt per shard).

Options:
  -o, --out <path>              Write merged JSON to <path> (defaults to stdout)
  -s, --suite <name>            Filter artifact directory by suite (e.g. cli, web-browser)
  -e, --expected-shards <n>     Require exactly <n> shards (positive integer)
  -h, --help                    Show this help message
`

/** CLI entry point; returns the formatted JSON output (and writes `--out` when provided). */
export async function runCli(argv: readonly string[]): Promise<{ help?: boolean; output: string }> {
  const parsed = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      out: { type: 'string', short: 'o' },
      suite: { type: 'string', short: 's' },
      'expected-shards': { type: 'string', short: 'e' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  if (parsed.values.help) {
    return { help: true, output: USAGE }
  }

  let expectedShards: number | undefined
  if (parsed.values['expected-shards'] !== undefined) {
    const raw = parsed.values['expected-shards']
    if (!POSITIVE_INT_RE.test(raw)) {
      throw new Error(`Invalid --expected-shards value "${raw}": expected a positive integer`)
    }
    expectedShards = Number(raw)
  }

  if (parsed.positionals.length === 0) {
    throw new Error('Missing input files or directory. Run with --help for usage.')
  }

  const { timings, selected } = await mergeTimingFiles(parsed.positionals, {
    suite: parsed.values.suite,
    expectedShards,
  })
  const formatted = formatTimingsJson(timings)

  if (parsed.values.out) {
    await outputFile(parsed.values.out, formatted)
    const fileCount = Object.keys(timings.files).length
    return {
      output: `Merged ${selected.length} shard(s) (${fileCount} files) -> ${parsed.values.out}\n`,
    }
  }

  return { output: formatted }
}

if (import.meta.main) {
  try {
    const result = await runCli(process.argv.slice(2))
    process.stdout.write(result.output)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`mergeTimings: ${message}\n`)
    exit(1)
  }
}
