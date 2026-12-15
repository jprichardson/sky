import { spyOn } from 'bun:test'
import * as agentSlack from '#commands/all/slack/lib/agentSlack.ts'
import * as resolveNames from '#commands/all/slack/lib/resolveNames.ts'
import * as slackApi from '#commands/all/slack/lib/slack-api.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import * as config from '#config'
import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import Task from './mod.ts'

test('Slack CLI export carries remote URLs and pending source links into root and reply files', async () => {
  const root = {
    channel_id: 'C0ATLAS',
    ts: '1770000000.000001',
    author: { user_id: 'U0AUTHOR' },
    content: '',
    files: [
      {
        name: 'Atlas slides',
        mode: 'external',
        path: '/tmp/mock-slack/F0DECK.download-error.txt',
        error: 'Downloaded HTML instead of file',
      },
    ],
  }
  const reply = {
    ...root,
    ts: '1770090000.000001',
    files: [
      { name: 'report.pdf', path: '/tmp/mock-slack/F0REPORT.download-error.txt', error: 'Unauthorized' },
      {
        name: 'Atlas slides',
        mode: 'external',
        path: '/tmp/mock-slack-reply/F0DECK.download-error.txt',
        error: 'Reply download failed',
      },
    ],
  }
  const lookupIds: string[] = []
  const spies = [
    spyOn(agentSlack, 'runAgentSlack').mockImplementation(async (args) => ({
      success: true,
      code: 0,
      stderr: '',
      stdout: JSON.stringify(
        args[1] === 'get' ? { message: root, thread: { ts: root.ts, length: 2 } } : { messages: [root, reply] },
      ),
    })),
    spyOn(slackApi, 'slackApiCall').mockImplementation(async (_workspace, method, params) => {
      if (method === 'chat.getPermalink') {
        return { permalink: 'https://atlas.slack.com/archives/C0ATLAS/p1770000000000001' }
      }
      if (method !== 'files.info') throw new Error(`Unexpected Slack API method: ${method}`)
      lookupIds.push(String(params?.file))
      if (params?.file === 'F0REPORT') return undefined
      return { file: { id: params?.file, is_external: true, external_url: 'https://example.com/slides/atlas' } }
    }),
    spyOn(resolveNames, 'resolveUserNames').mockResolvedValue(new Map([['U0AUTHOR', 'Jane Doe']])),
    spyOn(resolveNames, 'resolveChannelInfo').mockResolvedValue({ name: 'atlas', detectedType: 'channel' }),
    spyOn(resolveNames, 'resolveChannelNames').mockResolvedValue(new Map()),
    spyOn(resolveNames, 'resolveUsergroupNames').mockResolvedValue(new Map()),
    spyOn(resolveNames, 'resolveUserName').mockResolvedValue('Jane Doe'),
  ]
  try {
    const now = new ZonedDateTime(new PlainDateTime('2026-04-10T09:00:00'), 'UTC')
    const result = await new Task().run({
      args: { link: 'https://atlas.slack.com/archives/C0ATLAS/p1770000000000001', workspace: undefined, debug: false },
      context: CommandContext.test(config, { systemNow: now, notebookNow: now }),
      tasks: null as never,
      rawArgs: { _: [] },
    })
    const files = result.data?.thread?.replies[0]?.files
    assert({
      given: 'compact root and thread payloads containing failed remote and hosted downloads',
      should: 'restore URLs once per provider ID and retain each message’s own file paths and source links',
      actual: {
        ok: result.ok,
        lookupIds,
        rootFile: result.data?.message.files?.[0]
          ? {
              id: result.data.message.files[0].id,
              externalUrl: result.data.message.files[0].externalUrl,
              path: result.data.message.files[0].path,
            }
          : undefined,
        replyFiles: files?.map((f) => ({
          id: f.id,
          externalUrl: f.externalUrl,
          sourceUrl: f.sourceUrl,
          path: f.path,
          error: f.error,
        })),
      },
      expected: {
        ok: true,
        lookupIds: ['F0DECK', 'F0REPORT'],
        rootFile: {
          id: 'F0DECK',
          externalUrl: 'https://example.com/slides/atlas',
          path: root.files[0].path,
        },
        replyFiles: [
          {
            id: 'F0REPORT',
            externalUrl: undefined,
            sourceUrl: 'https://atlas.slack.com/archives/C0ATLAS/p1770090000000001',
            path: reply.files[0].path,
            error: reply.files[0].error,
          },
          {
            id: 'F0DECK',
            externalUrl: 'https://example.com/slides/atlas',
            sourceUrl: 'https://atlas.slack.com/archives/C0ATLAS/p1770090000000001',
            path: reply.files[1].path,
            error: 'Reply download failed',
          },
        ],
      },
    })
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
})
