import { assert, test } from '#test'
import { type Attachment, mergeAttachments } from './attachment.ts'
import Document from './mod.ts'

const attachmentsFixtures = [
  {
    description: 'undefined attachments returns empty array',
    yaml: { title: 'Test' },
    expectedLength: 0,
    expected: [],
  },
  {
    description: 'null attachments returns empty array',
    yaml: { title: 'Test', attachments: null },
    expectedLength: 0,
    expected: [],
  },
  {
    description: 'empty array returns empty array',
    yaml: { title: 'Test', attachments: [] },
    expectedLength: 0,
    expected: [],
  },
  {
    description: 'single attachment without rel',
    yaml: {
      title: 'Test',
      attachments: [{ file: 'photo.jpeg' }],
    },
    expectedLength: 1,
    expected: [{ file: 'photo.jpeg' }],
  },
  {
    description: 'single attachment with rel',
    yaml: {
      title: 'Test',
      attachments: [{ file: 'photo.jpeg', rel: 'Alice, Bob' }],
    },
    expectedLength: 1,
    expected: [{ file: 'photo.jpeg', rel: ['Alice', 'Bob'] }],
  },
  {
    description: 'multiple attachments',
    yaml: {
      title: 'Test',
      attachments: [
        { file: 'photo.jpeg', rel: 'Sasha, Angelina, Jules' },
        { file: 'video.mp4' },
        { file: 'document.pdf' },
      ],
    },
    expectedLength: 3,
    expected: [
      { file: 'photo.jpeg', rel: ['Sasha', 'Angelina', 'Jules'] },
      { file: 'video.mp4' },
      { file: 'document.pdf' },
    ],
  },
  {
    description: 'filters out entries with null file',
    yaml: {
      title: 'Test',
      attachments: [{ file: null }, { file: 'real.jpeg' }],
    },
    expectedLength: 1,
    expected: [{ file: 'real.jpeg' }],
  },
]

attachmentsFixtures.forEach((fixture) => {
  test(`Document.attachments - ${fixture.description}`, () => {
    const doc = new Document(fixture.yaml as Record<string, unknown>, '# Test')

    assert({
      given: fixture.description,
      should: `have length ${fixture.expectedLength}`,
      actual: doc.attachments.length,
      expected: fixture.expectedLength,
    })

    assert({
      given: fixture.description,
      should: 'return correct attachments',
      actual: doc.attachments,
      expected: fixture.expected,
    })
  })
})

const setAttachmentsFixtures = [
  {
    description: 'set attachments on document with none',
    initial: { title: 'Test' },
    setAttachments: [{ file: 'photo.jpeg' }] as Attachment[],
    expectedLength: 1,
    expectedFiles: ['photo.jpeg'],
  },
  {
    description: 'replace existing attachments',
    initial: { title: 'Test', attachments: [{ file: 'old.jpeg' }] },
    setAttachments: [{ file: 'new.jpeg' }, { file: 'other.pdf' }] as Attachment[],
    expectedLength: 2,
    expectedFiles: ['new.jpeg', 'other.pdf'],
  },
  {
    description: 'clear attachments with empty array',
    initial: { title: 'Test', attachments: [{ file: 'photo.jpeg' }] },
    setAttachments: [] as Attachment[],
    expectedLength: 0,
    expectedFiles: [],
  },
]

setAttachmentsFixtures.forEach((fixture) => {
  test(`Document.setAttachments - ${fixture.description}`, () => {
    const doc = new Document(fixture.initial as Record<string, unknown>, '# Test')
    const updated = doc.setAttachments(fixture.setAttachments)

    assert({
      given: fixture.description,
      should: `have length ${fixture.expectedLength}`,
      actual: updated.attachments.length,
      expected: fixture.expectedLength,
    })

    assert({
      given: fixture.description,
      should: 'have correct files',
      actual: updated.attachments.map((a) => a.file),
      expected: fixture.expectedFiles,
    })
  })
})

test('Document.setAttachments - stores correct yaml format', () => {
  const doc = new Document({ title: 'Test' }, '# Test')
  const updated = doc.setAttachments([{ file: 'photo.jpeg', rel: ['Alice', 'Bob'] }, { file: 'video.mp4' }])

  const yamlAttachments = updated.yaml['attachments'] as Record<string, unknown>[]

  assert({
    given: 'attachments with rel',
    should: 'store rel as comma-separated string in yaml',
    actual: yamlAttachments[0].rel,
    expected: 'Alice, Bob',
  })

  assert({
    given: 'attachment without rel',
    should: 'not include rel key',
    actual: yamlAttachments[1].rel,
    expected: undefined,
  })
})

test('Document.setAttachments - empty array sets yaml to undefined', () => {
  const doc = new Document({ title: 'Test', attachments: [{ file: 'photo.jpeg' }] }, '# Test')
  const updated = doc.setAttachments([])

  assert({
    given: 'document with empty attachments set',
    should: 'set yaml attachments to undefined',
    actual: updated.yaml['attachments'],
    expected: undefined,
  })
})

test('Document.addAttachment - appends to existing', () => {
  const doc = new Document({ title: 'Test', attachments: [{ file: 'first.jpeg' }] }, '# Test')
  const updated = doc.addAttachment({ file: 'second.pdf' })

  assert({
    given: 'document with one attachment, adding another',
    should: 'have two attachments',
    actual: updated.attachments.length,
    expected: 2,
  })

  assert({
    given: 'document with one attachment, adding another',
    should: 'have correct files in order',
    actual: updated.attachments.map((a) => a.file),
    expected: ['first.jpeg', 'second.pdf'],
  })
})

test('Document.addAttachment - adds to empty', () => {
  const doc = new Document({ title: 'Test' }, '# Test')
  const updated = doc.addAttachment({ file: 'photo.jpeg', rel: ['Alice'] })

  assert({
    given: 'document with no attachments, adding one',
    should: 'have one attachment',
    actual: updated.attachments.length,
    expected: 1,
  })

  assert({
    given: 'document with no attachments, adding one with rel',
    should: 'preserve rel',
    actual: updated.attachments[0].rel,
    expected: ['Alice'],
  })
})

test('Document.setAttachments - does not modify original', () => {
  const doc = new Document({ title: 'Test', attachments: [{ file: 'original.jpeg' }] }, '# Test')
  doc.setAttachments([{ file: 'new.jpeg' }])

  assert({
    given: 'original document after setAttachments',
    should: 'still have original attachment',
    actual: doc.attachments.map((a) => a.file),
    expected: ['original.jpeg'],
  })
})

test('mergeAttachments - prior entries first, additions once, keyed by file', () => {
  assert({
    given: 'a resumed file listing one attachment and a session that re-read it and read another',
    should: 'keep the prior entry (with its rel) first and add only the new file',
    actual: mergeAttachments(
      [{ file: '2026-01-20_Chat_Atlas-Brief.pdf', rel: ['projects/Atlas'] }],
      [
        { file: '2026-01-20_Chat_Atlas-Brief.pdf' },
        { file: '2026-01-27_Chat_Atlas-MSA.pdf' },
        { file: '2026-01-27_Chat_Atlas-MSA.pdf' },
      ],
    ),
    expected: [
      { file: '2026-01-20_Chat_Atlas-Brief.pdf', rel: ['projects/Atlas'] },
      { file: '2026-01-27_Chat_Atlas-MSA.pdf' },
    ],
  })

  assert({
    given: 'nothing on either side',
    should: 'return an empty list',
    actual: mergeAttachments(undefined, undefined),
    expected: [],
  })
})
