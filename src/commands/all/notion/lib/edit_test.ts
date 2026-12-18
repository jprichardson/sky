import { mkdir, symlink, truncate, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import sharp from 'sharp'
import { getAIChatToolOptions } from '#commands/lib/AIChatTool.ts'
import { toolApprovalPolicy } from '#commands/lib/chat/notebookTools.ts'
import type { NotionEdit } from '#lib/notion/client.ts'
import { MAX_IMAGE_BYTES } from '#lib/notion/upload.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import NotionEditTask from '../edit.ts'
import { editNotionPage, editProblem, localImage } from './edit.ts'
import { editPageId, notionFile } from './page.ts'

const id = '0123456789abcdef0123456789abcdef'
const url = `https://app.notion.com/p/${id}`
const before = '## Overview\n\n- First\n- Second\n\n---\n\n## Details'
const image = '<image source="notion-file-block://new-image" />'
const uploaded = '<image source="file-upload://abc" />'
const file = async () => new File(['chart'], 'chart.jpeg')

function page(first: string, saved = first, warnings: string[] = []) {
  let reads = 0
  const edits: NotionEdit[] = []
  const uploads: string[] = []
  const client = {
    editablePage: async () => ({ title: 'Atlas', url, content: reads++ === 0 ? first : saved }),
    uploadImage: async (source: File) => {
      uploads.push(source.name)
      return uploaded
    },
    editPage: async (_id: string, edit: NotionEdit) => {
      edits.push(edit)
      return warnings
    },
  }
  return { client, edits, uploads }
}

test('notion_edit inserts a chat image between existing blocks and checks for a new saved image', async () => {
  const root = await makeTempDir({ prefix: 'sky-notion-chart-' })
  const folder = path.join(root, '2025', '03', '15')
  await mkdir(folder, { recursive: true })
  const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#446688' } })
    .jpeg()
    .toBuffer()
  await writeFile(path.join(folder, 'Atlas chart.jpeg'), bytes)
  const { client, edits, uploads } = page(before, before.replace('---', `${image}\n\n---`))
  const input = { image: '/chat/files/2025-03-15/Atlas%20chart.jpeg', after: '- Second' }
  const result = await editNotionPage(client, id, input, async (source) => {
    const original = await localImage(source, root, root)
    assert({
      given: 'a JPEG attached to an earlier turn',
      should: 'use the original bytes and media type',
      actual: [original.type, Buffer.from(await original.arrayBuffer()).equals(bytes)],
      expected: ['image/jpeg', true],
    })
    return original
  })
  assert({
    given: 'a follow-up requesting the chart after the last bullet',
    should: 'upload the file once, insert a single native block and report the original page',
    actual: [uploads, edits, result.files],
    expected: [
      ['Atlas chart.jpeg'],
      [{ content: uploaded, position: { type: 'after_content', anchor: '- Second' } }],
      [{ title: 'Atlas', url, action: 'updated', kind: 'page', id: `notion:${id}` }],
    ],
  })
})

test('notion_edit supports precise text changes and rejects stale or ambiguous placement before upload', async () => {
  const { client, edits, uploads } = page(before)
  for (const location of [{}, { start: true }, { before: '## Details' }, { replace: 'First' }])
    await editNotionPage(client, id, { content: 'Revised', ...location }, file)
  const refused = await Promise.all(
    ['## ', 'Overview', '- Missing'].map((after) =>
      editNotionPage(client, id, { image: 'chart.jpeg', after }, file).then(
        () => false,
        () => true,
      ),
    ),
  )
  assert({
    given: 'append, prepend, insert, replace, and three unsafe anchors',
    should: 'preserve all surrounding content and reject invalid requests before uploading',
    actual: [
      edits,
      uploads,
      refused,
      [
        editProblem({}),
        editProblem({ image: 'chart.jpg', content: 'extra' }),
        editProblem({ content: 'text', before: 'a', after: 'b' }),
        editProblem({ replace: 'Same', content: 'Same' }),
      ].every(Boolean),
    ],
    expected: [
      [
        { content: 'Revised', position: { type: 'end' } },
        { content: 'Revised', position: { type: 'start' } },
        { content: 'Revised', position: { type: 'before_content', anchor: '## Details' } },
        { content: 'Revised', replace: 'First' },
      ],
      [],
      [true, true, true],
      true,
    ],
  })
})

test('notion_edit does not claim success for empty blocks, old images, misplaced images or warnings', async () => {
  const initial = `${image}\n\n${before}`
  const other = '![Chart](notion-file-block://other-image)'
  for (const [saved, warnings] of [
    [initial, []],
    [`${initial}\n<image />`, []],
    [`${other}\n${initial}`, []],
    [`${initial}\n\n## Another section\n\n${other}`, []],
    [`${initial}\n${other}`, ['Partial edit']],
  ] as const) {
    const { client, edits } = page(initial, saved, [...warnings])
    const result = await editNotionPage(client, id, { image: 'chart.jpeg', after: '## Details' }, file).then(
      () => '',
      (error: Error) => error.message,
    )
    assert({
      given: 'a write with uncertain placement or a provider warning',
      should: 'link to the affected page for inspection and never automatically reapply the edit',
      actual: [result.includes(url), result.includes('before retrying'), edits.length],
      expected: [true, true, 1],
    })
  }
})

test('notion_edit verifies native images after nested content and in place of an empty block', async () => {
  const body = '- Atlas\n\t- Note\n\n## Later'
  const saved = body.replace('## Later', `${image}\n\n## Later`)
  const initial = saved.replace(image, '<image />')
  const repair = page(initial, saved)
  const inserted = await editNotionPage(page(body, saved).client, id, { image: 'chart.jpeg', after: '- Atlas' }, file)
  const replaced = await editNotionPage(repair.client, id, { image: 'chart.jpeg', replace: '<image />' }, file)
  assert({
    given: 'a nested list and a page with one unfinished image block',
    should: 'accept a new image after the child or a targeted repair without appending another block',
    actual: [inserted.url, replaced.url, repair.edits],
    expected: [url, url, [{ content: uploaded, replace: '<image />' }]],
  })
})

test('notion_edit refuses missing, disguised, linked, oversized and escaped image files', async () => {
  const root = await makeTempDir({ prefix: 'sky-notion-image-' })
  await writeFile(path.join(root, 'draft.png'), 'plain text')
  await symlink(path.join(root, 'draft.png'), path.join(root, 'link.png'))
  await writeFile(path.join(root, 'large.png'), '')
  await truncate(path.join(root, 'large.png'), MAX_IMAGE_BYTES + 1)
  const errors = await Promise.all(
    ['missing.png', 'draft.png', 'link.png', 'large.png', '/chat/files/2025-03-15/..%2Fchart.png'].map((source) =>
      localImage(source, root, root).then(
        () => '',
        (error: Error) => error.message,
      ),
    ),
  )
  assert({
    given: 'paths which must not reach the upload tool',
    should: 'identify invalid files and enforce the single-part limit',
    actual: errors.map((message, i) => message.includes(['open', 'unreadable', 'open', '20 MiB', 'Invalid'][i]!)),
    expected: [true, true, true, true, true],
  })
})

test('notion_edit scopes text approvals to one page and requests separate permission for each local upload', async () => {
  const created = notionFile('Atlas', url, 'created')
  const policy = toolApprovalPolicy(
    { toolName: 'notion_edit', sessionKey: NotionEditTask.approvalSessionKey },
    { isBlessed: (_tool, key) => key === created.id },
  )
  const decide = (input: Record<string, unknown>) => (typeof policy === 'function' ? policy(input) : policy)
  assert({
    given: 'a page just created in chat, another page, a lookalike site and a local file',
    should: 'reuse only the text permission for this exact Notion page',
    actual: [
      getAIChatToolOptions(NotionEditTask)?.needsApproval,
      await decide({ target: '01234567-89ab-cdef-0123-456789abcdef', content: 'Notes' }),
      await decide({ target: 'ffffffffffffffffffffffffffffffff', content: 'Notes' }),
      editPageId(`https://notion.so.example.com/${id}`),
      await decide({ target: url, image: 'chart.jpeg' }),
    ],
    expected: [true, 'approved', 'user-approval', undefined, 'user-approval'],
  })
})
