import type { AgentSlackLaterItem } from '#commands/all/slack/cli/lib/agent-slack/types.ts'
import { assert, test } from '#test'
import {
  backfillMissingMessages,
  laterChannelLabel,
  laterConversationKind,
  laterGroupKey,
  laterIsThreadReply,
  laterItemLink,
  renderLaterRow,
  resolveRowMentions,
  resolveStaleChannels,
} from './list.ts'

const item = (over: Partial<AgentSlackLaterItem>): AgentSlackLaterItem => ({
  channel_id: 'C0123ABCDEF',
  ts: '1750000000.000100',
  ...over,
})

const stripAnsi = (lines: string[]): string[] => lines.map((line) => line.replaceAll(/\u001B\[\d+m/g, ''))

test('laterChannelLabel, laterConversationKind, laterGroupKey, and laterItemLink classify and link items', () => {
  const dm = item({ channel_id: 'D0000000001', channel_name: 'jane.doe' })
  const zebra = item({ channel_id: 'C0000000001', channel_name: 'zebra' })
  const atlas = item({ channel_id: 'C0000000002', channel_name: 'atlas' })
  const unknown = item({ channel_id: 'C0000000003' })
  const group = item({ channel_id: 'G0000000001', channel_name: 'mpdm-alice--bob.smith--carol-1' })
  const keys = [dm, zebra, atlas, unknown, group].map((entry) => laterGroupKey(entry))

  assert({
    given: 'channel, DM, group DM, unknown channel, and root vs reply items',
    should: 'label, classify, sort channels before people before unnamed, and preserve workspace/thread links',
    actual: {
      labels: [
        laterChannelLabel(atlas),
        laterChannelLabel(dm),
        laterChannelLabel(group),
        laterChannelLabel(group, ['Alice Doe', 'Dana Roe', 'Bob Smith']),
        laterChannelLabel(unknown),
      ],
      kinds: [atlas, dm, group, unknown].map(laterConversationKind),
      sortedKeys: [...keys].sort(),
      namedGroupKey: laterGroupKey(group, ['Ann Doe', 'Bo Roe']),
      links: [
        laterItemLink('https://atlas.slack.com', item({})),
        laterItemLink('https://atlas.slack.com', item({ message: { thread_ts: '1750000000.000100' } })),
        laterItemLink('https://atlas.enterprise.slack.com/', item({ message: { thread_ts: '1749999999.000009' } })),
      ],
    },
    expected: {
      labels: ['#atlas', 'jane.doe', 'alice, bob.smith, carol', 'Alice Doe, Dana Roe, Bob Smith', 'C0000000003'],
      kinds: ['channel', 'dm', 'group', 'unknown'],
      sortedKeys: [keys[2], keys[1], keys[4], keys[0], keys[3]],
      namedGroupKey: '1:ann doe, bo roe:G0000000001',
      links: [
        'https://atlas.slack.com/archives/C0123ABCDEF/p1750000000000100',
        'https://atlas.slack.com/archives/C0123ABCDEF/p1750000000000100',
        'https://atlas.enterprise.slack.com/archives/C0123ABCDEF/p1750000000000100?thread_ts=1749999999.000009&cid=C0123ABCDEF',
      ],
    },
  })
})

test('resolveStaleChannels infers dead channel names and marks timestamp duplicates', () => {
  const stale = resolveStaleChannels([
    item({ channel_id: 'C0DEAD00001', ts: '1750000001.000100' }),
    item({ channel_id: 'C0DEAD00001', ts: '1750000002.000100' }),
    item({ channel_id: 'C0LIVE00001', channel_name: 'atlas-updates', ts: '1750000001.000100' }),
    item({ channel_id: 'C0DEAD99999', ts: '1750000003.000100' }),
  ])
  assert({
    given: 'dead channel IDs with and without a same-ts live twin',
    should: 'infer the twin channel name and flag only the twinned timestamp as duplicate',
    actual: [
      stale.get('C0DEAD00001')?.name,
      stale.get('C0DEAD00001')?.duplicateTs.has('1750000001.000100'),
      stale.get('C0DEAD00001')?.duplicateTs.has('1750000002.000100'),
      stale.get('C0DEAD99999')?.name,
    ],
    expected: ['atlas-updates', true, false, undefined],
  })
})

test('renderLaterRow handles hyperlinks, missing bodies, stale twins, thread markers, and due badges', () => {
  const link = 'https://atlas.slack.com/archives/C0123ABCDEF/p1750000000000100'
  const base = {
    item: item({ channel_name: 'general', message: { content: 'hello  world\nsecond line' } }),
    timeLabel: '2026-01-05 09:30',
    link,
  }
  const plain = stripAnsi(renderLaterRow(base, 0, { hyperlinks: false }))
  const linked = stripAnsi(renderLaterRow(base, 0, { hyperlinks: true }))
  const grouped = stripAnsi(renderLaterRow(base, 4, { hyperlinks: false, omitLabel: true, indent: '    ' }))
  const missingBody = stripAnsi(
    renderLaterRow({ item: item({ channel_name: 'general' }), timeLabel: '09:30', link }, 1, { hyperlinks: false }),
  )
  const emptyBody = stripAnsi(
    renderLaterRow({ item: item({ channel_name: 'general', message: { content: '' } }), timeLabel: '09:30', link }, 1, {
      hyperlinks: false,
    }),
  )
  const replyHead = stripAnsi(
    renderLaterRow(
      {
        item: item({ channel_name: 'general', message: { content: 'ok', thread_ts: '1749990000.000100' } }),
        timeLabel: '09:30',
        link,
      },
      0,
      { hyperlinks: false },
    ),
  )[0]
  const parentHead = stripAnsi(
    renderLaterRow(
      {
        item: item({
          channel_name: 'general',
          message: { content: 'ok', thread_ts: '1750000000.000100', reply_count: 3 },
        }),
        timeLabel: '09:30',
        link,
      },
      0,
      { hyperlinks: false },
    ),
  )[0]
  const overdueHead = stripAnsi(
    renderLaterRow({ ...base, dueLabel: '2026-06-14 09:00', overdue: true }, 0, { hyperlinks: false }),
  )[0]
  const stale = resolveStaleChannels([
    item({ channel_id: 'C0DEAD00001', ts: '1750000001.000100' }),
    item({ channel_id: 'C0LIVE00001', channel_name: 'atlas-updates', ts: '1750000001.000100' }),
  ])
  const staleHead = stripAnsi(
    renderLaterRow(
      { item: item({ channel_id: 'C0DEAD00001', ts: '1750000001.000100' }), timeLabel: '09:30', link },
      0,
      { stale, hyperlinks: false },
    ),
  )[0]

  assert({
    given: 'rows covering plain/OSC-8 links, grouped mode, missing bodies, threads, due badges, and stale twins',
    should: 'collapse snippets, wrap OSC-8 links when enabled, and include the right status markers',
    actual: {
      plainLines: [plain.length, plain[1].trim(), plain[2].trim()],
      linkedLines: [linked.length, linked[0].includes(`]8;;${link}`)],
      groupedOmitsChannel: !grouped[0].includes('#general'),
      missingPlaceholders: [missingBody[1].includes('no preview'), emptyBody[1].includes('no text')],
      threadMarkers: [
        replyHead.includes('thread reply'),
        !parentHead.includes('thread reply') && parentHead.includes('3'),
      ],
      dueAndStale: [
        overdueHead.includes('! due 2026-06-14 09:00'),
        !plain[0].includes('due '),
        staleHead.includes('#atlas-updates') && staleHead.includes('duplicate'),
      ],
    },
    expected: {
      plainLines: [3, 'hello world second line', link],
      linkedLines: [2, true],
      groupedOmitsChannel: true,
      missingPlaceholders: [true, true],
      threadMarkers: [true, true],
      dueAndStale: [true, true, true],
    },
  })
})

test('backfillMissingMessages hydrates only bodyless live rows and discards mismatched timestamps', async () => {
  const reply = item({ channel_name: 'general', ts: '1750000010.000100' })
  const hasBody = item({ channel_name: 'general', ts: '1750000020.000100', message: { content: 'kept' } })
  const deadId = item({ ts: '1750000030.000100' })
  const wrongTs = item({ channel_name: 'general', ts: '1750000040.000100' })
  const gone = item({ channel_name: 'general', ts: '1750000050.000100' })
  const rows = [reply, hasBody, deadId, wrongTs, gone].map((entry) => ({
    item: entry,
    link: laterItemLink('https://atlas.slack.com', entry),
  }))
  const originalLinks = rows.map((row) => row.link)

  const fetched: string[] = []
  await backfillMissingMessages(rows, async (link) => {
    fetched.push(link)
    if (link === originalLinks[0]) {
      return {
        channel_id: 'C0123ABCDEF',
        ts: '1750000010.000100',
        content: 'threaded answer',
        thread_ts: '1749999999.000100',
      }
    }
    if (link === originalLinks[3]) {
      return { channel_id: 'C0123ABCDEF', ts: '1750000099.000100', content: 'someone else' }
    }
    return undefined
  })

  assert({
    given: 'hydrated, bodyless, dead-id, wrong-ts, and missing rows',
    should: 'fetch only live bodyless rows, update thread links, preserve existing bodies, and drop wrong timestamps',
    actual: {
      fetched: fetched.sort(),
      reply: [reply.message?.content, laterIsThreadReply(reply), rows[0].link],
      untouched: [hasBody.message?.content, wrongTs.message, gone.message],
    },
    expected: {
      fetched: [originalLinks[0], originalLinks[3], originalLinks[4]],
      reply: [
        'threaded answer',
        true,
        'https://atlas.slack.com/archives/C0123ABCDEF/p1750000010000100?thread_ts=1749999999.000100&cid=C0123ABCDEF',
      ],
      untouched: ['kept', undefined, undefined],
    },
  })
})

test('resolveRowMentions substitutes user, channel, and usergroup mentions in place', async () => {
  const mentioned = item({
    channel_name: 'general',
    message: { content: 'thanks @U0123ABCDEF — see <#C0456ATLASX> and <!subteam^S0789TEAMAB>' },
  })
  const unknown = item({ channel_name: 'general', ts: '1750000001.000100', message: { content: 'ping @U0999MISSING' } })
  const bodyless = item({ channel_name: 'general', ts: '1750000002.000100' })

  const asked: Record<string, string[]> = {}
  await resolveRowMentions([{ item: mentioned }, { item: unknown }, { item: bodyless }], 'https://atlas.slack.com', {
    users: async (ids) => {
      asked.users = ids.sort()
      return new Map([['U0123ABCDEF', 'Jane Smith']])
    },
    channels: async (ids) => {
      asked.channels = ids
      return new Map([['C0456ATLASX', 'atlas-updates']])
    },
    usergroups: async (ids) => {
      asked.usergroups = ids
      return new Map([['S0789TEAMAB', 'atlas-core']])
    },
  })

  assert({
    given: 'rows with resolvable mentions, an unknown user ID, and a bodyless row',
    should: 'batch each ID family, replace resolved mentions, and leave unknown IDs and bodyless rows intact',
    actual: {
      asked,
      mentioned: mentioned.message?.content,
      unknown: unknown.message?.content,
      bodyless: bodyless.message,
    },
    expected: {
      asked: { users: ['U0123ABCDEF', 'U0999MISSING'], channels: ['C0456ATLASX'], usergroups: ['S0789TEAMAB'] },
      mentioned: 'thanks @Jane Smith — see #atlas-updates and @atlas-core',
      unknown: 'ping @U0999MISSING',
      bodyless: undefined,
    },
  })
})
