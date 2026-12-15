import { spyOn } from 'bun:test'
import type { AgentSlackLaterItem, AgentSlackLaterList } from '#commands/all/slack/cli/lib/agent-slack/types.ts'
import { mpdmMemberHandles } from '#commands/all/slack/lib/mpdmMembers.ts'
import * as names from '#commands/all/slack/lib/resolveNames.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import { BufferedOutput } from '#commands/lib/output/BufferedOutput.ts'
import * as config from '#config'
import * as savedOpener from '#lib/shell/openSavedFiles.ts'
import * as nbfs from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import SlackSavedDayTask from './day.ts'
import * as capture from './lib/capture.ts'
import * as list from './lib/list.ts'
import SlackSavedTask from './mod.ts'

type Args = Parameters<SlackSavedTask['run']>[0]['args']
type DayArgs = Parameters<SlackSavedDayTask['run']>[0]['args']

const item = (channel_name: string | undefined, second: number, channel_id = 'C0ATLAS'): AgentSlackLaterItem => ({
  channel_id,
  channel_name,
  ts: `17500000${String(second).padStart(2, '0')}.000100`,
  message: { content: `Message ${second}` },
})

const queue = () => [
  ...Array.from({ length: 25 }, (_, i) => item('general', i, 'C0GENERAL')),
  item('atlas', 40),
  item(undefined, 29, 'C0STALE'),
  item('atlas', 30),
  item('atlas', 50),
]

async function fixture(
  run: (state: {
    invoke: (args?: Partial<Args>) => ReturnType<SlackSavedTask['run']>
    invokeDay: (args?: Partial<DayArgs>) => ReturnType<SlackSavedDayTask['run']>
    output: BufferedOutput
    captured: capture.LaterCaptureRow[]
    opened: capture.LaterCaptureRow[]
    hydrated: capture.LaterCaptureRow[]
    displayed: capture.LaterCaptureRow[]
    fetchCalls: () => number
    fetchViews: () => string[]
  }) => Promise<void>,
  items = queue(),
  memberNames = new Map<string, string[]>(),
  counts: AgentSlackLaterList['counts'] = { in_progress: 100, saved: 100 },
) {
  const output = new BufferedOutput()
  const now = new ZonedDateTime('2025-06-15 12:00', 'UTC')
  const context = CommandContext.test(
    { ...config, SLACK_WORKSPACE: 'https://atlas.slack.com' },
    { systemNow: now, notebookNow: now },
  ).fork({ output })
  const captured: capture.LaterCaptureRow[] = []
  const opened: capture.LaterCaptureRow[] = []
  const hydrated: capture.LaterCaptureRow[] = []
  const displayed: capture.LaterCaptureRow[] = []
  const render = list.renderLaterRow
  const identities = new Map<string, names.SlackConversationIdentity>()
  const profiles = new Map<string, names.SlackUserProfile>()
  for (const entry of items) {
    const kind = list.laterConversationKind(entry)
    if (kind === 'unknown') continue
    const members =
      kind === 'channel'
        ? []
        : (memberNames.get(entry.channel_id) ??
          (kind === 'dm' ? [entry.channel_name!] : mpdmMemberHandles(entry.channel_name)))
    const memberIds = members.map((name, index) => {
      const id = `${entry.channel_id}-user-${index}`
      profiles.set(id, { id, name, aliases: [name, name.split(' ')[0], name.toLowerCase().replaceAll(' ', '.')] })
      return id
    })
    identities.set(entry.channel_id, {
      kind,
      name: entry.channel_name?.replace(/^#/, ''),
      memberIds: kind === 'group' ? ['U0SELF', ...memberIds] : memberIds,
    })
  }
  const fetch = spyOn(list, 'fetchSavedItems').mockResolvedValue({ list: { items, counts } })
  const spies = [
    fetch,
    spyOn(nbfs, 'notebookTimeAt').mockImplementation(async (when) => {
      if (typeof when !== 'string') throw new Error('Expected a wall-clock string')
      return new PlainDateTime(when)
    }),
    spyOn(list, 'backfillMissingMessages').mockImplementation(async (rows) => {
      hydrated.push(...(rows as capture.LaterCaptureRow[]))
    }),
    spyOn(list, 'resolveRowMentions').mockResolvedValue(undefined),
    spyOn(list, 'renderLaterRow').mockImplementation((row, index, rowContext) => {
      displayed.push(row)
      return render(row, index, rowContext)
    }),
    spyOn(names, 'fetchDmMembership').mockResolvedValue({
      selfId: 'U0SELF',
      membersByChannel: new Map(),
      conversations: identities,
    }),
    spyOn(names, 'resolveUserProfiles').mockResolvedValue(profiles),
    spyOn(names, 'resolveHandleProfiles').mockResolvedValue(new Map()),
    spyOn(capture, 'captureLaterItems').mockImplementation(async (rows) => {
      captured.push(...rows)
      return { captured: [], completed: rows.length, openRows: rows, openTargets: [], skipped: [], failures: [] }
    }),
    spyOn(capture, 'openInSlack').mockImplementation(async (rows) => {
      opened.push(...rows)
    }),
  ]
  try {
    await run({
      invoke: (args = {}) =>
        new SlackSavedTask().run({
          args: {
            channel: undefined,
            sort: 'time',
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
      invokeDay: (args = {}) =>
        new SlackSavedDayTask().run({
          args: {
            date: '2025-06-15',
            savedOn: false,
            channel: undefined,
            sortTime: false,
            capture: undefined,
            captureAll: false,
            captureBatch: undefined,
            open: undefined,
            limit: 600,
            ...args,
          },
          context,
          tasks: new CommandService(context),
          rawArgs: { _: [] },
        }),
      output,
      captured,
      opened,
      hydrated,
      displayed,
      fetchCalls: () => fetch.mock.calls.length,
      fetchViews: () => fetch.mock.calls.map((call) => call[0]),
    })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
}

test('slack:saved scopes listing, capture, and read-only open by channel and never falls back to global on miss', async () => {
  await fixture(async ({ invoke, hydrated, captured, opened, fetchViews }) => {
    const listed = await invoke({ channel: ' #Atlas ' })
    const listedState = [
      listed.ok,
      listed.data?.fetched,
      listed.data?.matched,
      listed.data?.remaining,
      hydrated.map((r) => r.item.ts),
      captured.length,
      opened.length,
    ]
    const batched = await invoke({ channel: 'atlas', captureBatch: 2, open: 'landed' })
    const batchCaptured = captured.map((r) => r.item.ts)
    const batchOpened = opened.map((r) => r.item.ts)
    captured.length = 0
    opened.length = 0

    const openOnly = await invoke({ channel: 'atlas', open: '10' })
    const openOnlyState = [opened.map((r) => r.item.channel_name), captured.length, openOnly.data?.remaining]
    opened.length = 0
    hydrated.length = 0

    const miss = await invoke({ channel: 'atl', captureBatch: 5, open: 'landed', includeUnavailable: true })
    const missHydrated = hydrated.length
    const globalBatch = await invoke({ captureBatch: 2, sort: undefined })

    assert({
      given: 'channel filtering, scoped capture/open, partial-name miss, and unfiltered global capture',
      should: 'fetch saved view, scope strictly to matches, leave misses empty, and preserve global totals',
      actual: {
        views: [...new Set(fetchViews())],
        listedState,
        batch: [batchCaptured, batchOpened, batched.data?.completed, batched.data?.remaining],
        openOnlyState,
        miss: [
          miss.data?.matched,
          miss.data?.remaining,
          missHydrated,
          captured.length === 2 ? 'global-only' : captured.length,
        ],
        global: [captured.map((r) => r.item.ts), globalBatch.data?.matched, globalBatch.data?.remaining],
      },
      expected: {
        views: ['saved'],
        listedState: [true, 29, 3, 3, [item('atlas', 30).ts, item('atlas', 40).ts, item('atlas', 50).ts], 0, 0],
        batch: [[item('atlas', 30).ts, item('atlas', 40).ts], [item('atlas', 30).ts, item('atlas', 40).ts], 2, 1],
        openOnlyState: [['atlas', 'atlas', 'atlas'], 0, 3],
        miss: [0, 0, 0, 'global-only'],
        global: [[item('general', 0).ts, item('general', 1).ts], 29, 98],
      },
    })
  })
})

test('slack:saved --sort channel groups before limiting and --capture-all skips unavailable items', async () => {
  const mixed = [
    item('Jane Doe', 10, 'D0JANE'),
    item('mpdm-zoe--john-1', 50, 'C0GROUP'),
    item('general', 20, 'C0GENERAL'),
    item('atlas', 40),
    item('mpdm-zoe--john-1', 30, 'C0GROUP'),
  ]
  await fixture(
    async ({ invoke, opened, captured }) => {
      await invoke({ sort: 'channel', open: '10' })
      assert({
        given: 'channels, DMs, and a group DM displayed as Amy Doe under --sort channel',
        should: 'order channels first, then group/DM by displayed names, then chronological within each',
        actual: [opened.map((r) => r.item.ts), captured.length],
        expected: [[mixed[3].ts, mixed[2].ts, mixed[4].ts, mixed[1].ts, mixed[0].ts], 0],
      })
    },
    mixed,
    new Map([['C0GROUP', ['Amy Doe']]]),
  )

  await fixture(async ({ invoke, hydrated, captured, opened }) => {
    const result = await invoke({ captureAll: true, open: 'landed' })
    assert({
      given: '28 available items and 1 stale item in a 100-item Saved queue',
      should: 'capture and open all 28 available items, skipping stale, and update remaining',
      actual: [
        hydrated.length,
        captured.length,
        opened.length,
        captured.some((r) => r.item.channel_id === 'C0STALE'),
        result.data?.completed,
        result.data?.remaining,
      ],
      expected: [28, 28, 28, false, 28, 72],
    })
  })
})

test('both Later commands reject invalid flags before fetching and handle type prefixes, group names, and ambiguities', async () => {
  await fixture(async ({ invoke, invokeDay, fetchCalls, captured, opened }) => {
    const invalidChannels = await Promise.all(['', '   ', ' # '].map((channel) => invoke({ channel, captureBatch: 5 })))
    const invalidSort = await invoke({ sort: 'unknown', captureBatch: 5 })
    const conflicts = await Promise.all([
      invoke({ captureAll: true, captureBatch: 2 }),
      invoke({ captureAll: true, open: '2' }),
      invokeDay({ captureAll: true, captureBatch: 2 }),
      invokeDay({ captureAll: true, capture: '1,3' }),
    ])
    assert({
      given: 'empty channels, unknown sort, and conflicting --capture-all flags',
      should: 'fail validation before any Slack fetch or action',
      actual: [
        invalidChannels.every((r) => r.failed),
        invalidSort.failed,
        conflicts.every((r) => r.failed),
        fetchCalls(),
        captured.length,
        opened.length,
      ],
      expected: [true, true, true, 0, 0, 0],
    })
  })

  const typedItems = [
    item('Jane-news', 10, 'C0NEWS'),
    item('Jane Doe', 20, 'D0JANE'),
    item('mpdm-jane--john-1', 30, 'C0GROUP'),
  ]
  await fixture(
    async ({ invoke, invokeDay, captured }) => {
      const results: Record<string, string[]> = {}
      for (const [label, run] of [
        ['saved', invoke],
        ['day', invokeDay],
      ] as const) {
        for (const channel of ['#J*', '@J*', 'J*', 'john.roe, Jane']) {
          captured.length = 0
          await run({ channel, captureAll: true })
          results[`${label}:${channel}`] = captured.map((r) => r.item.channel_id)
        }
      }
      assert({
        given: 'channel (#), DM (@), wildcard, and unordered group-member filters on both commands',
        should: 'capture only matching conversation types consistently',
        actual: results,
        expected: {
          'saved:#J*': ['C0NEWS'],
          'saved:@J*': ['D0JANE'],
          'saved:J*': ['C0NEWS', 'D0JANE', 'C0GROUP'],
          'saved:john.roe, Jane': ['C0GROUP'],
          'day:#J*': ['C0NEWS'],
          'day:@J*': ['D0JANE'],
          'day:J*': ['C0NEWS', 'C0GROUP', 'D0JANE'],
          'day:john.roe, Jane': ['C0GROUP'],
        },
      })
    },
    typedItems,
    new Map([['C0GROUP', ['Jane Doe', 'John Roe']]]),
  )

  const dupes = [item('Jane Doe', 10, 'D0JANE'), item('Jane Doe', 20, 'D0OTHER')]
  await fixture(async ({ invoke, invokeDay, hydrated, captured, opened }) => {
    const savedFail = await invoke({ channel: '@Jane Doe', captureAll: true })
    const dayFail = await invokeDay({ channel: '@Jane Doe', open: '2' })
    const blockedBeforeAction = hydrated.length === 0 && captured.length === 0 && opened.length === 0
    await invoke({ channel: 'D0OTHER', captureAll: true })
    assert({
      given: 'ambiguous exact DM names followed by an explicit channel ID',
      should: 'refuse ambiguous names with ID choices before acting, then accept the explicit ID',
      actual: [
        savedFail.failed && savedFail.message?.includes("--channel 'D0JANE'"),
        dayFail.failed,
        blockedBeforeAction,
        captured.map((r) => r.item.channel_id),
      ],
      expected: [true, true, true, ['D0OTHER']],
    })
  }, dupes)
})

test('slack:saved:day honors day vs --saved-on, explicit capture indexes, and openSavedFiles delegation', async () => {
  const previousDay = { ...item('atlas-api', 40, 'C0API'), ts: '1749913640.000100', date_saved: 1750000040 }
  const items = [
    ...Array.from({ length: 25 }, (_, i) => item('atlas-api', i, 'C0API')),
    item('atlas-design', 40, 'C0DESIGN'),
    item('general', 50, 'C0GENERAL'),
    item(undefined, 60, 'C0STALE'),
    previousDay,
  ]
  await fixture(async ({ invokeDay, captured, opened }) => {
    const byOrigin = await invokeDay({ channel: '#atlas-*', captureAll: true, open: 'landed' })
    const originState = [
      captured.length,
      opened.length,
      captured.every((r) => r.item.channel_name?.startsWith('atlas-') && r.item.ts !== previousDay.ts),
      byOrigin.data?.matched,
    ]
    captured.length = 0
    await invokeDay({ channel: '#atlas-*', captureAll: true, savedOn: true })
    const bySaved = captured.map((r) => r.item.ts)
    captured.length = 0
    await invokeDay({ channel: 'atlas-api', capture: '1,3' })
    const indexed = captured.map((r) => r.item.ts)
    captured.length = 0
    await invokeDay({ channel: 'atlas-design', capture: 'all' })
    const legacyAll = captured.map((r) => r.item.ts)
    assert({
      given: 'day origin filtering, --saved-on, explicit index list, and legacy capture=all',
      should: 'select exact matching items for each mode',
      actual: { originState, bySaved, indexed, legacyAll },
      expected: {
        originState: [26, 26, true, 26],
        bySaved: [previousDay.ts],
        indexed: [items[0].ts, items[2].ts],
        legacyAll: [items[25].ts],
      },
    })
  }, items)

  await fixture(async ({ invoke, invokeDay, output }) => {
    const openedCalls: Array<{ files: readonly string[]; port?: number }> = []
    const captureSpy = spyOn(capture, 'captureLaterItems').mockResolvedValue({
      captured: ['time/2025/W24/06-15/slack_Atlas_Update.md'],
      completed: 1,
      openRows: [],
      openTargets: ['/home/jane/Sky/time/2025/W24/06-15/slack_Atlas_Update.md'],
      skipped: [],
      failures: [],
    })
    const openSpy = spyOn(savedOpener, 'openSavedFiles').mockImplementation(async (files, options) => {
      openedCalls.push({ files: [...files], port: options?.port })
      if (openedCalls.length === 2) throw new Error('browser unavailable')
      return { target: 'browser', opened: files.length }
    })
    try {
      const saved = await invoke({ channel: 'atlas', captureBatch: 1 })
      const day = await invokeDay({ channel: 'atlas', captureBatch: 1 })
      assert({
        given: 'captured files delegated to openSavedFiles where the second open fails',
        should: 'pass notebook-relative paths and warn without failing the command',
        actual: [
          saved.ok,
          day.ok,
          openedCalls,
          output.hasLog('Warning: could not open captured files (browser unavailable)'),
        ],
        expected: [
          true,
          true,
          [
            { files: ['time/2025/W24/06-15/slack_Atlas_Update.md'], port: config.PORT_SERVER },
            { files: ['time/2025/W24/06-15/slack_Atlas_Update.md'], port: config.PORT_SERVER },
          ],
          true,
        ],
      })
    } finally {
      captureSpy.mockRestore()
      openSpy.mockRestore()
    }
  })
})
