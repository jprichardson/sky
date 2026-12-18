import { assert, test } from '#test'
import { madeByRun } from './runs.ts'

test('a chat run points at Sky Made only when it made something the page lists', () => {
  const run = (tool: string, input: unknown, output: unknown, status: 'success' | 'error' | null = 'success') => ({
    tool,
    status,
    callId: 'call-1',
    input,
    output,
  })
  assert({
    given: 'finished runs that made a PDF, an image, a Notion page, a Google file and a podcast',
    should: 'say each made something',
    actual: [
      madeByRun(run('ai_podcast', { title: 'Atlas' }, { success: true, path: '/tmp/atlas.m4a', title: 'Atlas' })),
      madeByRun(run('markdown_pdf', { file: '/tmp/a.md' }, { success: true, pdfPath: '/tmp/a.pdf' })),
      madeByRun(run('ai_image', { prompt: 'A lighthouse' }, { success: true, images: ['/tmp/a.png'] })),
      madeByRun(run('notion_new', { title: 'Checklist' }, { success: true, url: 'https://www.notion.so/p1' })),
      madeByRun(run('notion_edit', { image: 'chart.png' }, { success: true, url: 'https://www.notion.so/p1' })),
      madeByRun(run('google_agent', {}, { success: true, files: [{ title: 'Budget', action: 'updated' }] })),
    ],
    expected: [true, true, true, true, true, true],
  })
  assert({
    given:
      'a draft PDF, a mission that only read, a run still going, one that failed, one with no call id, and another tool',
    should: 'say none of them made anything',
    actual: [
      madeByRun(
        run('markdown_pdf', { file: '/tmp/a.md', draft: true }, { success: true, pdfPath: '/tmp/a.pdf', draft: true }),
      ),
      madeByRun(run('google_agent', {}, { success: true, files: [{ title: 'Notes', action: 'read' }] })),
      madeByRun(run('ai_image', { prompt: 'A lighthouse' }, undefined, null)),
      madeByRun(run('ai_image', { prompt: 'A lighthouse' }, { success: false, error: 'Refused' }, 'error')),
      madeByRun({ tool: 'ai_image', status: 'success', output: { success: true, images: ['/tmp/a.png'] } }),
      madeByRun(run('notebook_query', {}, { success: true })),
    ],
    expected: [false, false, false, false, false, false],
  })
})
