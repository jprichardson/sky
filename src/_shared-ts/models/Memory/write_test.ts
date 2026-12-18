import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { exists, readTextFile } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { loadMemories } from './mod.ts'
import {
  applyMemoryOps,
  MAX_CREATES_PER_SAVE,
  MAX_OPS_PER_SAVE,
  type MemoryOp,
  memoryRevision,
  memoryRevisions,
  sanitizeSlug,
} from './write.ts'

const TODAY = '2026-03-10'
const WHEN = TODAY + ' 09:30:15'
const SOURCE = 'time/2026/03/09-15/03-10/actions/ai-chats/09-30_Atlas-Launch-Planning.md'

async function tmpMemoryDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'memory-write-'))
}

async function apply(memoryDir: string, ops: MemoryOp[]) {
  return applyMemoryOps({
    memoryDir,
    ops,
    when: WHEN,
    source: SOURCE,
    trashDir: path.join(memoryDir, '.test-trash'),
    expectedRevisions: memoryRevisions(await loadMemories(memoryDir)),
  })
}

const existingFile = (fields: { locked?: boolean; uses?: number } = {}) =>
  [
    '---',
    'created: 2026-01-05',
    'updated: 2026-01-06',
    'kind: glossary',
    'summary: The big deck means the Atlas overview deck',
    'source: hand-seeded',
    'lastConfirmed: 2026-01-07',
    `uses: ${fields.uses ?? 2}`,
    ...(fields.locked ? ['locked: true'] : []),
    '---',
    '',
    'When Jane says "the big deck" she means the Atlas overview deck.',
    '',
  ].join('\n')

test('sanitizeSlug - kebab-cases and bounds model-proposed slugs', () => {
  assert({
    given: 'slugs with case, spaces, punctuation, and emptiness',
    should: 'kebab-case them and reduce garbage to empty',
    actual: [sanitizeSlug('Deck Shorthand!'), sanitizeSlug('--a--b--'), sanitizeSlug('???')],
    expected: ['deck-shorthand', 'a-b', ''],
  })
})

test('applyMemoryOps - create writes a full memory file into an empty store', async () => {
  const dir = await tmpMemoryDir()
  try {
    const outcomes = await apply(dir, [
      {
        op: 'create',
        kind: 'preference',
        slug: 'Metric Units',
        summary: 'Use metric units',
        body: 'Use metric units in answers.',
      },
    ])
    const slug = '2026-03-10_093015_Use-metric-units'
    const content = await readTextFile(path.join(dir, slug + '.md'))
    assert({
      given: 'a create op against an empty store',
      should: 'report the reserved filename and exact revision',
      actual: outcomes,
      expected: [
        {
          op: 'create',
          slug,
          kind: 'preference',
          summary: 'Use metric units',
          outcome: 'applied',
          revision: memoryRevision(content),
        },
      ],
    })
    assert({
      given: 'the written file',
      should: 'carry the full frontmatter and body, loadable by the read side',
      actual: content,
      expected: [
        '---',
        `created: ${TODAY}`,
        `updated: ${TODAY}`,
        'kind: preference',
        'summary: Use metric units',
        `source: ${SOURCE}`,
        `lastConfirmed: ${TODAY}`,
        'uses: 0',
        'basis: unknown',
        'delivery: relevant',
        '---',
        '',
        'Use metric units in answers.',
        '',
      ].join('\n'),
    })
    const loaded = await loadMemories(dir)
    assert({
      given: 'the store re-read through loadMemories',
      should: 'round-trip the new memory',
      actual: { kind: loaded[0].kind, summary: loaded[0].summary, freshness: loaded[0].freshness },
      expected: { kind: 'preference', summary: 'Use metric units', freshness: TODAY },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - a create naming an existing slug cannot replace the original', async () => {
  const dir = await tmpMemoryDir()
  try {
    await writeFile(path.join(dir, 'deck-shorthand.md'), existingFile())
    const outcomes = await apply(dir, [
      {
        op: 'create',
        kind: 'glossary',
        slug: 'deck-shorthand',
        summary: 'Deck shorthand',
        body: 'The big deck now means the Q2 overview deck.',
      },
    ])
    const written = await readTextFile(path.join(dir, 'deck-shorthand.md'))
    assert({
      given: 'a create op whose slug already exists',
      should: 'require a separate revision-checked update and leave the original byte-identical',
      actual: [outcomes[0].outcome, written, (await loadMemories(dir)).length],
      expected: ['skipped', existingFile(), 1],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - confirm bumps lastConfirmed and uses, leaving content and source alone', async () => {
  const dir = await tmpMemoryDir()
  try {
    await writeFile(path.join(dir, 'deck-shorthand.md'), existingFile({ uses: 2 }))
    const outcomes = await apply(dir, [{ op: 'confirm', slug: 'deck-shorthand' }])
    const written = await readTextFile(path.join(dir, 'deck-shorthand.md'))
    assert({
      given: 'a confirm op on an existing memory',
      should: 'bump uses and lastConfirmed, keep created/updated/body, and keep the teaching source',
      actual: {
        outcome: outcomes[0],
        created: written.includes('created: 2026-01-05'),
        updated: written.includes('updated: 2026-01-06'),
        lastConfirmed: written.includes(`lastConfirmed: ${TODAY}`),
        uses: written.includes('uses: 3'),
        body: written.includes('she means the Atlas overview deck'),
        source: written.includes('source: hand-seeded'),
      },
      expected: {
        outcome: {
          op: 'confirm',
          slug: 'deck-shorthand',
          kind: 'glossary',
          summary: 'The big deck means the Atlas overview deck',
          outcome: 'applied',
          uses: 3,
        },
        created: true,
        updated: true,
        lastConfirmed: true,
        uses: true,
        body: true,
        source: true,
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - update rewrites content and moves source to the correcting chat', async () => {
  const dir = await tmpMemoryDir()
  try {
    await writeFile(path.join(dir, 'deck-shorthand.md'), existingFile())
    const outcomes = await apply(dir, [
      { op: 'update', slug: 'deck-shorthand', body: 'The big deck now means the Q2 board deck.' },
    ])
    const written = await readTextFile(path.join(dir, 'deck-shorthand.md'))
    assert({
      given: 'an update op with a new body and no summary',
      should: 'rewrite the body, keep the old summary, and re-source it',
      actual: {
        outcome: outcomes[0].outcome,
        summary: outcomes[0].summary,
        body: written.includes('Q2 board deck'),
        source: written.includes(`source: ${SOURCE}`),
        updated: written.includes(`updated: ${TODAY}`),
      },
      expected: {
        outcome: 'applied',
        summary: 'The big deck means the Atlas overview deck',
        body: true,
        source: true,
        updated: true,
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - delete moves an intact copy to Trash', async () => {
  const dir = await tmpMemoryDir()
  try {
    await writeFile(path.join(dir, 'deck-shorthand.md'), existingFile())
    const outcomes = await apply(dir, [{ op: 'delete', slug: 'deck-shorthand', reason: 'deck retired' }])
    assert({
      given: 'a delete op on an existing memory',
      should: 'remove the file and say why in the gist',
      actual: {
        outcome: outcomes[0].outcome,
        summary: outcomes[0].summary,
        gone: !(await exists(path.join(dir, 'deck-shorthand.md'))),
        recoverable: await readTextFile(path.join(dir, '.test-trash', 'deck-shorthand.md')),
      },
      expected: {
        outcome: 'applied',
        summary: 'The big deck means the Atlas overview deck — deck retired',
        gone: true,
        recoverable: existingFile(),
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - locked memories refuse every mutation', async () => {
  const dir = await tmpMemoryDir()
  try {
    await writeFile(path.join(dir, 'deck-shorthand.md'), existingFile({ locked: true }))
    const before = await readTextFile(path.join(dir, 'deck-shorthand.md'))
    const outcomes = await apply(dir, [
      { op: 'update', slug: 'deck-shorthand', body: 'Rewritten.' },
      { op: 'confirm', slug: 'deck-shorthand' },
      { op: 'delete', slug: 'deck-shorthand', reason: 'stale' },
      { op: 'create', kind: 'glossary', slug: 'deck-shorthand', summary: 'x', body: 'y' },
    ])
    assert({
      given: 'update/confirm/delete/create ops against a locked memory',
      should: 'skip them all and leave the file byte-identical',
      actual: {
        outcomes: outcomes.map((o) => ({ outcome: o.outcome, reason: o.reason })),
        file: await readTextFile(path.join(dir, 'deck-shorthand.md')),
      },
      expected: {
        outcomes: [
          { outcome: 'skipped', reason: 'locked' },
          { outcome: 'skipped', reason: 'locked' },
          { outcome: 'skipped', reason: 'locked' },
          { outcome: 'skipped', reason: 'locked' },
        ],
        file: before,
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - missing targets, invalid slugs, empty bodies, and proposals', async () => {
  const dir = await tmpMemoryDir()
  try {
    const outcomes = await apply(dir, [
      { op: 'confirm', slug: 'never-written' },
      { op: 'update', slug: 'never-written', body: 'x' },
      { op: 'delete', slug: 'never-written', reason: 'x' },
      { op: 'create', kind: 'thread', slug: '???', summary: 'x', body: 'y' },
      { op: 'create', kind: 'thread', slug: 'empty-body', summary: 'x', body: '   ' },
      { op: 'propose', flow: 'decision', gist: 'Atlas launch date is settled' },
    ])
    assert({
      given: 'ops that cannot land plus a proposal',
      should: 'skip the unusable ones with reasons and surface the proposal',
      actual: outcomes.map((o) => ({ op: o.op, outcome: o.outcome, reason: o.reason, summary: o.summary })),
      expected: [
        { op: 'confirm', outcome: 'skipped', reason: 'no such memory', summary: 'never-written' },
        { op: 'update', outcome: 'skipped', reason: 'no such memory', summary: 'never-written' },
        { op: 'delete', outcome: 'skipped', reason: 'no such memory', summary: 'never-written' },
        { op: 'create', outcome: 'skipped', reason: 'invalid slug', summary: 'x' },
        { op: 'create', outcome: 'skipped', reason: 'empty body', summary: 'x' },
        { op: 'propose', outcome: 'applied', reason: undefined, summary: 'Atlas launch date is settled → decision' },
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - ops beyond the per-save cap are skipped visibly', async () => {
  const dir = await tmpMemoryDir()
  try {
    const ops: MemoryOp[] = Array.from({ length: MAX_OPS_PER_SAVE + 2 }, (_, index) => ({
      op: 'confirm' as const,
      slug: 'deck-' + index,
    }))
    for (const op of ops) if (op.op === 'confirm') await writeFile(path.join(dir, op.slug + '.md'), existingFile())
    const outcomes = await apply(dir, ops)
    assert({
      given: `${MAX_OPS_PER_SAVE + 2} ops in one save`,
      should: `apply ${MAX_OPS_PER_SAVE} and skip the rest as capped`,
      actual: {
        applied: outcomes.filter((o) => o.outcome === 'applied').length,
        capped: outcomes.filter((o) => o.reason === 'per-save op cap').length,
      },
      expected: { applied: MAX_OPS_PER_SAVE, capped: 2 },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - maxOps raises the cap for consolidation batches', async () => {
  const dir = await tmpMemoryDir()
  try {
    const ops: MemoryOp[] = Array.from({ length: MAX_OPS_PER_SAVE + 2 }, (_, index) => ({
      op: 'confirm' as const,
      slug: 'deck-' + index,
    }))
    for (const op of ops) if (op.op === 'confirm') await writeFile(path.join(dir, op.slug + '.md'), existingFile())
    const outcomes = await applyMemoryOps({
      memoryDir: dir,
      ops,
      when: WHEN,
      source: SOURCE,
      expectedRevisions: memoryRevisions(await loadMemories(dir)),
      maxOps: 64,
    })
    assert({
      given: 'a batch beyond the save cap with maxOps raised',
      should: 'apply every op',
      actual: outcomes.filter((o) => o.outcome === 'applied').length,
      expected: MAX_OPS_PER_SAVE + 2,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const newFile = (slug: string): MemoryOp => ({
  op: 'create',
  kind: 'thread',
  slug,
  summary: `About ${slug}`,
  body: `${slug} body.`,
})

test('applyMemoryOps - new files beyond the create cap are skipped; updates and confirms are not counted', async () => {
  const dir = await tmpMemoryDir()
  try {
    await writeFile(path.join(dir, 'deck-shorthand.md'), existingFile())
    await writeFile(path.join(dir, 'another.md'), existingFile())
    const ops: MemoryOp[] = [
      ...Array.from({ length: MAX_CREATES_PER_SAVE }, (_, i) => newFile(`new-${i}`)),
      { op: 'update', slug: 'deck-shorthand', body: 'A revised glossary entry.' },
      newFile('one-too-many'),
      { op: 'confirm', slug: 'another' },
    ]
    const outcomes = await apply(dir, ops)
    assert({
      given: `${MAX_CREATES_PER_SAVE} new files, an update, one more new file, and a confirm`,
      should: 'apply the allowance, the update, and the confirm, skipping only the extra new file',
      actual: outcomes.map((o) => `${o.op}:${o.outcome}${o.reason ? `:${o.reason}` : ''}`),
      expected: [
        ...Array.from({ length: MAX_CREATES_PER_SAVE }, () => 'create:applied'),
        'update:applied',
        'create:skipped:per-save create cap',
        'confirm:applied',
      ],
    })
    assert({
      given: 'the store afterwards',
      should: 'hold the allowance plus the pre-existing files and nothing more',
      actual: (await loadMemories(dir)).length,
      expected: MAX_CREATES_PER_SAVE + 2,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - maxCreates raises the new-file allowance', async () => {
  const dir = await tmpMemoryDir()
  try {
    const ops = Array.from({ length: MAX_CREATES_PER_SAVE + 2 }, (_, i) => newFile(`batch-${i}`))
    const outcomes = await applyMemoryOps({
      memoryDir: dir,
      ops,
      when: WHEN,
      source: SOURCE,
      expectedRevisions: {},
      maxCreates: 64,
    })
    assert({
      given: 'more new files than the save allowance with maxCreates raised',
      should: 'apply every create',
      actual: outcomes.filter((o) => o.outcome === 'applied').length,
      expected: MAX_CREATES_PER_SAVE + 2,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('loadMemories - reading existing notes never edits them or guesses their origin', async () => {
  const dir = await tmpMemoryDir()
  try {
    const file = path.join(dir, 'legacy-note.md')
    const raw = existingFile({ uses: 200, locked: true })
    await writeFile(file, raw)
    const [entry] = await loadMemories(dir)
    assert({
      given: 'a locked, frequently used note with legacy frontmatter',
      should: 'read provenance, dates and the exact revision without inferring a basis or assigning a pin',
      actual: [
        entry.slug,
        entry.created,
        entry.updated,
        entry.lastConfirmed,
        entry.source,
        entry.uses,
        entry.basis,
        entry.delivery,
        entry.locked,
        entry.pinned,
        entry.revision,
        await readTextFile(file),
      ],
      expected: [
        'legacy-note',
        '2026-01-05',
        '2026-01-06',
        '2026-01-07',
        'hand-seeded',
        200,
        'unknown',
        'relevant',
        true,
        undefined,
        memoryRevision(raw),
        raw,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - confirmations and corrections preserve the original scope and user metadata', async () => {
  const dir = await tmpMemoryDir()
  try {
    const slug = '2031-03-10_102520_Atlas-API'
    const file = path.join(dir, slug + '.md')
    const body = '\r\n  Use the short name.  \r\n\r\n'
    const raw =
      [
        '---',
        'created: 2031-03-10',
        'kind: preference',
        'summary: Atlas API',
        'source: hand-seeded',
        'basis: stated',
        'scope:',
        '  purposes: [answer, draft]',
        '  project: Atlas',
        '  task: release-update',
        '  recipient: Jane Doe',
        'delivery: core',
        'pinned: true',
        'through: 2031-03-31',
        '# Maintained by the owner',
        'custom: "001"',
        '---',
        '',
      ].join('\r\n') + body
    await writeFile(file, raw)
    const [confirm] = await apply(dir, [{ op: 'confirm', slug }])
    const afterConfirm = await readTextFile(file)
    const [update] = await apply(dir, [{ op: 'update', slug, summary: 'New name', body: 'Use the full project name.' }])
    const [entry] = await loadMemories(dir)
    const written = await readTextFile(file)
    assert({
      given: 'a hand-edited note with a mixed-case id, comments, quoted text and Windows line endings',
      should: 'preserve scope, other fields and the link while updating the teaching source only on correction',
      actual: [
        confirm.outcome,
        afterConfirm.endsWith(body),
        afterConfirm.includes('source: hand-seeded'),
        update.outcome,
        entry.slug,
        entry.summary,
        entry.source,
        entry.uses,
        entry.basis,
        entry.delivery,
        entry.pinned,
        entry.through,
        entry.scope,
        written.includes('# Maintained by the owner\r\ncustom: "001"'),
      ],
      expected: [
        'applied',
        true,
        true,
        'applied',
        slug,
        'New name',
        SOURCE,
        1,
        'stated',
        'core',
        true,
        '2031-03-31',
        { purposes: ['answer', 'draft'], project: 'Atlas', task: 'release-update', recipient: 'Jane Doe' },
        true,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - collisions use suffixes and never reassign an existing file', async () => {
  const dir = await tmpMemoryDir()
  try {
    const first = '2026-03-10_093015_atlas-api.md'
    await writeFile(path.join(dir, first), existingFile())
    const [created] = await apply(dir, [
      {
        op: 'create',
        kind: 'lesson',
        summary: 'Atlas API',
        body: 'Check the release schedule.',
        metadata: { basis: 'stated', scope: { purposes: ['weekly-summary'] }, through: '2031-03-31' },
      },
    ])
    const entry = (await loadMemories(dir)).find((item) => item.slug === created.slug)
    assert({
      given: 'an unrelated file with the same creation stamp and case-insensitively identical title',
      should: 'reserve the next name while preserving the capitalized API and the original file',
      actual: [created.slug, entry?.basis, entry?.scope, entry?.through, await readTextFile(path.join(dir, first))],
      expected: [
        '2026-03-10_093015_Atlas-API-2',
        'stated',
        { purposes: ['weekly-summary'] },
        '2031-03-31',
        existingFile(),
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - a stale merge survivor cannot cause the loss of either side', async () => {
  const dir = await tmpMemoryDir()
  try {
    const first = path.join(dir, 'first.md')
    const second = path.join(dir, 'second.md')
    await writeFile(first, existingFile())
    await writeFile(second, existingFile())
    const expectedRevisions = memoryRevisions(await loadMemories(dir))
    const edited = existingFile() + 'A later hand edit.\n'
    await writeFile(first, edited)
    const outcomes = await applyMemoryOps({
      memoryDir: dir,
      when: WHEN,
      source: SOURCE,
      expectedRevisions,
      trashDir: path.join(dir, '.test-trash'),
      ops: [
        { op: 'update', slug: 'first', body: 'An outdated merge.' },
        { op: 'delete', slug: 'second', reason: 'merged into first', mergedInto: 'first' },
        { op: 'delete', slug: 'first', reason: 'an outdated expiry' },
      ],
    })
    assert({
      given: 'a hand edit made after the merge was planned',
      should: 'refuse stale rewrites, dependent deletions and stale expiry',
      actual: [outcomes.map((o) => o.outcome), await readTextFile(first), await readTextFile(second)],
      expected: [['skipped', 'skipped', 'skipped'], edited, existingFile()],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - invalid scope, malformed frontmatter and traversal cannot be normalized into valid edits', async () => {
  const dir = await tmpMemoryDir()
  try {
    const inputs = [
      '---\nlocked: true\n',
      '---\nscope: {purpose: draft}\n---\nTest.',
      '---\nthrough: 2031-02-29\n---\nTest.',
    ]
    const revisions: Record<string, string> = {}
    for (const [i, raw] of inputs.entries()) {
      await writeFile(path.join(dir, 'note-' + i + '.md'), raw)
      revisions['note-' + i] = memoryRevision(raw)
    }
    await writeFile(path.join(dir, 'safe.md'), existingFile())
    revisions.safe = memoryRevision(existingFile())
    const outcomes = await applyMemoryOps({
      memoryDir: dir,
      when: WHEN,
      source: SOURCE,
      expectedRevisions: revisions,
      ops: ['note-0', 'note-1', 'note-2', '../safe'].map((slug) => ({ op: 'update', slug, body: 'Replacement.' })),
    })
    assert({
      given: 'an unclosed header, unsupported scope, invalid day and a path that sanitizes to another memory id',
      should: 'skip every operation without broadening the rule or replacing a file',
      actual: [
        outcomes.map((o) => o.outcome),
        await readTextFile(path.join(dir, 'safe.md')),
        await Promise.all(inputs.map((_, i) => readTextFile(path.join(dir, 'note-' + i + '.md')))),
      ],
      expected: [['skipped', 'skipped', 'skipped', 'skipped'], existingFile(), inputs],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyMemoryOps - a merge reads both revisions and moves the absorbed note to Trash only after success', async () => {
  const dir = await tmpMemoryDir()
  try {
    const survivor = path.join(dir, 'survivor.md')
    const other = path.join(dir, 'other.md')
    const trashDir = path.join(dir, '.test-trash')
    await writeFile(survivor, existingFile())
    await writeFile(other, existingFile())
    const expectedRevisions = memoryRevisions(await loadMemories(dir))
    const latest = existingFile() + 'Only for release notes.\n'
    await writeFile(other, latest)
    const merge = (revisions: Record<string, string>) =>
      applyMemoryOps({
        memoryDir: dir,
        when: WHEN,
        source: SOURCE,
        trashDir,
        expectedRevisions: revisions,
        ops: [
          { op: 'update', slug: 'survivor', body: 'The big deck refers to the Atlas overview only for release notes.' },
          { op: 'delete', slug: 'other', reason: 'merged into survivor', mergedInto: 'survivor' },
        ],
      })
    const stale = await merge(expectedRevisions)
    const before = await readTextFile(survivor)
    const current = await merge(memoryRevisions(await loadMemories(dir)))
    assert({
      given: 'a correction to the absorbed note, then a merge based on the corrected pair',
      should: 'skip the stale group, verify the new survivor and keep the latest absorbed version recoverable',
      actual: [
        stale.map((item) => item.outcome),
        before,
        current.map((item) => item.outcome),
        current[0].revision === memoryRevision(await readTextFile(survivor)),
        await exists(other),
        await readTextFile(path.join(trashDir, 'other.md')),
      ],
      expected: [['skipped', 'skipped'], existingFile(), ['applied', 'applied'], true, false, latest],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
