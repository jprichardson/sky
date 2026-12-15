import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Lexer, type Tokens } from 'marked'
import { withDayNotebook } from '#commands/all/day/_testNotebook.ts'
import { CommandResult } from '#commands/mod.ts'
import { buildDayRecord } from '#service/handler/day/record.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import VideoDocument from '#shared/models/Video/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import Task from './new.ts'

test('video:new writes a parseable day link for a platform with spaces', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const when = new PlainDateTime('2026-01-27 09:30')
    const created = await new Task().run({
      args: {
        from: 'Jane Doe',
        to: 'Alex Atlas',
        summary: 'Atlas review',
        medium: 'Zoom Clip',
        when,
        category: 'Professional Complete',
        acceptAllReviews: false,
        dryRun: false,
        noAutoTag: true,
        noAutoRel: true,
        fresh: false,
      } as never,
      context,
      tasks,
      rawArgs,
    })
    const dayPath = path.join(context.config.DIR_TIME, dayFile(when.plainDate))
    const day = DayDocument.fromMarkdown(await readFile(dayPath, 'utf8'))
    const entries = day.lists.find((list) => list.title === 'Professional Complete')?.items ?? []
    const links = Lexer.lexInline(entries[0] ?? '').filter((token): token is Tokens.Link => token.type === 'link')
    const relativePath = path.relative(path.dirname(dayPath), created.data!.filePath!)
    const record = await buildDayRecord({
      day: when.plainDate,
      timeDir: context.config.DIR_TIME,
      dayDirPath: path.dirname(dayPath),
      markdownBaseDir: context.config.DIR_BASE,
      ownerNames: ['Alex Atlas'],
    })
    assert({
      given: 'a Zoom Clip captured through the command in an isolated notebook',
      should: 'write a valid link to the saved video and avoid repeating it in Done',
      actual: {
        ok: created.ok,
        entryCount: entries.length,
        hasMediumInPath: relativePath.includes('Zoom Clip_'),
        links: links.map((link) => ({ text: link.text, href: link.href })),
        videos: record.videos.map((v) => v.title),
        done: record.done,
      },
      expected: {
        ok: true,
        entryCount: 1,
        hasMediumInPath: true,
        links: [{ text: 'Atlas review', href: relativePath }],
        videos: ['Atlas review'],
        done: [],
      },
    })
  })
})

test('video:new sends TXT and explicit batch approval through the shared pipeline, then skips the same Loom ID', async () => {
  await withDayNotebook(async ({ context, rawArgs }) => {
    const input = path.join(context.config.DIR_BASE, 'sample.txt')
    const recording = path.join(context.config.DIR_BASE, 'sample.mp4')
    const words = 'Hello Atlas team, here is the complete product demonstration.'
    await writeFile(input, words)
    await writeFile(recording, 'synthetic video bytes')
    const calls: Array<{ name: string; args: Record<string, unknown> }> = []
    const tasks = {
      run: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args })
        return CommandResult.success({
          run: null,
          title: 'Atlas product demonstration',
          body: '## Summary\n\nThe demonstration explains the proposed Atlas product workflow.',
          cleanedText: words,
          rel: [],
          from: null,
          to: null,
        })
      },
    } as never
    const args = {
      url: 'https://www.loom.com/share/11111111111111111111111111111111',
      videoFile: recording,
      fromText: input,
      summary: 'Atlas product demonstration',
      when: new PlainDateTime('2031-04-05 09:30'),
      category: 'Professional Complete',
      acceptAllReviews: true,
      dryRun: false,
      noAutoTag: true,
      noAutoRel: true,
      fresh: false,
    } as never
    const first = await new Task().run({ args, context, tasks, rawArgs })
    const second = await new Task().run({ args, context, tasks, rawArgs })
    assert({
      given: 'a TXT recording import with explicit accept-all and a repeated source URL',
      should: 'use the shared transcript command with the requested policy and avoid a second generation or entry',
      actual: {
        firstOk: first.ok,
        secondOk: second.ok,
        secondAction: second.data?.plan?.action,
        samePath: first.data?.filePath === second.data?.filePath,
        callCount: calls.length,
        firstCallName: calls[0]?.name,
        firstCallFromText: calls[0]?.args.fromText,
        firstCallAcceptAll: calls[0]?.args.acceptAllReviews,
        firstCallWhen: calls[0]?.args.when,
        inputPreserved: await readFile(input, 'utf8'),
      },
      expected: {
        firstOk: true,
        secondOk: true,
        secondAction: 'skip',
        samePath: true,
        callCount: 1,
        firstCallName: 'audio:transcript:summary',
        firstCallFromText: input,
        firstCallAcceptAll: true,
        firstCallWhen: '2031-04-05 09:30',
        inputPreserved: words,
      },
    })
  })
})

test('video:new files a standalone TXT transcript without a source URL or recording', async () => {
  await withDayNotebook(async ({ context, rawArgs }) => {
    const input = path.join(context.config.DIR_BASE, 'Atlas.txt')
    const words = 'Hello Atlas team, here is the complete product demonstration.'
    const when = new PlainDateTime('2031-04-05 09:30')
    await writeFile(input, words)
    const calls: Array<{ name: string; args: Record<string, unknown> }> = []
    const tasks = {
      run: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args })
        return CommandResult.success({
          title: 'Atlas demonstration',
          body: '## Summary\n\nThe recording demonstrates Atlas.',
          cleanedText: words,
          rel: [],
          from: 'Jane Doe',
          to: null,
          time: when.toString(),
        })
      },
    } as never
    const created = await new Task().run({
      args: {
        fromText: input,
        when,
        clock: when.toString(),
        category: 'Professional Complete',
        acceptAllReviews: true,
        dryRun: false,
        noAutoTag: true,
        noAutoRel: true,
        fresh: false,
      } as never,
      context,
      tasks,
      rawArgs,
    })
    const doc = VideoDocument.fromMarkdown(await readFile(created.data!.filePath!, 'utf8'))
    const attachmentsDir = path.join(context.config.DIR_DAY_ATTACHMENTS, dayAttachmentsDir(when.plainDate))
    const savedAttachment = await readFile(path.join(attachmentsDir, doc.attachments[0].file), 'utf8')
    const daily = await readFile(path.join(context.config.DIR_TIME, dayFile(when.plainDate)), 'utf8')
    assert({
      given: 'a standalone TXT video transcript in an isolated notebook',
      should: 'summarize it, retain its transcript, and link the video from the day without requiring a URL',
      actual: {
        ok: created.ok,
        callCount: calls.length,
        callName: calls[0]?.name,
        fromText: calls[0]?.args.fromText,
        fromSrt: calls[0]?.args.fromSrt,
        fromZoomVtt: calls[0]?.args.fromZoomVtt,
        acceptAllReviews: calls[0]?.args.acceptAllReviews,
        clock: calls[0]?.args.clock,
        when: calls[0]?.args.when,
        medium: doc.medium,
        summary: doc.summary,
        videoUrl: doc.videoUrl,
        hasSummaryBody: doc.markdown.includes('## Summary\n\nThe recording demonstrates Atlas.'),
        hasTranscript: doc.markdown.includes(`## Transcript\n\n${words}`),
        attachmentCount: doc.attachments.length,
        savedAttachment,
        linkedInDay: daily.includes('Atlas demonstration'),
      },
      expected: {
        ok: true,
        callCount: 1,
        callName: 'audio:transcript:summary',
        fromText: input,
        fromSrt: undefined,
        fromZoomVtt: undefined,
        acceptAllReviews: true,
        clock: when.toString(),
        when: undefined,
        medium: 'Video',
        summary: 'Atlas demonstration',
        videoUrl: undefined,
        hasSummaryBody: true,
        hasTranscript: true,
        attachmentCount: 1,
        savedAttachment: words,
        linkedInDay: true,
      },
    })
  })
})
