import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import type { McpToolResult } from '../mcp/client.ts'
import { withBrowserTrace } from './trace.ts'

test('browser trace pairs overlapping calls, excludes free text and flushes on error', async () => {
  const taskDir = await mkdtemp(path.join(tmpdir(), 'sky-browser-trace-'))
  const file = path.join(taskDir, 'trace.jsonl')
  const secret = 'Atlas-private-draft'
  const error = new Error(`Timed out opening https://atlas.example/?token=${secret}`)
  try {
    const failed = await withBrowserTrace({ taskDir }, 'reasoning', async (trace) => {
      const pending = Promise.withResolvers<McpToolResult>()
      const browser = trace.browser({
        async callTool(name) {
          if (name === 'browser_type') return pending.promise
          if (name === 'browser_click') throw error
          return { isError: true, content: [{ type: 'text', text: secret }], structuredContent: { kind: secret } }
        },
      })
      const typing = browser.callTool('browser_type', { target: secret, text: secret })
      await browser.callTool(secret, {})
      pending.resolve({
        isError: true,
        content: [{ type: 'text', text: secret }],
        structuredContent: { kind: 'text_not_confirmed', reason: secret },
      })
      await typing
      await browser.callTool('browser_click', {})
      return { outcome: 'completed' }
    }).catch((cause: unknown) => cause)
    const text = await readFile(file, 'utf8')
    const lines = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert({
      given: 'a slow editor, an unknown operation and a native error containing a URL and draft text',
      should: 'keep the original error and store only fixed names and reasons in an owner-only file',
      actual: [
        failed === error,
        /atlas|https|token|private-draft/i.test(text),
        (await stat(file)).mode & 0o777,
        lines.filter((line) => line.kind === 'action').map((line) => [line.step, line.tool]),
        lines.filter((line) => line.kind === 'result').map((line) => [line.step, line.status, line.reason]),
        lines.at(-1).outcome,
      ],
      expected: [
        true,
        false,
        0o600,
        [
          [1, 'browser_type'],
          [2, 'other'],
          [3, 'browser_click'],
        ],
        [
          [2, 'failed', 'action_failed'],
          [1, 'failed', 'text_not_confirmed'],
          [3, 'failed', 'browser_timeout'],
        ],
        'failed',
      ],
    })
  } finally {
    await rm(taskDir, { recursive: true, force: true })
  }
})

test('an unavailable trace cannot prevent browser work or overwrite an existing file', async () => {
  const taskDir = await mkdtemp(path.join(tmpdir(), 'sky-browser-trace-'))
  const file = path.join(taskDir, 'trace.jsonl')
  try {
    await writeFile(file, 'Original')
    const result = await withBrowserTrace({ taskDir }, 'jev', async (trace) => {
      const continued = await trace.handoff(async () => true)
      return { outcome: continued ? 'completed' : 'blocked' }
    })
    assert({
      given: 'a path already in use',
      should: 'complete the task and leave the existing file alone',
      actual: [result.outcome, await readFile(file, 'utf8')],
      expected: ['completed', 'Original'],
    })
  } finally {
    await rm(taskDir, { recursive: true, force: true })
  }
})
