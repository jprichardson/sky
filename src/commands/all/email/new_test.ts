import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { withDayNotebook } from '#commands/all/day/_testNotebook.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import EmailDocument from '#shared/models/Email/mod.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import Task from './new.ts'

test('email:new keeps same-minute threads separate and recaptures only a matching identity', async () => {
  await withDayNotebook(async ({ context, tasks, rawArgs }) => {
    const when = new PlainDateTime('2026-04-10 09:00')
    const dayPath = path.join(context.config.DIR_TIME, dayFile(when.plainDate))
    await mkdir(path.dirname(dayPath), { recursive: true })
    await writeFile(dayPath, '# 2026-04-10\n\n')

    const capture = async (extra: Record<string, unknown>) => {
      const result = await new Task().run({
        args: {
          from: 'Jane Doe',
          to: 'John Smith',
          subject: 'Weekly planning',
          summary: 'Atlas planning',
          when,
          category: 'Professional Complete',
          noEditor: true,
          ...extra,
        } as never,
        context,
        tasks,
        rawArgs,
      })
      if (!result.ok || !result.data) throw new Error(result.message ?? 'email:new failed')
      return result.data.filePath
    }
    const read = (file: string) => readFile(path.join(path.dirname(dayPath), file), 'utf8')

    const first = await capture({ threadId: '101', follow: 'atlas-first', markdown: 'First thread.' })
    const firstDoc = EmailDocument.fromMarkdown(await read(first))
    await writeFile(
      path.join(path.dirname(dayPath), first),
      new EmailDocument(
        { ...firstDoc.yaml, tags: 'first-only', attachments: [{ file: 'first.pdf' }] },
        firstDoc.markdown,
      ).toMarkdown(),
    )
    const firstBefore = await read(first)

    // Even identical subjects and filenames must not make different threads the same capture.
    const second = await capture({ threadId: '102', follow: 'atlas-second', markdown: 'Second thread.' })
    const secondDoc = EmailDocument.fromMarkdown(await read(second))
    await writeFile(
      path.join(path.dirname(dayPath), second),
      new EmailDocument({ ...secondDoc.yaml, custom: 'keep', tags: 'planning' }, secondDoc.markdown).toMarkdown(),
    )
    const secondAgain = await capture({
      threadId: '102',
      follow: 'atlas-second',
      summary: 'Updated title',
      markdown: 'Second thread updated.',
    })
    const updated = EmailDocument.fromMarkdown(await read(second))

    // Existing follow IDs identify captures written before threadId was stored.
    const legacyDoc = EmailDocument.fromMarkdown(firstBefore)
    delete legacyDoc.yaml.threadId
    await writeFile(path.join(path.dirname(dayPath), first), legacyDoc.toMarkdown())
    const legacyMatch = await capture({ threadId: '101', follow: 'atlas-first', markdown: 'First thread updated.' })
    const followOnly = await capture({ follow: 'atlas-third', markdown: 'Legacy follow.' })
    const followOnlyAgain = await capture({ follow: 'atlas-third', markdown: 'Legacy follow updated.' })

    // A missing identity is not evidence that another capture may be replaced.
    const anonymous = await capture({ markdown: 'Manual email.' })
    const anotherAnonymous = await capture({ markdown: 'Another manual email.' })

    const daily = DayDocument.fromMarkdown(await readFile(dayPath, 'utf8'))
    const key = '09:00 > Jane Doe to John Smith Email'
    const allFiles = [first, second, followOnly, anonymous, anotherAnonymous]
    const allNonEmpty = (await Promise.all(allFiles.map(read))).every((body) => body.length > 0)

    assert({
      given: 'different threads and repeated captures from one sender at the same minute',
      should: 'keep each email, its stable file path, metadata and separate day link',
      actual: {
        distinctFirstSecond: first !== second,
        firstPreservedOnSecond: (await read(first)).includes('First thread updated.'),
        secondHadCleanInitialMeta: secondDoc.yaml.tags === null && secondDoc.attachments.length === 0,
        secondRecapturedInPlace: secondAgain === second,
        updatedMeta: [
          updated.yaml.threadId,
          updated.yaml.custom,
          updated.yaml.tags,
          updated.markdown.includes('Second thread updated.'),
        ],
        legacyMatched: legacyMatch === first,
        followOnlyMatched: followOnlyAgain === followOnly,
        anonymousDistinct: anonymous !== anotherAnonymous,
        daySlots: [key, `${key} (2)`, `${key} (3)`, `${key} (4)`, `${key} (5)`].map(
          (slot) => daily.getCompleteItem(slot)?.path,
        ),
        allNonEmpty,
      },
      expected: {
        distinctFirstSecond: true,
        firstPreservedOnSecond: true,
        secondHadCleanInitialMeta: true,
        secondRecapturedInPlace: true,
        updatedMeta: ['102', 'keep', 'planning', true],
        legacyMatched: true,
        followOnlyMatched: true,
        anonymousDistinct: true,
        daySlots: allFiles,
        allNonEmpty: true,
      },
    })
  })
})
