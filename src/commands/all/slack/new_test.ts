import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { withDayNotebook } from '#commands/all/day/_testNotebook.ts'
import MessageDocument from '#shared/models/Message/mod.ts'
import { parseSlackConversation } from '#shared/models/Message/slack/parse.ts'
import { pendingSlackAttachment } from '#shared/models/Message/slack/write.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import currentTimezoneIANA from '#universal/dates/timezones/currentTimezoneIANA.ts'
import Task from './new.ts'

test('slack:new recaptures in place and retains new messages when an attachment is unavailable', async () => {
  await withDayNotebook(async ({ context }) => {
    const when = new PlainDateTime('2026-04-10 09:00')
    const dayPath = path.join(context.config.DIR_TIME, dayFile(when.plainDate))
    await mkdir(path.dirname(dayPath), { recursive: true })
    await writeFile(dayPath, '# 2026-04-10\n\n')
    const first = {
      channelId: 'C0ATLAS',
      ts: '1770000000.000001',
      timeLabel: when.toString(),
      userName: 'Jane Doe',
      text: 'First.',
    }
    const second = { ...first, ts: '1770000000.000002', text: 'Second.' }
    const unexpectedTasks = {
      run() {
        throw new Error('Unexpected task')
      },
    } as never
    const capture = (messages: unknown[]) =>
      new Task().run({
        args: {
          from: 'Jane Doe',
          to: 'John Smith',
          summary: 'Atlas',
          when,
          category: 'Professional Complete',
          link: 'https://atlas.slack.com/archives/C0ATLAS/p1770000000000001',
          slackMessages: JSON.stringify(messages),
          noEditor: true,
          noDayLog: false,
          noAutoTag: true,
          noAutoRel: true,
        } as never,
        rawArgs: { _: [], when: when.toString() },
        context,
        tasks: unexpectedTasks,
      })

    const created = await capture([first])
    const file = path.join(path.dirname(dayPath), created.data!.filePath)
    let doc = MessageDocument.fromMarkdown(await readFile(file, 'utf8'))
    const createdWhen = doc.when?.toString()
    doc = new MessageDocument(
      { ...doc.yaml, custom: 'keep', rel: ['projects/Atlas'] },
      `${doc.markdown}\n## Notes\n\nKeep this note.\n`,
    )
    await writeFile(file, doc.toMarkdown())

    const updated = await capture([first, second])
    const saved = await readFile(file, 'utf8')
    const parsed = MessageDocument.fromMarkdown(saved)
    const repeated = await capture([first, second])
    const afterRepeat = await readFile(file, 'utf8')
    const daily = await readFile(dayPath, 'utf8')

    const pending = await capture([
      first,
      second,
      { ...second, ts: '1770000000.000003', files: [{ id: 'F0MISSING', name: 'report.pdf', error: 'Unavailable' }] },
    ])
    const pendingDoc = MessageDocument.fromMarkdown(await readFile(file, 'utf8'))
    const conversation = parseSlackConversation(pendingDoc.markdown)

    assert({
      given: 'captures through the actual command in an isolated notebook',
      should: 'retain the path, metadata, notes and day link across updates and failures',
      actual: {
        oks: [created.ok, updated.ok, repeated.ok, pending.ok],
        createdWhen,
        samePath: updated.data?.filePath === created.data?.filePath,
        updatedCount: parseSlackConversation(parsed.markdown).messages.length,
        preservedMeta: [parsed.yaml.custom, parsed.yaml.rel, parsed.markdown.includes('Keep this note.')],
        repeatIdempotent: afterRepeat === saved,
        dayLinkCount: daily.split(created.data!.filePath).length - 1,
        pendingCount: conversation.messages.length,
        priorMessagesPreserved:
          JSON.stringify(conversation.messages.slice(0, 2).map((m) => m.markdown)) ===
          JSON.stringify(parseSlackConversation(parsed.markdown).messages.map((m) => m.markdown)),
        hasPendingAttachment: Boolean(pendingSlackAttachment(conversation.attachments[0])),
        pendingMetaPreserved: [
          pendingDoc.yaml.custom,
          pendingDoc.markdown.includes('Keep this note.'),
          pendingDoc.attachments.length,
        ],
        dayFileUnchangedOnPending: (await readFile(dayPath, 'utf8')) === daily,
      },
      expected: {
        oks: [true, true, true, true],
        createdWhen: when.toString(),
        samePath: true,
        updatedCount: 2,
        preservedMeta: ['keep', ['projects/Atlas'], true],
        repeatIdempotent: true,
        dayLinkCount: 1,
        pendingCount: 3,
        priorMessagesPreserved: true,
        hasPendingAttachment: true,
        pendingMetaPreserved: ['keep', true, 0],
        dayFileUnchangedOnPending: true,
      },
    })
  })
})

test('slack:new files a message sent past midnight under the day still open', async () => {
  await withDayNotebook(async ({ context }) => {
    const open = path.join(context.config.DIR_TIME, dayFile('2030-09-26'))
    const next = path.join(context.config.DIR_TIME, dayFile('2030-09-27'))
    for (const [file, ymd, yaml] of [
      [open, '2030-09-26', 'started: "08:00"\n'],
      [next, '2030-09-27', ''],
    ]) {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, `---\n${yaml}tz: ${currentTimezoneIANA()}\n---\n\n# ${ymd}\n\n`)
    }
    const link = 'https://atlas.slack.com/archives/C0ATLAS/p1790000000000001'
    const data = {
      channelId: 'C0ATLAS',
      channelName: 'atlas',
      conversationType: 'channel',
      link,
      message: {
        ts: '1790000000.000001',
        timeLabel: '2030-09-27 00:30',
        userName: 'Jane Doe',
        text: 'Still up.',
        permalink: link,
      },
    }
    const created = await new Task().run({
      args: {
        fromLink: link,
        summary: 'Atlas',
        category: 'Professional Complete',
        noEditor: true,
        noDayLog: false,
        noAutoTag: true,
        noAutoRel: true,
      } as never,
      rawArgs: { _: [] },
      context,
      tasks: {
        async run(name: string) {
          if (name !== 'slack:cli:export') throw new Error(`Unexpected task ${name}`)
          return { ok: true, data }
        },
      } as never,
    })
    const daily = await readFile(open, 'utf8')
    const nextContent = await readFile(next, 'utf8')
    assert({
      given:
        'a linked message sent at 00:30 while the previous day is still open and the next is prepared but unstarted',
      should: 'file it under the open day at 24:30, not the next',
      actual: {
        ok: created.ok,
        has2430Path: created.data?.filePath.includes('24-30_slack_'),
        has2430Entry: daily.includes('24:30 >'),
        openLinkCount: daily.split(created.data!.filePath).length - 1,
        notInNext: !nextContent.includes(created.data!.filePath),
      },
      expected: {
        ok: true,
        has2430Path: true,
        has2430Entry: true,
        openLinkCount: 1,
        notInNext: true,
      },
    })
  })
})
