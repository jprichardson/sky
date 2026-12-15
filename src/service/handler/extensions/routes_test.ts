import { assert, test } from '#test'
import { createExtensionRoutes } from './routes.ts'

test('extension routes reject malformed command names before invoking host and normalize non-object args', async () => {
  const calls: Array<[string, unknown]> = []
  const app = createExtensionRoutes({
    list: async () => [],
    run: async (command, args) => {
      calls.push([command, args])
      return { status: 'success', data: {}, log: [] }
    },
    enable: async () => ({ ok: true }),
    reload: async () => {},
  })
  const post = (body: unknown) =>
    app.request('/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

  const badStatuses: number[] = []
  for (const command of ['', 'atlas', '../x:y', 'Atlas:Show', 42]) {
    badStatuses.push((await post({ command })).status)
  }
  const callsAfterBad = [...calls]
  await post({ command: 'atlas:x', args: ['a'] })

  assert({
    given: 'malformed/traversal command names followed by a valid command with array args',
    should: 'reject every malformed name with 400 before reaching host and normalize non-object args to {}',
    actual: [badStatuses, callsAfterBad, calls],
    expected: [[400, 400, 400, 400, 400], [], [['atlas:x', {}]]],
  })
})
