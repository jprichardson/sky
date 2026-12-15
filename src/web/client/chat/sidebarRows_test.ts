import { assert, test } from '#test'
import type { ThreadSummary } from '../day/day.tsx'
import { sidebarChatRows } from './sidebarRows.ts'

const TODAY = '2026-11-24'

function thread(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: 'atlas',
    title: 'Atlas API migration plan',
    state: 'done',
    line: null,
    when: '13:42',
    day: TODAY,
    turns: 2,
    busy: false,
    parent: null,
    inherited: 0,
    saved: null,
    ...overrides,
  }
}

test('sidebar chat rows filter day threads and nest live branches under their live parent', () => {
  const rows = sidebarChatRows(
    [
      thread({ id: 'day-2026-11-24', title: 'Day composer' }),
      thread({ id: 'pricing', title: 'Widget-V2 pricing', when: '14:15', state: 'thinking', busy: true }),
      thread({
        id: 'leaf',
        title: 'Latency fallback',
        parent: { id: 'branch', chat: 'actions/ai-chats/Rollback.md', turn: 2, title: 'Rollback checklist' },
      }),
      thread({
        id: 'branch-b',
        title: 'Canary rollout',
        parent: { id: 'atlas', chat: 'actions/ai-chats/Atlas.md', turn: 3, title: 'Atlas API migration plan' },
      }),
      thread({
        id: 'branch',
        title: 'Rollback checklist',
        saved: 'actions/ai-chats/Rollback.md',
        parent: { id: null, chat: 'actions/ai-chats/Atlas.md', turn: 1, title: 'Atlas API migration plan' },
      }),
      thread({ id: 'atlas', title: 'Atlas API migration plan', saved: 'actions/ai-chats/Atlas.md' }),
      thread({
        id: 'orphan',
        title: 'Closed parent branch',
        parent: { id: 'gone', chat: 'actions/ai-chats/Closed.md', turn: 1, title: 'Closed' },
      }),
    ],
    TODAY,
  )

  assert({
    given: 'root threads, branches matched by id or saved path, a grandchild, an orphan branch, and a day thread',
    should:
      'drop day threads, keep newest-first roots, and indent live branches by parent turn under their live parent',
    actual: rows.map((row) => [row.id, row.depth]),
    expected: [
      ['pricing', 0],
      ['atlas', 0],
      ['branch', 1],
      ['leaf', 2],
      ['branch-b', 1],
      ['orphan', 0],
    ],
  })
})

test('sidebar chat rows tolerate cyclic parent references without dropping any live chat', () => {
  const rows = sidebarChatRows([
    thread({
      id: 'first',
      title: 'First',
      parent: { id: 'second', chat: '', turn: 1, title: 'Second' },
    }),
    thread({
      id: 'second',
      title: 'Second',
      parent: { id: 'first', chat: '', turn: 1, title: 'First' },
    }),
  ])

  assert({
    given: 'two live chats pointing at each other as parents',
    should: 'render each chat exactly once',
    actual: rows.map((row) => row.id),
    expected: ['first', 'second'],
  })
})
