import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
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
    const filesDir = path.join(dir, 'files')
    await mkdir(filesDir)
    const model = scriptedBrowserModel(calls)
    const result = await runBrowserTask({
      objective: 'Check the Atlas page.',
      taskDir: dir,
      filesDir,
      model,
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
    const trace = await readFile(path.join(dir, 'trace.jsonl'), 'utf8')
    return { ...result, actions, trace, prompt: JSON.stringify(model.model.doStreamCalls[0].prompt) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('the reasoning driver uses its actual tools and traces results without page or report text', async () => {
  const task = await run([look, click, done])
  const entries = task.trace
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert({
    given: 'a restricted driver, a failed click and an optimistic final report',
    should: 'only recommend available tools and record the verified outcome outside downloads',
    actual: [
      task.prompt.includes('browser_snapshot') && task.prompt.includes('sign_in'),
      /browser_find|screenshot|browser_wait_for|read_file|save_file/.test(task.prompt),
      task.files,
      /Atlas|entries|control is disabled|step-\d/i.test(task.trace),
      entries.map(({ kind, step, tool, status, reason, driver, outcome }) =>
        [kind, step, tool, status, reason, driver, outcome].filter(Boolean).join(' '),
      ),
      entries.every((entry) => entry.at && (entry.kind !== 'result' || entry.ms >= 0)),
    ],
    expected: [
      true,
      false,
      [],
      false,
      [
        'start reasoning',
        'action 1 browser_snapshot',
        'result 1 browser_snapshot ok',
        'action 2 browser_click',
        'result 2 browser_click failed disabled',
        'action 3 finish_task',
        'result 3 finish_task ok',
        'end partial',
      ],
      true,
    ],
  })
})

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
    given: 'a handoff message and a declined login',
    should: 'record only the blocked status and fixed sign-in reason',
    actual: [
      waiting.trace.includes(message),
      waiting.trace.includes('"status":"blocked"'),
      declined.trace.includes('"reason":"declined"'),
    ],
    expected: [false, true, true],
  })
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
    actual: [
      unconfirmed.outcome,
      limit.outcome,
      limit.cutShort,
      repeated.outcome,
      repeated.cutShort,
      repeated.trace.includes('"cutShort":"repetition"'),
    ],
    expected: ['failed', 'partial', 'steps', 'partial', 'repetition', true],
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
