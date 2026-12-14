import { mkdtemp, readFile, symlink } from 'node:fs/promises'
import * as path from 'node:path'
import { assert, test } from '#test'
import { discover, pinned } from './discovery.ts'
import { manual, production } from './engine.ts'
import { advance, fixture, note, problem, source } from './fixtures.ts'
import { gitText } from './git.ts'
import { fingerprint, scan } from './notebook.ts'
import { review, type Assessment, type Proposal, type Reviewer } from './review.ts'
import { checkpoint, recordCheckpoint } from './state.ts'
import { transform } from './transform.ts'

const move: Proposal = { kind: 'move', within: '', from: 'streaks', to: 'routines', evidence: 'src/records.ts' }
const assessment: Assessment = {
  complete: true,
  summary: 'Review',
  dependencies: [],
  compatibility: [],
  verification: ['Read every record.'],
  decisions: [],
  changes: [move],
}
const finding = { complete: true, summary: 'Records moved.', readers: ['src/records.ts'], concerns: [] }

test('Review reads every skipped change and rehearses against a notebook copy', async () => {
  await fixture(async ({ base, install, origin }) => {
    const { notebook, code, home } = install
    const second = await advance(origin, source('habits'), 'Middle revision', base)
    const target = await advance(origin, source('routines'), 'Latest revision', second)
    await recordCheckpoint(install, base)
    await note(notebook, 'streaks/Atlas.md', '---\ncount: 5\n---\nPrivate journal text')
    const link =
      '---\nrel: [streaks/Atlas, { ref: streaks/Atlas.md, reason: Tracks the launch }]\n---\n[read](streaks/Atlas.md#today)\n[visit]: ./streaks/Atlas.md\n[[streaks/Atlas]]\n`[code](streaks/Atlas.md)`'
    await note(notebook, 'index.md', link)
    const original = fingerprint(await scan(notebook))
    const copy = await mkdtemp(path.join(home, 'copy-'))
    const files = await scan(notebook, copy)
    const prompts: string[] = []
    const reviewer: Reviewer = async (stage, prompt) => {
      prompts.push(prompt)
      return stage === 'inspect' ? finding : assessment
    }
    const result = await review(code, pinned(await discover(install)), copy, files, reviewer)
    const edits = await transform(copy, files, result.assessment.changes)
    assert({
      given: 'two releases since a notebook was last verified, with no migration notes or manifests',
      should:
        'inspect both messages and endpoint readers, keep record text private, and move directly to the final layout',
      actual: [
        result.commits,
        prompts[0].includes('Middle revision'),
        prompts[0].includes('Latest revision'),
        prompts[1].includes('Original src/records.ts'),
        prompts[1].includes('Candidate src/records.ts'),
        prompts.some((input) => input.includes('Private journal text') || input.includes('Atlas')),
        result.inventory.folders,
        edits.map((edit) => edit.to),
        await readFile(path.join(copy, 'index.md'), 'utf8'),
        fingerprint(await scan(notebook)),
        await checkpoint(install),
        (await discover(install)).target,
      ],
      expected: [
        2,
        true,
        true,
        true,
        true,
        false,
        { streaks: 1 },
        ['index.md', 'routines/Atlas.md'],
        link.replaceAll('streaks/Atlas', 'routines/Atlas').replace('`[code](routines/', '`[code](streaks/'),
        original,
        base,
        target,
      ],
    })
  })
})

test('Long reviews keep each changed file with its path, including continuation pages', async () => {
  await fixture(async ({ install, origin, base }) => {
    const files = {
      ...source('streaks'),
      'src/first.ts': '// First entry\n'.repeat(1500),
      'src/next.ts': '// Second entry\n'.repeat(1500),
      'src/long.ts': '// Longer entry\n'.repeat(5000),
    }
    await advance(origin, files, 'Read all three files', base)
    await recordCheckpoint(install, base)
    const prompts: string[] = []
    const result = await review(
      install.code,
      pinned(await discover(install)),
      install.notebook,
      [],
      async (stage, input) => {
        if (stage === 'decide') return { ...assessment, changes: [] }
        prompts.push(input)
        return { ...finding, readers: [] }
      },
    )
    const all = prompts.join('\n')
    assert({
      given: 'a multi-file diff and one reader too large for a single request',
      should: 'deliver every changed line once and identify the file on each page',
      actual: [
        result.commits,
        prompts.filter((p) => p.includes('First entry')).length,
        prompts.filter((p) => p.includes('Second entry')).length,
        prompts.filter((p) => p.includes('Longer entry')).length > 1,
        prompts.every((p) => !p.includes('Longer entry') || p.includes('src/long.ts')),
        all.split('First entry').length - 1,
        all.split('Second entry').length - 1,
        all.split('Longer entry').length - 1,
      ],
      expected: [1, 1, 1, true, true, 1500, 1500, 5000],
    })
  })
})

test('A review of large readers carries the actual source edit into its final decision', async () => {
  const longReader = (folder: string) => ({
    'src/records.ts': source(folder)['src/records.ts'] + '// unchanged helper\n'.repeat(2000),
  })
  await fixture(async ({ install, origin, base }) => {
    const { code, notebook } = install
    await advance(
      origin,
      { ...longReader('routines'), 'src/example_test.ts': 'const sample = "Atlas"' },
      'Move records',
      base,
    )
    await recordCheckpoint(install, base)
    await note(notebook, 'streaks/Atlas.md', '# Atlas\nPrivate journal text')
    let decision = ''
    const result = await review(
      code,
      pinned(await discover(install)),
      notebook,
      await scan(notebook),
      async (stage, input) => {
        if (stage === 'inspect') return { ...finding, concerns: ['Check whether a file change is needed.'] }
        decision = input
        return assessment
      },
    )
    assert({
      given: 'the old and new implementations together exceed the size of a single model request',
      should: 'supply direct source evidence and structural counts without exposing personal data',
      actual: [
        decision.includes("-const dir = 'streaks'"),
        decision.includes("+const dir = 'routines'"),
        decision.includes('"folders":{"streaks":1}'),
        decision.includes('Atlas') || decision.includes('Private journal text'),
        result.inventory.headings,
        result.assessment.decisions,
      ],
      expected: [true, true, true, false, {}, []],
    })
  }, longReader('streaks'))
})

test('An existing notebook needs a complete baseline review even at the current build', async () => {
  await fixture(async ({ install }) => {
    const { notebook, code, home } = install
    await note(notebook, 'streaks/Atlas.md', 'Sample')
    const copy = await mkdtemp(path.join(home, 'copy-'))
    const files = await scan(notebook, copy)
    const range = pinned(await discover(install))
    const failed = await problem(
      review(code, range, copy, files, async () => {
        throw new Error('Model offline')
      }),
    )
    const incomplete = await problem(review(code, range, copy, files, async () => ({ ...finding, complete: false })))
    const baseline = await review(code, range, copy, files, async (stage) =>
      stage === 'inspect' ? finding : { ...assessment, changes: [] },
    )
    assert({
      given: 'an existing notebook without a recorded version',
      should: 'inspect the data and never stamp an unverified or dry-run result',
      actual: [
        failed.includes('Model offline'),
        incomplete.includes('incomplete'),
        baseline.inventory.documents,
        await checkpoint(install),
      ],
      expected: [true, true, 1, null],
    })
  })
})

test('First adoption can include a known prior build without claiming it was verified', async () => {
  await fixture(async ({ install, base, origin }) => {
    await note(install.notebook, 'streaks/Atlas.md', 'One record')
    await advance(origin, source('routines'), 'New build', base)
    const target = (await discover(install)).target!
    await gitText(install.code, 'merge', '--ff-only', target)
    const plan = await manual(
      install,
      { action: 'plan', from: base },
      { ...production, model: async (stage) => (stage === 'inspect' ? finding : assessment) },
    )
    const first = await checkpoint(install)
    await recordCheckpoint(install, target)
    const error = await problem(manual(install, { action: 'plan', from: base }))
    assert({
      given: 'a Git upgrade predating the first checkpoint',
      should: 'inspect the missing history, leave the baseline unverified and refuse to override a later checkpoint',
      actual: [plan?.commits, plan?.edits[0]?.to, first, error.includes('--from')],
      expected: [1, 'routines/Atlas.md', null, true],
    })
  })
})

test('A rehearsal rejects ambiguous moves, special files and field collisions', async () => {
  await fixture(async ({ install }) => {
    const root = install.notebook
    await note(root, 'streaks/Atlas.md', '---\nold: one\nnew: two\n---\n# Heading\n')
    await note(root, 'routines/Atlas.md', 'other')
    const files = await scan(root)
    const failures: string[] = []
    for (const rule of [move, { ...move, to: '../out' }, { ...move, kind: 'key' as const, from: 'old', to: 'new' }]) {
      failures.push(await problem(transform(root, files, [rule])))
    }
    await symlink(install.home, path.join(root, 'outside'))
    failures.push(await problem(scan(root)))
    assert({
      given: 'a collision, an escape path, two matching fields and a link outside the tree',
      should: 'reject all four',
      actual: failures.map(Boolean),
      expected: [true, true, true, true],
    })
  })
})

test('A source change cannot silently pass as a no-op when its original folder exists', async () => {
  await fixture(async ({ install, origin, base }) => {
    const { notebook, code } = install
    const empty = await review(code, pinned(await discover(install)), notebook, [], async () => {
      throw new Error('No model is necessary to recognize an empty, current notebook.')
    })
    await recordCheckpoint(install, base)
    await advance(origin, source('routines'), 'Update', base)
    await note(notebook, 'streaks/Atlas.md', 'A record')
    const files = await scan(notebook)
    const range = pinned(await discover(install))
    const check = (changes: Proposal[]) =>
      review(code, range, notebook, files, async (stage) =>
        stage === 'inspect' ? { ...finding, readers: [] } : { ...assessment, changes },
      )
    const missed = await check([])
    const repeated = await check([move, { ...move, within: move.from }])
    const invented = await check([{ ...move, to: 'routine' }])
    const unrelated = await check([move, { ...move, from: 'read', to: 'write' }])
    assert({
      given: 'an empty baseline, a missed rename, duplicates and an unsupported destination',
      should: 'verify the empty start, force reader inspection, merge equivalent evidence and block guesses',
      actual: [
        empty.assessment.changes,
        missed.inspected,
        missed.assessment.decisions.length,
        repeated.assessment.changes,
        invented.assessment.decisions.some((item) => item.includes('inspected source')),
        unrelated.assessment.decisions.some((item) => item.includes('read → write')),
        await checkpoint(install),
      ],
      expected: [[], ['src/records.ts'], 1, [move], true, true, base],
    })
  })
})

test('A no-op cannot silently skip changes at YAML and Markdown storage call sites', async () => {
  const fields = (key: string, section: string) => ({
    'src/records.ts': [
      `export const read = doc => doc.yaml.${key}`,
      `export const save = (doc, value) => doc.yaml['${key}'] = value`,
      `export const lines = doc => doc.getSection('${section}')`,
    ].join('\n'),
  })
  await fixture(
    async ({ install, origin, base }) => {
      const { notebook, code } = install
      await recordCheckpoint(install, base)
      await note(notebook, 'Atlas.md', '---\nscore: 42\n---\n## Daily score\n\nKeep these words.\n')
      await advance(origin, fields('points', 'Daily points'), 'Update', base)
      const range = pinned(await discover(install))
      const files = await scan(notebook)
      const check = (changes: Proposal[]) =>
        review(code, range, notebook, files, async (stage) =>
          stage === 'inspect' ? { ...finding, readers: [] } : { ...assessment, changes },
        )
      const key: Proposal = { ...move, kind: 'key', from: 'score', to: 'points' }
      const heading: Proposal = { ...move, kind: 'heading', from: 'Daily score', to: 'Daily points' }
      const missed = await check([])
      const partial = await check([key])
      const complete = await check([key, heading])
      assert({
        given: 'the same key changes in two places and the section reader also changed',
        should: 'inspect the source and block just the missing proposals without generating edits from the diff',
        actual: [
          missed.inspected,
          missed.assessment.changes,
          missed.assessment.decisions.length,
          partial.assessment.decisions.length,
          complete.assessment.decisions,
        ],
        expected: [['src/records.ts'], [], 2, 1, []],
      })
    },
    fields('score', 'Daily score'),
  )
})

test('Rehearsal finds inbound links to renamed headings and ambiguous references', async () => {
  await fixture(async ({ install }) => {
    const book = install.notebook
    const rule: Proposal = { ...move, kind: 'heading', within: 'streaks', from: 'Daily score', to: 'Daily points' }
    await note(book, 'streaks/Atlas.md', '## Daily score\n')
    const reasons: string[] = []
    for (const ref of [
      '[summary](streaks/Atlas.md#daily-score)',
      '[[streaks/Atlas#Daily score]]',
      '[detail]: streaks/Atlas.md#Daily%20score',
    ]) {
      await note(book, 'index.md', ref)
      reasons.push(await problem(transform(book, await scan(book), [rule])))
    }
    await note(book, 'index.md', '[directory](streaks/)')
    const unresolved = await problem(transform(book, await scan(book), [move]))
    await note(book, 'index.md', '`[copy](streaks/Atlas.md#daily-score)`\n[other](https://example.com/#daily-score)')
    await note(book, 'streaks/Atlas.md', '## Daily score\n## DAILY-POINTS\n')
    const duplicate = await problem(transform(book, await scan(book), [rule]))
    await note(book, 'streaks/Atlas.md', '## Daily score\n')
    const edits = await transform(book, await scan(book), [rule])
    assert({
      given: 'inbound Markdown and wiki fragments, a directory link, a colliding anchor and a code example',
      should: 'block ambiguous changes and leave code and external links alone',
      actual: [
        reasons.every((why) => why.includes('heading link')),
        unresolved.includes('unresolved'),
        duplicate.includes('Ambiguous heading'),
        edits.map((e) => e.to),
      ],
      expected: [true, true, true, ['streaks/Atlas.md']],
    })
  })
})

test('A structural rename keeps Markdown, comments and unrelated documents byte-for-byte', async () => {
  await fixture(async ({ install }) => {
    const root = install.notebook
    const text = '---\nscore: 42 # keep\n---\n## Daily score\n\nscore: 0\n```\n## Daily score\n```\n'
    await note(root, 'records/Atlas.md', text)
    await note(root, 'unrelated.md', text)
    const files = await scan(root)
    const key: Proposal = { ...move, kind: 'key', within: 'records', from: 'score', to: 'points' }
    const heading: Proposal = { ...key, kind: 'heading', from: 'Daily score', to: 'Daily points' }
    const overlap = await problem(transform(root, files, [key, { ...key, from: 'points', to: 'total' }]))
    const edits = await transform(root, files, [key, heading])
    assert({
      given: 'an overlapping rename and a pair of scoped changes',
      should: 'reject chaining and rewrite only the intended field and heading',
      actual: [
        overlap.includes('Overlapping'),
        edits.map((item) => item.from),
        await readFile(path.join(root, 'records/Atlas.md'), 'utf8'),
        await readFile(path.join(root, 'unrelated.md'), 'utf8'),
      ],
      expected: [
        true,
        ['records/Atlas.md'],
        text.replace('score:', 'points:').replace('Daily score', 'Daily points'),
        text,
      ],
    })
  })
})
