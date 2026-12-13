import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { outputFile, readTextFile } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import {
  formatTimingsJson,
  mergeTimingFiles,
  mergeTimings,
  parseArtifactIdentity,
  parseTimingsJson,
  runCli,
  selectLatestAttemptFiles,
  validateTimings,
  type TimingsFile,
} from './mergeTimings.ts'

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-merge-timings-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function captureError(fn: () => unknown): string | null {
  try {
    fn()
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

async function captureAsyncError(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn()
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

test('mergeTimings merges disjoint shards into deterministically sorted JSON', () => {
  const merged = mergeTimings(
    [
      {
        source: 'shard-2.json',
        timings: {
          version: 1,
          files: {
            'lib/zeta_test.ts': 42,
            'commands/beta_test.ts': 0,
          },
        },
      },
      {
        source: 'shard-1.json',
        timings: {
          version: 1,
          files: {
            'commands/Alpha_test.ts': 12.5,
            'commands/alpha_test.ts': 7,
          },
        },
      },
    ],
    { expectedShards: 2 },
  )

  assert({
    given: 'two disjoint shards with unsorted keys including zero and fractional durations',
    should: 'merge all entries and sort keys in deterministic code-point order',
    actual: Object.keys(merged.files),
    expected: ['commands/Alpha_test.ts', 'commands/alpha_test.ts', 'commands/beta_test.ts', 'lib/zeta_test.ts'],
  })

  assert({
    given: 'the merged timings object',
    should: 'serialize with 2-space indentation and a trailing newline',
    actual: formatTimingsJson(merged),
    expected:
      '{\n' +
      '  "version": 1,\n' +
      '  "files": {\n' +
      '    "commands/Alpha_test.ts": 12.5,\n' +
      '    "commands/alpha_test.ts": 7,\n' +
      '    "commands/beta_test.ts": 0,\n' +
      '    "lib/zeta_test.ts": 42\n' +
      '  }\n' +
      '}\n',
  })
})

test('parseArtifactIdentity parses flat files and downloaded artifact directories', () => {
  assert({
    given: 'a flat web-browser timing artifact path',
    should: 'extract suite, shard, and attempt',
    actual: parseArtifactIdentity('/tmp/timings-web-browser-shard-8-attempt-2.json'),
    expected: { suite: 'web-browser', shard: 8, attempt: 2 },
  })

  assert({
    given: 'a JSON file nested inside a downloaded artifact directory',
    should: 'fall back to parsing the parent directory name',
    actual: parseArtifactIdentity('/tmp/artifacts/timings-cli-shard-3-attempt-4/output.json'),
    expected: { suite: 'cli', shard: 3, attempt: 4 },
  })

  assert({
    given: 'a plain non-artifact JSON file path',
    should: 'return null',
    actual: parseArtifactIdentity('/tmp/custom/shard-1.json'),
    expected: null,
  })
})

test('mergeTimingFiles selects highest attempt per shard from a GitHub Actions artifact directory', async () => {
  await withTempDir(async (dir) => {
    const artifactsDir = path.join(dir, 'artifacts')

    await outputFile(
      path.join(artifactsDir, 'timings-cli-shard-1-attempt-1', 'timings-cli-shard-1-attempt-1.json'),
      JSON.stringify({ version: 1, files: { 'lib/atlas_test.ts': 15 } }),
    )
    // Failed attempt 1 under --bail produced an empty files map — must be superseded by attempt 2.
    await outputFile(
      path.join(artifactsDir, 'timings-cli-shard-2-attempt-1', 'timings-cli-shard-2-attempt-1.json'),
      JSON.stringify({ version: 1, files: {} }),
    )
    await outputFile(
      path.join(artifactsDir, 'timings-cli-shard-2-attempt-2', 'timings-cli-shard-2-attempt-2.json'),
      JSON.stringify({ version: 1, files: { 'commands/widget_test.ts': 30 } }),
    )
    // Attempt 3 beats attempts 1 and 2 regardless of discovery order.
    await outputFile(
      path.join(artifactsDir, 'timings-cli-shard-3-attempt-1', 'timings-cli-shard-3-attempt-1.json'),
      JSON.stringify({ version: 1, files: { 'lib/old_test.ts': 99 } }),
    )
    await outputFile(
      path.join(artifactsDir, 'timings-cli-shard-3-attempt-3', 'timings-cli-shard-3-attempt-3.json'),
      JSON.stringify({ version: 1, files: { 'lib/survey_test.ts': 8 } }),
    )
    await outputFile(
      path.join(artifactsDir, 'timings-cli-shard-3-attempt-2', 'timings-cli-shard-3-attempt-2.json'),
      JSON.stringify({ version: 1, files: { 'lib/stale_test.ts': 50 } }),
    )
    // Another suite and an unrelated JSON artifact in the same download folder.
    await outputFile(
      path.join(artifactsDir, 'timings-web-browser-shard-1-attempt-1', 'timings-web-browser-shard-1-attempt-1.json'),
      JSON.stringify({ version: 1, files: { 'service/handler/home-e2e_test.ts': 1200 } }),
    )
    await outputFile(path.join(artifactsDir, 'other-artifact', 'summary.json'), JSON.stringify({ unrelated: true }))

    const { timings, selected } = await mergeTimingFiles([artifactsDir], { suite: 'cli', expectedShards: 3 })

    assert({
      given: 'an artifact directory with multiple attempts, another suite, and unrelated JSON files',
      should: 'select the highest attempt for each shard of the requested suite',
      actual: selected.map((item) => item.identity),
      expected: [
        { suite: 'cli', shard: 1, attempt: 1 },
        { suite: 'cli', shard: 2, attempt: 2 },
        { suite: 'cli', shard: 3, attempt: 3 },
      ],
    })

    assert({
      given: 'the selected latest attempts',
      should: 'merge only the winning attempts in sorted key order',
      actual: timings,
      expected: {
        version: 1,
        files: {
          'commands/widget_test.ts': 30,
          'lib/atlas_test.ts': 15,
          'lib/survey_test.ts': 8,
        },
      },
    })

    const multiSuiteError = await captureAsyncError(() => mergeTimingFiles([artifactsDir]))
    assert({
      given: 'an artifact directory containing multiple suites without --suite',
      should: 'reject the ambiguous merge and name the suites',
      actual:
        multiSuiteError !== null &&
        multiSuiteError.includes('Multiple suites found') &&
        multiSuiteError.includes('cli') &&
        multiSuiteError.includes('web-browser'),
      expected: true,
    })
  })
})

test('mergeTimingFiles supports direct JSON file paths', async () => {
  await withTempDir(async (dir) => {
    const fileA = path.join(dir, 'part-b.json')
    const fileB = path.join(dir, 'part-a.json')
    await outputFile(fileA, JSON.stringify({ version: 1, files: { 'b_test.ts': 5 } }))
    await outputFile(fileB, JSON.stringify({ version: 1, files: { 'a_test.ts': 10 } }))

    const { timings } = await mergeTimingFiles([fileA, fileB], { expectedShards: 2 })
    assert({
      given: 'explicit non-artifact JSON file paths',
      should: 'merge and sort their timings',
      actual: timings,
      expected: { version: 1, files: { 'a_test.ts': 10, 'b_test.ts': 5 } },
    })
  })
})

test('mergeTimings rejects overlapping file keys across shards', () => {
  const err = captureError(() =>
    mergeTimings([
      { source: 'shard-1.json', timings: { version: 1, files: { 'a_test.ts': 10, 'shared_test.ts': 4 } } },
      { source: 'shard-2.json', timings: { version: 1, files: { 'b_test.ts': 20, 'shared_test.ts': 6 } } },
    ]),
  )

  assert({
    given: 'two shards containing the same test file key',
    should: 'throw an error naming the overlapping file and both shard sources',
    actual:
      err !== null && err.includes('shared_test.ts') && err.includes('shard-1.json') && err.includes('shard-2.json'),
    expected: true,
  })
})

test('mergeTimings rejects empty shard maps', () => {
  const err = captureError(() =>
    mergeTimings([
      { source: 'shard-1.json', timings: { version: 1, files: { 'a_test.ts': 10 } } },
      { source: 'shard-2.json', timings: { version: 1, files: {} } },
    ]),
  )

  assert({
    given: 'a shard with an empty files map (e.g. from --bail failure)',
    should: 'refuse to merge and identify the empty shard',
    actual: err !== null && err.includes('shard-2.json') && err.includes('empty'),
    expected: true,
  })
})

test('mergeTimings and selectLatestAttemptFiles reject wrong shard counts, gaps, and duplicates', () => {
  const wrongCountErr = captureError(() =>
    mergeTimings([{ source: 'shard-1.json', timings: { version: 1, files: { 'a_test.ts': 1 } } }], {
      expectedShards: 4,
    }),
  )
  assert({
    given: '1 shard when 4 are expected',
    should: 'reject the mismatched shard count',
    actual: wrongCountErr !== null && wrongCountErr.includes('Expected 4 shard(s), got 1'),
    expected: true,
  })

  const emptyInputErr = captureError(() => mergeTimings([]))
  assert({
    given: 'zero shards',
    should: 'reject empty input',
    actual: emptyInputErr !== null && emptyInputErr.includes('At least one shard'),
    expected: true,
  })

  const gapErr = captureError(() =>
    selectLatestAttemptFiles(['/tmp/timings-cli-shard-1-attempt-1.json', '/tmp/timings-cli-shard-3-attempt-1.json']),
  )
  assert({
    given: 'artifact files with a missing middle shard (1 and 3 without 2)',
    should: 'reject the gap and name shard 2',
    actual: gapErr !== null && gapErr.includes('Missing shard(s) 2'),
    expected: true,
  })

  const missingTailErr = captureError(() =>
    selectLatestAttemptFiles(['/tmp/timings-cli-shard-1-attempt-1.json', '/tmp/timings-cli-shard-2-attempt-1.json'], {
      suite: 'cli',
      expectedShards: 4,
    }),
  )
  assert({
    given: 'shards 1..2 when 4 are expected',
    should: 'name missing shards 3 and 4',
    actual: missingTailErr !== null && missingTailErr.includes('Missing shard(s) 3, 4'),
    expected: true,
  })

  const outOfRangeErr = captureError(() =>
    selectLatestAttemptFiles(
      [
        '/tmp/timings-cli-shard-1-attempt-1.json',
        '/tmp/timings-cli-shard-2-attempt-1.json',
        '/tmp/timings-cli-shard-5-attempt-1.json',
      ],
      { suite: 'cli', expectedShards: 4 },
    ),
  )
  assert({
    given: 'shard 5 when expectedShards is 4',
    should: 'reject out-of-range shard number',
    actual: outOfRangeErr !== null && outOfRangeErr.includes('Unexpected shard number(s) 5'),
    expected: true,
  })

  const duplicateAttemptErr = captureError(() =>
    selectLatestAttemptFiles([
      '/tmp/a/timings-cli-shard-1-attempt-2.json',
      '/tmp/b/timings-cli-shard-1-attempt-2.json',
    ]),
  )
  assert({
    given: 'two distinct paths claiming the same suite, shard, and attempt',
    should: 'reject the ambiguous duplicate artifact',
    actual: duplicateAttemptErr !== null && duplicateAttemptErr.includes('Duplicate artifact'),
    expected: true,
  })
})

test('parseTimingsJson and validateTimings reject malformed JSON, bad versions, and invalid durations', () => {
  const malformedErr = captureError(() => parseTimingsJson('{broken', 'bad.json'))
  assert({
    given: 'malformed JSON text',
    should: 'report invalid JSON with the source name',
    actual: malformedErr !== null && malformedErr.includes('Invalid JSON') && malformedErr.includes('bad.json'),
    expected: true,
  })

  const wrongVersionErr = captureError(() => parseTimingsJson(JSON.stringify({ version: 2, files: { a: 1 } }), 'v2'))
  assert({
    given: 'version 2 instead of 1',
    should: 'reject unsupported version',
    actual: wrongVersionErr !== null && wrongVersionErr.includes('Unsupported timings version'),
    expected: true,
  })

  const stringVersionErr = captureError(() => parseTimingsJson(JSON.stringify({ version: '1', files: { a: 1 } }), 's'))
  assert({
    given: 'string version "1"',
    should: 'reject non-numeric version',
    actual: stringVersionErr !== null && stringVersionErr.includes('Unsupported timings version'),
    expected: true,
  })

  const arrayFilesErr = captureError(() => parseTimingsJson(JSON.stringify({ version: 1, files: [] }), 'arr.json'))
  assert({
    given: 'an array for files',
    should: 'reject non-object files map',
    actual: arrayFilesErr !== null && arrayFilesErr.includes('"files" must be an object'),
    expected: true,
  })

  const negativeErr = captureError(() => validateTimings({ version: 1, files: { 'a_test.ts': -5 } }, 'neg.json'))
  assert({
    given: 'a negative duration',
    should: 'reject negative duration',
    actual: negativeErr !== null && negativeErr.includes('finite non-negative number'),
    expected: true,
  })

  const nanErr = captureError(() => validateTimings({ version: 1, files: { 'a_test.ts': Number.NaN } }, 'nan.json'))
  assert({
    given: 'a NaN duration',
    should: 'reject non-finite duration',
    actual: nanErr !== null && nanErr.includes('finite non-negative number'),
    expected: true,
  })

  const infErr = captureError(() =>
    validateTimings({ version: 1, files: { 'a_test.ts': Number.POSITIVE_INFINITY } }, 'inf.json'),
  )
  assert({
    given: 'an Infinity duration',
    should: 'reject infinite duration',
    actual: infErr !== null && infErr.includes('finite non-negative number'),
    expected: true,
  })

  const nonNumberErr = captureError(() =>
    validateTimings({ version: 1, files: { 'a_test.ts': '12' } as unknown as TimingsFile['files'] }, 'str.json'),
  )
  assert({
    given: 'a string duration',
    should: 'reject non-number duration',
    actual: nonNumberErr !== null && nonNumberErr.includes('finite non-negative number'),
    expected: true,
  })
})

test('runCli writes sorted JSON to --out, prints JSON to stdout without --out, and validates flags', async () => {
  await withTempDir(async (dir) => {
    const f1 = path.join(dir, 'timings-cli-shard-1-attempt-1.json')
    const f2 = path.join(dir, 'timings-cli-shard-2-attempt-1.json')
    const outPath = path.join(dir, 'nested', 'cli.json')
    await outputFile(f1, JSON.stringify({ version: 1, files: { 'z_test.ts': 3 } }))
    await outputFile(f2, JSON.stringify({ version: 1, files: { 'a_test.ts': 9 } }))

    const stdoutResult = await runCli(['--expected-shards', '2', dir])
    assert({
      given: 'CLI invocation without --out',
      should: 'return formatted merged JSON directly',
      actual: stdoutResult.output,
      expected: '{\n  "version": 1,\n  "files": {\n    "a_test.ts": 9,\n    "z_test.ts": 3\n  }\n}\n',
    })

    const fileResult = await runCli(['--suite', 'cli', '--expected-shards', '2', '--out', outPath, dir])
    assert({
      given: 'CLI invocation with --out',
      should: 'write formatted JSON to the target path and report a concise summary',
      actual: [await readTextFile(outPath), fileResult.output.includes('Merged 2 shard(s) (2 files)')],
      expected: ['{\n  "version": 1,\n  "files": {\n    "a_test.ts": 9,\n    "z_test.ts": 3\n  }\n}\n', true],
    })

    const helpResult = await runCli(['--help'])
    assert({
      given: '--help flag',
      should: 'return usage instructions',
      actual: helpResult.help === true && helpResult.output.includes('Usage:'),
      expected: true,
    })

    const badFlagErr = await captureAsyncError(() => runCli(['--expected-shards', '0', dir]))
    assert({
      given: '--expected-shards 0',
      should: 'reject non-positive shard count',
      actual: badFlagErr !== null && badFlagErr.includes('Invalid --expected-shards'),
      expected: true,
    })
  })
})
