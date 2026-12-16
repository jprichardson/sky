import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { scriptedBrowserModel } from '#test/browserTask.ts'
import { runBrowserTask } from './runTask.ts'

const look = { name: 'browser_snapshot' }
const click = { name: 'browser_click' }
const finish = (outcome: string, report: string) => ({ name: 'finish_task', input: { outcome, report } })
const done = finish('completed', 'The Atlas page lists three entries.')

async function run(calls: Parameters<typeof scriptedBrowserModel>[0], maxSteps = 10) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-browser-ending-'))
  const actions: string[] = []
  try {
    const result = await runBrowserTask({
      objective: 'Check the Atlas page.',
      taskDir: dir,
      filesDir: dir,
      model: scriptedBrowserModel(calls),
      when: '2025-01-01 09:00',
      maxSteps,
      onNeedsYou: async () => false,
      browser: {
        listTools: async () =>
          ['browser_snapshot', 'browser_click', 'sign_in'].map((name) => ({
            name,
            inputSchema: { type: 'object', properties: {} },
          })),
        callTool: async (name) => {
          actions.push(name)
          const text =
            name === 'sign_in'
              ? JSON.stringify({ status: 'declined' })
              : name === 'browser_click'
                ? 'The control is disabled.'
                : 'Three entries.'
          return { isError: name === 'browser_click', content: [{ type: 'text', text }] }
        },
        close: async () => {
          actions.push('close')
        },
      },
    })
    return { ...result, actions }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('the browser task stops at a structured result and returns its report', async () => {
  for (const [outcome, report] of [
    ['completed', 'The page lists three entries.'],
    ['partial', 'Only two entries could be inspected.'],
    ['blocked', 'The editor is read-only. Nothing changed.'],
    ['failed', 'The page could not be read.'],
  ] as const) {
    const result = await run([look, finish(outcome, report), click])
    assert({
      given: `a ${outcome} report followed by another scripted action`,
      should: 'end immediately, keep the exact report and release the browser',
      actual: [result.outcome, result.report, result.actions],
      expected: [outcome, report, ['browser_snapshot', 'close']],
    })
  }
})

test('browser handoffs and sign-in failures stop before the model can claim success', async () => {
  const message = 'Please choose an account.'
  const waiting = await run([look, { name: 'wait_for_person', input: { message } }, click, done])
  const declined = await run([look, { name: 'sign_in' }, click, done])
  assert({
    given: 'an unanswered handoff or a declined login',
    should: 'return the recovery instruction and skip subsequent actions',
    actual: [
      [waiting.outcome, waiting.report, waiting.actions],
      [declined.outcome, !!declined.signInFailure, declined.report === declined.signInFailure, declined.actions],
    ],
    expected: [
      ['blocked', message, ['browser_snapshot', 'close']],
      ['blocked', true, true, ['browser_snapshot', 'sign_in', 'close']],
    ],
  })
})

test('a closing message alone cannot certify a browser task', async () => {
  const unconfirmed = await run([look])
  const limit = await run([look], 1)
  const repeated = await run([look, look, look, look, look])
  assert({
    given: 'a confident reply without a structured outcome, at normal exit or after a tool limit',
    should: 'distinguish missing confirmation from interrupted work',
    actual: [unconfirmed.outcome, limit.outcome, limit.cutShort, repeated.outcome, repeated.cutShort],
    expected: ['failed', 'partial', 'steps', 'partial', 'repetition'],
  })
})

test('a completion claim needs browser evidence and cannot hide a failed last action', async () => {
  const empty = await run([done])
  const failed = await run([look, click, done])
  const recovered = await run([look, click, look, done])
  assert({
    given: 'no browser call, a failed action, or a subsequent inspection that verifies the goal',
    should: 'accept completion only after a successful result',
    actual: [empty.outcome, failed.outcome, failed.report.includes('browser_click'), recovered.outcome],
    expected: ['failed', 'partial', true, 'completed'],
  })
})
