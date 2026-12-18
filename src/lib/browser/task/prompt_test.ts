import { assert, test } from '#test'
import { browserTaskInstructions } from './prompt.ts'

const base = { objective: 'Inspect the Atlas page.', filesDir: '/task/files' }

test('browser instructions follow the tools exposed by this connection', () => {
  for (const extra of [
    [],
    ['browser_find'],
    ['browser_take_screenshot'],
    ['browser_find', 'browser_take_screenshot'],
  ]) {
    const prompt = browserTaskInstructions({ ...base, toolNames: ['browser_snapshot', ...extra] })
    assert({
      given: `a browser with a snapshot and ${extra.join(', ') || 'no other page tools'}`,
      should: 'only suggest supported ways to inspect the page',
      actual: [
        prompt.includes('browser_find'),
        prompt.includes('screenshot'),
        prompt.includes('browser_take_screenshot'),
      ],
      expected: [
        extra.includes('browser_find'),
        extra.includes('browser_take_screenshot'),
        extra.includes('browser_take_screenshot'),
      ],
    })
  }
})

test('restricted browsers get scroll and sign-in guidance without unavailable tools or staged paths', () => {
  const uploads = { origin: 'https://atlas.example', files: [{ name: 'draft.pdf', path: '/task/uploads/draft.pdf' }] }
  const toolNames = ['browser_snapshot', 'browser_mouse_wheel', 'browser_type', 'sign_in']
  const prompt = browserTaskInstructions({ ...base, toolNames, uploads })
  const extra = ['browser_wait_for', 'browser_file_upload', 'read_file', 'save_file']
  const full = browserTaskInstructions({ ...base, toolNames: [...toolNames, ...extra], uploads })
  assert({
    given: 'a private connection with and without file tools',
    should: 'match both sets of capabilities and only share staged paths with an upload tool',
    actual: [
      toolNames.every((tool) => prompt.includes(tool)),
      [...extra, 'screenshot', 'browser_find', uploads.files[0].path].some((part) => prompt.includes(part)),
      [...extra, uploads.origin, uploads.files[0].path].every((part) => full.includes(part)),
    ],
    expected: [true, false, true],
  })
})
