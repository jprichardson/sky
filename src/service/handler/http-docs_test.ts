import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { createTestHttpApp } from './httpTestHelpers.ts'

async function landing(app: ReturnType<typeof createTestHttpApp>, url: string): Promise<string> {
  const response = await app.request(`http://localhost${url}`, { redirect: 'manual' })
  return response.status === 302 ? (response.headers.get('location') ?? '') : String(response.status)
}

test('docs routes redirect legacy pages to explorer and serve content read/save/conflict and export-pdf 404', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'http-docs-test-'))
  const notesDir = path.join(root, 'notes')
  const file = path.join(notesDir, 'preview.md')
  await mkdir(notesDir, { recursive: true })
  await writeFile(file, '# Original\n')

  try {
    const app = createTestHttpApp([notesDir])

    // Legacy /docs and /markdown/view redirects re-encode paths and drop options
    const landings = await Promise.all(
      [
        '/docs',
        '/docs/',
        '/docs?file=notes/preview.md&theme=night',
        '/docs/notes/preview.md?mode=edit',
        '/docs/notes/a%20b/c%26d.md',
        '/markdown/view?file=notes/preview.md',
        '/markdown/view/notes/preview.md?theme=night',
      ].map((url) => landing(app, url)),
    )

    // Missing PDF export returns 404
    const missingPdf = await app.request('http://localhost/docs/_api/export-pdf/notes/missing.md', { method: 'POST' })
    const missingPdfBody = (await missingPdf.json()) as { message: string }

    // Meta and content read
    const meta = await app.request('http://localhost/docs/_api/content/notes/preview.md?meta=1')
    const readResp = await app.request('http://localhost/docs/_api/content/notes/preview.md')
    const snapshot = (await readResp.json()) as { content: string; version: number }

    // Save with current version succeeds and writes to disk
    const saveResp = await app.request('http://localhost/docs/_api/content/notes/preview.md', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '# Updated\n', version: snapshot.version }),
    })
    const saved = (await saveResp.json()) as { version: number }
    const afterSaveDisk = await readFile(file, 'utf-8')

    // External disk edit invalidates version → 409 conflict carrying remote disk contents
    await writeFile(file, '# Changed elsewhere\n')
    const conflictResp = await app.request('http://localhost/docs/_api/content/notes/preview.md', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '# My local edit\n', version: saved.version }),
    })
    const conflictBody = (await conflictResp.json()) as { content: string }

    assert({
      given: 'legacy docs URLs, missing export-pdf, and read/save/conflict lifecycle on /docs/_api/content',
      should:
        'redirect cleanly to /explorer, 404 missing exports, persist matching saves, and 409 stale writes with disk content',
      actual: {
        landings,
        missingPdf: [missingPdf.status, missingPdfBody.message],
        meta: [meta.status, ((await meta.json()) as { relativePath: string }).relativePath],
        read: [readResp.status, snapshot.content, typeof snapshot.version],
        save: [saveResp.status, afterSaveDisk, typeof saved.version],
        conflict: [conflictResp.status, conflictBody.content],
      },
      expected: {
        landings: [
          '/explorer',
          '/explorer',
          '/explorer/notes/preview.md',
          '/explorer/notes/preview.md',
          '/explorer/notes/a%20b/c%26d.md',
          '/explorer/notes/preview.md',
          '/explorer/notes/preview.md',
        ],
        missingPdf: [404, 'Markdown file not found'],
        meta: [200, 'notes/preview.md'],
        read: [200, '# Original\n', 'number'],
        save: [200, '# Updated\n', 'number'],
        conflict: [409, '# Changed elsewhere\n'],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
