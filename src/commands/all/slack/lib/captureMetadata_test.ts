import { spyOn } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import * as audioLib from '#commands/all/audio/transcript/lib/audio.ts'
import * as glossaryLib from '#commands/all/audio/transcript/lib/glossary.ts'
import { withDayNotebook } from '#commands/all/day/_testNotebook.ts'
import MergeTask from '#commands/all/slack/follow/message/merge.ts'
import FollowTask from '#commands/all/slack/follow/message/mod.ts'
import SplitTask from '#commands/all/slack/follow/message/split.ts'
import NewTask from '#commands/all/slack/new.ts'
import * as autoRel from '#lib/notebook/enrich/autoRel.ts'
import * as autoTag from '#lib/notebook/enrich/autoTag.ts'
import * as summarize from '#lib/notebook/enrich/summarize.ts'
import Follow from '#shared/models/Follow/mod.ts'
import MessageDocument from '#shared/models/Message/mod.ts'
import { parseSlackConversation } from '#shared/models/Message/slack/parse.ts'
import { pendingSlackAttachment } from '#shared/models/Message/slack/write.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'

test('Slack capture commands classify speech before allocating titles and preserve explicit metadata', async () => {
  await withDayNotebook(async ({ context }) => {
    const { DIR_BASE, DIR_TIME, DIR_USER_DATA } = context.config
    const words = ['Atlas release accountability.', 'Widget handoff review.']
    const summary = 'Atlas release accountability and Widget handoff'
    const classified = { summaries: [] as string[], tags: [] as unknown[], rel: [] as unknown[] }
    let recognitions = 0
    const includesSpeech = (body: string) => words.every((word) => body.includes(word))

    const spies = [
      spyOn(summarize, 'summarizeTranscript').mockImplementation(async (body) => {
        if (!includesSpeech(body)) throw new Error(`Missing speech in summarize input: ${body}`)
        classified.summaries.push(body)
        return summary
      }),
      spyOn(autoTag, 'autoTagMessage').mockImplementation(async (input) => {
        if (!includesSpeech(input.body ?? '')) throw new Error(`Missing speech in autoTag input: ${input.body}`)
        classified.tags.push(input)
        return 'Work/Planning'
      }),
      spyOn(autoRel, 'autoRelMessage').mockImplementation(async (input) => {
        if (!includesSpeech(input.body ?? '')) throw new Error(`Missing speech in autoRel input: ${input.body}`)
        classified.rel.push(input)
        return ['projects/Atlas']
      }),
      spyOn(glossaryLib, 'loadGlossary').mockResolvedValue(null),
      spyOn(audioLib, 'transcribeAudio').mockImplementation(async () => {
        recognitions++
        return { text: words[1] }
      }),
    ]

    try {
      const when = new PlainDateTime('2026-04-10 09:00')
      for (const label of ['2026-04-10 09:00', '2026-04-11 10:00']) {
        const day = new PlainDateTime(label).plainDate
        const file = path.join(DIR_TIME, dayFile(day))
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, `# ${day}\n\n`)
      }
      // Follows stamp their records with the notebook clock, which needs a started day: today's.
      const today = new PlainDate()
      const todayFile = path.join(DIR_TIME, dayFile(today))
      await mkdir(path.dirname(todayFile), { recursive: true })
      await writeFile(todayFile, `---\nstarted: 06:00\ntz: America/Chicago\n---\n\n# ${today.ymd}\n\n`)
      await mkdir(DIR_USER_DATA, { recursive: true })

      const exports = new Map<string, any>()
      let sequence = 0
      const makeExport = async () => {
        const key = ++sequence
        const channelId = `C0MOCK${key}`
        const ts = `177000000${key}.000001`
        const link = `https://atlas.slack.com/archives/${channelId}/p${ts.replace('.', '')}`
        const nativeFile = path.join(DIR_USER_DATA, `native-${key}.m4a`)
        const recognizedFile = path.join(DIR_USER_DATA, `recognized-${key}.m4a`)
        await writeFile(nativeFile, `native recording ${key}`)
        await writeFile(recognizedFile, `recognition recording ${key}`)
        const data = {
          link,
          channelId,
          channelName: `atlas-${key}`,
          conversationType: 'channel',
          messageTs: ts,
          threadTs: ts,
          message: {
            ts,
            timeLabel: when.toString(),
            userName: 'Jane Doe',
            text: 'One quick question.',
            permalink: link,
            files: [
              {
                id: `F0NATIVE${key}`,
                path: nativeFile,
                name: 'native.m4a',
                voiceMemo: { workspaceUrl: 'https://atlas.slack.com', transcript: words[0] },
              },
            ],
          },
          thread: {
            replies: [
              {
                ts: `177009000${key}.000002`,
                timeLabel: '2026-04-11 10:00',
                userName: 'John Smith',
                text: '',
                files: [
                  {
                    id: `F0RECOGNIZED${key}`,
                    path: recognizedFile,
                    name: 'reply.m4a',
                    voiceMemo: { workspaceUrl: 'https://atlas.slack.com' },
                  },
                ] as Array<Record<string, unknown>>,
              },
            ],
          },
        }
        exports.set(link, data)
        return data
      }

      const tasks = {
        run: async (name: string, args: Record<string, any>) => {
          if (name === 'slack:cli:export') return { ok: true, data: exports.get(args.link) }
          if (name !== 'slack:new') throw new Error(`Unexpected task: ${name}`)
          return new NewTask().run({
            args: {
              category: 'Professional Complete',
              noDayLog: false,
              noAutoTag: false,
              noAutoRel: false,
              ...args,
            } as never,
            rawArgs: { _: [], when: args.when.toString() },
            context,
            tasks: tasks as never,
          })
        },
      } as never

      for (const mode of ['direct', 'explicit', 'follow', 'smart', 'archive', 'merge'] as const) {
        const data = await makeExport()
        if (mode === 'smart') {
          data.thread.replies[0].files.push(
            {
              id: 'F0DECK',
              name: 'Atlas slides',
              mode: 'external',
              externalUrl: 'https://example.com/slides/atlas',
              error: 'Downloaded HTML instead of file',
            },
            { id: 'F0REPORT', name: 'report.pdf', error: 'Download failed' },
          )
        }
        const before = {
          summaries: classified.summaries.length,
          tags: classified.tags.length,
          rel: classified.rel.length,
          recognitions,
        }
        let paths: string[]
        let title = summary
        let followSummary: string | undefined
        let followMsgCount: number | undefined

        if (mode === 'direct' || mode === 'explicit') {
          const args = {
            fromLink: data.link,
            when,
            category: 'Professional Complete',
            noEditor: true,
            noDayLog: false,
            noAutoTag: false,
            noAutoRel: false,
            ...(mode === 'explicit'
              ? { summary: 'Curated topic', tags: 'Work/Curated', rel: 'projects/Widget-V2' }
              : {}),
          }
          if (mode === 'explicit') title = 'Curated topic'
          const result = await new NewTask().run({
            args: args as never,
            rawArgs: { _: [], when: when.toString() },
            context,
            tasks,
          })
          if (!result.ok || !result.data) throw new Error(result.message ?? `${mode} failed`)
          paths = [path.join(path.dirname(path.join(DIR_TIME, dayFile(when.plainDate))), result.data.filePath)]
        } else if (mode === 'merge') {
          const other = await makeExport()
          const result = await new MergeTask().run({
            args: { link1: data.link, link2: other.link, link3: undefined, link4: undefined, noEditor: true },
            context,
            tasks,
            rawArgs: { _: [] },
          })
          if (!result.ok || !result.data) throw new Error(result.message ?? 'merge failed')
          paths = result.data.slackFiles.map((file) => path.join(DIR_BASE, file))
          const split = await new SplitTask().run({
            args: { link: other.link },
            context,
            tasks,
            rawArgs: { _: [] },
          })
          if (!split.ok || !split.data) throw new Error(split.message ?? 'split failed')
          followSummary = Follow.fromYaml(await readFile(split.data.file, 'utf8')).summary
        } else {
          const result = await new FollowTask().run({
            args: {
              link: data.link,
              when,
              interval: '10m',
              noEditor: true,
              force: mode !== 'archive',
              check: false,
              landing: false,
              noFollow: false,
              expires: undefined,
            },
            rawArgs: mode === 'follow' ? { _: [], when: when.toString() } : { _: [] },
            context,
            tasks,
          })
          if (!result.ok || !result.data?.file) throw new Error(result.message ?? `${mode} failed`)
          paths = result.data.slackFiles.map((file) => path.join(DIR_BASE, file))
          const follow = Follow.fromYaml(await readFile(result.data.file, 'utf8'))
          followSummary = follow.summary
          followMsgCount = follow.messages.length
        }

        const docs = await Promise.all(
          paths.map(async (file) => MessageDocument.fromMarkdown(await readFile(file, 'utf8'))),
        )
        const smartAttachments = mode === 'smart' ? parseSlackConversation(docs[1].markdown).attachments : undefined

        let repeatedSame = true
        let repeatedRecognitions = recognitions - before.recognitions
        if (mode === 'direct') {
          const file = paths[0]
          const doc = docs[0]
          const edited = new MessageDocument(
            { ...doc.yaml, summary: 'My title', tags: 'Work/Edited' },
            doc.markdown.replace(words[1], 'My corrected transcript.'),
          )
          await writeFile(file, edited.toMarkdown())
          const repeated = await new NewTask().run({
            args: {
              fromLink: data.link,
              when,
              category: 'Professional Complete',
              noEditor: true,
              noDayLog: false,
              noAutoTag: false,
              noAutoRel: false,
            } as never,
            rawArgs: { _: [], when: when.toString() },
            context,
            tasks,
          })
          repeatedSame = repeated.ok && (await readFile(file, 'utf8')) === edited.toMarkdown()
          repeatedRecognitions = recognitions - before.recognitions
        }

        assert({
          given: `Slack capture mode "${mode}"`,
          should: 'classify speech before titles, reuse checkpoints, and preserve curated metadata',
          actual: {
            titles: docs.every((doc) => doc.summary === title && doc.markdown.startsWith(`# ${title}\n`)),
            tags: docs.every((doc) => doc.yaml.tags === (mode === 'explicit' ? 'Work/Curated' : 'Work/Planning')),
            rel: docs.every(
              (doc) =>
                JSON.stringify(doc.yaml.rel) ===
                JSON.stringify(mode === 'explicit' ? 'projects/Widget-V2' : ['projects/Atlas']),
            ),
            hasWords: words.every((word) => docs.some((doc) => doc.markdown.includes(word))),
            recognitions: repeatedRecognitions,
            tagCalls: classified.tags.length - before.tags,
            relCalls: classified.rel.length - before.rel,
            summaryCalls: classified.summaries.length - before.summaries,
            ...(mode === 'merge' ? { followSummary } : {}),
            ...(mode === 'follow' || mode === 'smart' || mode === 'archive' ? { followSummary, followMsgCount } : {}),
            ...(mode === 'smart'
              ? {
                  smartAttachmentCount: smartAttachments!.length,
                  deckHasUrl: smartAttachments!
                    .find((a) => a.id === 'attachment-slack-F0DECK')
                    ?.body.includes('https://example.com/slides/atlas'),
                  reportPending: Boolean(
                    pendingSlackAttachment(smartAttachments!.find((a) => a.id === 'attachment-slack-F0REPORT')!),
                  ),
                  savedAttachments: docs[1].attachments.length,
                }
              : {}),
            ...(mode === 'direct' ? { repeatedSame } : {}),
          },
          expected: {
            titles: true,
            tags: true,
            rel: true,
            hasWords: true,
            recognitions: mode === 'merge' ? 3 : 1,
            tagCalls: mode === 'explicit' ? 0 : 1,
            relCalls: mode === 'explicit' ? 0 : 1,
            summaryCalls: mode === 'explicit' ? 0 : mode === 'merge' ? 2 : 1,
            ...(mode === 'merge' ? { followSummary: summary } : {}),
            ...(mode === 'follow' || mode === 'smart' || mode === 'archive'
              ? { followSummary: title, followMsgCount: mode === 'smart' ? 2 : 1 }
              : {}),
            ...(mode === 'smart'
              ? { smartAttachmentCount: 3, deckHasUrl: true, reportPending: true, savedAttachments: 1 }
              : {}),
            ...(mode === 'direct' ? { repeatedSame: true } : {}),
          },
        })
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})
