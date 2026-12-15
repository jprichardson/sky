import { spyOn } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { AgentSlackLaterItem, AgentSlackLaterList } from '#commands/all/slack/cli/lib/agent-slack/types.ts'
import * as names from '#commands/all/slack/lib/resolveNames.ts'
import * as capture from '#commands/all/slack/saved/lib/capture.ts'
import * as list from '#commands/all/slack/saved/lib/list.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import { BufferedOutput } from '#commands/lib/output/BufferedOutput.ts'
import * as config from '#config'
import { planSections } from '#lib/nbfs/listBlocks.ts'
import { exists } from '#shared/fs/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import * as wording from './lib/reminderText.ts'
import SlackTodosTask from './mod.ts'

type Args = Parameters<SlackTodosTask['run']>[0]['args']
const NOW = 1749988800 // 2025-06-15 12:00 UTC

const todo = (second: number, dueOffset: number | undefined, channel_id = 'C0ATLAS'): AgentSlackLaterItem => ({
  channel_id,
  channel_name: 'atlas',
  ts: `17400000${String(second).padStart(2, '0')}.000100`,
  item_type: 'message',
  todo_state: 'to_do',
  date_due: dueOffset === undefined ? undefined : NOW + dueOffset,
  message: { content: `To-do ${second}` },
})

async function fixture(
  items: AgentSlackLaterItem[],
  run: (state: {
    invoke: (args?: Partial<Args>) => ReturnType<SlackTodosTask['run']>
    captured: capture.LaterCaptureRow[]
    displayed: capture.LaterCaptureRow[]
    fetchArgs: () => unknown[][]
    reminderFile: string
    rewrites: capture.LaterCaptureRow[]
    description: { text: string | undefined }
  }) => Promise<void>,
  counts: AgentSlackLaterList['counts'] = { in_progress: 162, saved: 69, todo: 93, overdue: 1 },
) {
  const root = await mkdtemp(path.join(tmpdir(), 'slack-todos-test-'))
  const output = new BufferedOutput()
  const now = new ZonedDateTime('2025-06-15 12:00', 'UTC')
  const context = CommandContext.test(
    {
      ...config,
      SLACK_WORKSPACE: 'https://atlas.slack.com',
      DIR_BASE: root,
      DIR_TIME: path.join(root, 'time'),
      DIR_STATE: path.join(root, 'state'),
    },
    { systemNow: now, notebookNow: now },
  ).fork({ output })
  const captured: capture.LaterCaptureRow[] = []
  const displayed: capture.LaterCaptureRow[] = []
  const rewrites: capture.LaterCaptureRow[] = []
  const description: { text: string | undefined } = { text: undefined }
  const render = list.renderLaterRow
  const fetch = spyOn(list, 'fetchSavedItems').mockResolvedValue({ list: { items, counts } })
  const spies = [
    spyOn(wording, 'reminderText').mockImplementation(async (row) => {
      rewrites.push(row)
      return description.text
    }),
    fetch,
    spyOn(list, 'backfillMissingMessages').mockResolvedValue(undefined),
    spyOn(list, 'resolveRowMentions').mockResolvedValue(undefined),
    spyOn(list, 'renderLaterRow').mockImplementation((row, index, rowContext) => {
      displayed.push(row)
      return render(row, index, { ...rowContext, hyperlinks: false })
    }),
    spyOn(names, 'fetchDmMembership').mockResolvedValue({
      selfId: 'U0SELF',
      membersByChannel: new Map(),
      conversations: new Map([['C0ATLAS', { kind: 'channel' as const, name: 'atlas', memberIds: [] }]]),
    }),
    spyOn(names, 'resolveUserProfiles').mockResolvedValue(new Map()),
    spyOn(names, 'resolveHandleProfiles').mockResolvedValue(new Map()),
    spyOn(capture, 'captureLaterItems').mockImplementation(async (rows, deps) => {
      captured.push(...rows)
      for (const row of rows) await deps.addReminder?.(row)
      return { captured: [], completed: rows.length, openRows: rows, openTargets: [], skipped: [], failures: [] }
    }),
    spyOn(capture, 'openInSlack').mockResolvedValue(undefined),
  ]
  try {
    await run({
      invoke: (args = {}) =>
        new SlackTodosTask().run({
          args: {
            channel: undefined,
            sort: 'due',
            dueWithin: undefined,
            all: false,
            captureAll: false,
            captureBatch: undefined,
            open: undefined,
            limit: 600,
            includeUnavailable: false,
            ...args,
          },
          context,
          tasks: new CommandService(context),
          rawArgs: { _: [] },
        }),
      captured,
      displayed,
      fetchArgs: () => fetch.mock.calls.map((call) => [...call]),
      reminderFile: path.join(context.config.DIR_TIME, dayFile('2025-06-15')),
      rewrites,
      description,
    })
  } finally {
    for (const spy of spies) spy.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
}

test('slack:todos fetches todo view, orders soonest due first, and batches in that order', async () => {
  await fixture(
    [todo(1, 7200), todo(2, -3600), todo(3, undefined), todo(4, 60)],
    async ({ invoke, displayed, captured, fetchArgs }) => {
      const listed = await invoke({ dueWithin: '12h' })
      const batched = await invoke({ captureBatch: 2 })
      assert({
        given: 'overdue, upcoming, and undated to-dos with --due-within and --capture-batch',
        should: 'pass todo view and window through, sort overdue -> soonest -> undated, and capture in that order',
        actual: {
          fetchArgs: fetchArgs()[0],
          displayedOrder: displayed.slice(0, 4).map((r) => r.item.ts.slice(8, 10)),
          capturedOrder: captured.map((r) => r.item.ts.slice(8, 10)),
          pileTotal: listed.data?.pileTotal,
          completed: batched.data?.completed,
        },
        expected: {
          fetchArgs: ['todo', 600, { dueWithin: '12h' }],
          displayedOrder: ['02', '04', '01', '03'],
          capturedOrder: ['02', '04'],
          pileTotal: 93,
          completed: 2,
        },
      })
    },
  )
})

test('slack:todos leaves day untouched on read-only runs, rewrites captured reminders once, and keeps retries idempotent', async () => {
  await fixture(
    [todo(1, -3600), todo(2, 7 * 86400), todo(3, undefined)],
    async ({ invoke, reminderFile, rewrites, description }) => {
      description.text = 'Read the Atlas proposal and send Jane feedback.'
      await invoke()
      await invoke({ open: '1' })
      const untouchedAfterReadOnly = !(await exists(reminderFile)) && rewrites.length === 0

      await invoke({ captureBatch: 1 })
      const afterBatch = planSections(await readFile(reminderFile, 'utf8'))
        .find((s) => s.title === 'Reminders')
        ?.rows.map((r) => r.raw)

      description.text = undefined
      await invoke({ captureAll: true })
      const captured = await readFile(reminderFile, 'utf8')
      await invoke({ captureAll: true })
      const idempotent = (await readFile(reminderFile, 'utf8')) === captured

      assert({
        given: 'read-only listing/opening, single batch with rewritten text, full capture, and idempotent retry',
        should: 'write reminders only on capture, rewrite only new reminders once, and keep retries byte-identical',
        actual: {
          untouchedAfterReadOnly,
          afterBatch,
          rewriteCount: rewrites.length,
          allRows: planSections(captured)
            .find((s) => s.title === 'Reminders')
            ?.rows.map((r) => r.raw),
          idempotent,
        },
        expected: {
          untouchedAfterReadOnly: true,
          afterBatch: [
            '[Read the Atlas proposal and send Jane feedback.](https://atlas.slack.com/archives/C0ATLAS/p1740000001000100)',
          ],
          rewriteCount: 3,
          allRows: [
            '[Read the Atlas proposal and send Jane feedback.](https://atlas.slack.com/archives/C0ATLAS/p1740000001000100)',
            '[To-do 2](https://atlas.slack.com/archives/C0ATLAS/p1740000002000100)',
            '[To-do 3](https://atlas.slack.com/archives/C0ATLAS/p1740000003000100)',
          ],
          idempotent: true,
        },
      })
    },
  )
})

test('slack:todos preserves thread-reply links across display, capture, and saved reminder', async () => {
  const reply = todo(1, -3600)
  reply.message!.thread_ts = '1740000000.000100'
  await fixture([reply], async ({ invoke, reminderFile, captured, displayed }) => {
    await invoke({ captureAll: true })
    const link = 'https://atlas.slack.com/archives/C0ATLAS/p1740000001000100?thread_ts=1740000000.000100&cid=C0ATLAS'
    const rows = planSections(await readFile(reminderFile, 'utf8'))
      .find((s) => s.title === 'Reminders')
      ?.rows.map((r) => r.raw)
    assert({
      given: 'a Slack to-do saved from a thread reply',
      should: 'retain the workspace and parent thread link in listing, capture, and reminder',
      actual: [displayed[0].link, captured[0].link, rows],
      expected: [link, link, [`[To-do 1](${link})`]],
    })
  })
})
