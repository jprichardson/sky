import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { TranscriptRun } from '#commands/all/audio/transcript/lib/transcriptRun.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import type { BufferedOutput } from '#commands/lib/output/BufferedOutput.ts'
import type { MultiselectAtPrompt, Prompter } from '#commands/lib/prompt/Prompter.ts'
import { UnattendedPrompter } from '#commands/lib/prompt/UnattendedPrompter.ts'
import * as config from '#config'
import { makeTempDir } from '#shared/fs/mod.ts'
import JournalDocument from '#shared/models/Journal/document/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { assert, test } from '#test'
import { Instant, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  fileRecordedJournal,
  type RecordedJournalKind,
  recordedJournalPlan,
  recordingTypeMenu,
} from './recordedJournal.ts'
import { sectionsFromStarts } from './recordedSections.ts'

const WHEN = new PlainDateTime('2031-03-16 08:00')
const NOW = new ZonedDateTime('2031-03-16 09:12:34', 'UTC')
const SPEECH = 'I slept well last night. Jane Doe helped me with Atlas. I feel rested after walking.'
const SECTIONS = [
  { heading: 'Sleep', body: 'I slept well last night.', words: 5 },
  { heading: 'Help with Atlas', body: 'Jane Doe helped me with Atlas.', words: 6 },
  { heading: 'Walking', body: 'I feel rested after walking.', words: 5 },
]
const GROUPS = [
  { title: 'Rest', summary: 'Sleep and walking helped.', journalType: 'Health', sections: [0, 2] },
  { title: 'Support', summary: 'Grateful for help with Atlas.', journalType: 'Gratitude', sections: [1] },
]

async function fixture(answer: string[] | null = ['Health', 'Gratitude'], kind: RecordedJournalKind = 'Audio') {
  const base = await makeTempDir({ prefix: 'sky-recorded-journal-' })
  const source = path.join(base, { Audio: 'recording.m4a', Video: 'recording.mp4', Transcript: 'recording.vtt' }[kind])
  await writeFile(source, 'synthetic audio bytes')
  const calls: string[] = []
  let review: MultiselectAtPrompt | undefined
  // What the review answers: the picks (null cancels), at its own time unless `when` corrects it.
  const reply: { answer: string[] | null; when?: string; assignments?: Record<string, string | null> } = { answer }
  const quiet = new UnattendedPrompter()
  const prompt: Prompter = {
    interactive: true,
    text: quiet.text,
    confirm: quiet.confirm,
    select: quiet.select,
    form: quiet.form,
    place: quiet.place,
    multiselect: quiet.multiselect,
    multiselectAt: async (value) => {
      calls.push('review')
      review = value
      return (
        reply.answer && {
          values: reply.answer,
          when: reply.when ?? value.when,
          ...(reply.assignments ? { assignments: reply.assignments } : {}),
        }
      )
    },
  }
  const context = CommandContext.test(
    {
      ...config,
      DIR_BASE: base,
      DIR_TIME: path.join(base, 'time'),
      DIR_DAY_ATTACHMENTS: path.join(base, 'attachments'),
    },
    { notebookNow: NOW, systemNow: NOW },
  ).fork({ prompt })
  const run = await TranscriptRun.forFile(source, {
    dir: path.join(base, 'runs'),
    now: () => NOW.plainDateTime.toString(),
  })
  const models: NonNullable<Parameters<typeof fileRecordedJournal>[1]> = {
    now: () => Instant.from('2031-03-16T09:12:34Z'),
    organize: async (text) => {
      calls.push('organize')
      assert({ given: 'the organization stage', should: 'receive the corrected words', actual: text, expected: SPEECH })
      return { title: 'Rest And Help With Atlas', summary: 'A good day.', sections: SECTIONS }
    },
    menu: async () => [
      { name: 'Health', count: 3 },
      { name: 'Gratitude', count: 2 },
    ],
    suggest: async () => {
      calls.push('suggest')
      return { groups: structuredClone(GROUPS) }
    },
    group: async (_sections, selected) => {
      calls.push(`group:${selected.join(',')}`)
      return {
        groups: [
          { title: 'Health', summary: 'Sleep and walking helped.', sections: [0, 2] },
          { title: 'Help With The Atlas Project', summary: 'Jane Doe helped.', sections: [1] },
        ],
      }
    },
    polish: async (sections) => {
      calls.push('polish')
      return { sections, fallbackCount: 0 }
    },
    name: async (entries) => {
      calls.push('name')
      assert({
        given: 'split entries',
        should: 'name each from only its own words',
        actual: entries.map((entry) => entry.content),
        expected: [SECTIONS[0].body + '\n\n' + SECTIONS[2].body, SECTIONS[1].body],
      })
      return [
        { fileName: '0', summary: 'Feeling Rested After Sleep And Walking' },
        { fileName: '1', summary: 'Grateful For Help With Atlas Today' },
      ]
    },
    tags: async () => undefined,
    rel: async () => undefined,
    scope: async (_names, entry) => (entry.body.includes('Jane Doe') ? ['Jane Doe'] : []),
  }
  const options: Parameters<typeof fileRecordedJournal>[0] = {
    kind,
    source,
    cleanedText: SPEECH,
    rel: ['Jane Doe'],
    when: WHEN,
    run,
    context,
    split: 'auto',
    reviewTypes: true,
  }
  return { base, source, calls, review: () => review, reply, models, options }
}

test('sections are cut from the corrected recording without rewriting or losing any words', () => {
  const text = 'A thought.\n\nAnother thought, then a return. Last thought.'
  const sections = sectionsFromStarts(text, [
    { heading: 'First', firstWords: 'A thought.' },
    { heading: 'Raw Transcript', firstWords: 'Another thought, then' },
    { heading: 'Last', firstWords: 'Last thought.' },
  ])!
  assert({
    given: 'model-selected boundaries',
    should: 'slice the original text and keep downstream-safe headings',
    actual: [sections.map((section) => section.body).join(' '), sections[1].heading],
    expected: [text.replace(/\s+/g, ' '), 'Raw'],
  })
  assert({
    given: 'an invented boundary or a missing opening',
    should: 'reject the plan instead of dropping speech',
    actual: [
      sectionsFromStarts(text, [{ heading: 'Missing', firstWords: 'Not said.' }]),
      sectionsFromStarts(text, [{ heading: 'Late', firstWords: 'Last thought.' }]),
    ],
    expected: [undefined, undefined],
  })
})

test('audio and video journals review suggested types, reunite returning topics, name each entry and keep one recording', async () => {
  for (const kind of ['Audio', 'Video', 'Transcript'] as const) {
    const f = await fixture(undefined, kind)
    const attachment = `2031-03-16_091234_Rest-And-Help-With-Atlas${path.extname(f.source)}`
    try {
      const result = await fileRecordedJournal(f.options, f.models)
      const files = result.data?.files ?? []
      const docs = await Promise.all(
        files.map(async (file) => JournalDocument.fromMarkdown(await readFile(file, 'utf8'))),
      )
      const attachments = path.join(f.options.context.config.DIR_DAY_ATTACHMENTS, dayAttachmentsDir(WHEN.plainDate))
      assert({
        given: 'two detected types with a return to Health later in the recording',
        should: 'review before naming and save each complete entry',
        actual: [result.ok, f.calls, f.review()?.initial, docs.map((doc) => doc.yaml['summary'])],
        expected: [
          true,
          ['organize', 'suggest', 'review', 'polish', 'name'],
          ['Health', 'Gratitude'],
          ['Feeling Rested After Sleep And Walking', 'Grateful For Help With Atlas Today'],
        ],
      })
      assert({
        given: 'the saved journals',
        should: 'keep the original audio once and scope related people per entry',
        actual: [
          files.map((file) => path.basename(file)),
          docs.map((doc) => doc.yaml['rel']),
          await readdir(attachments),
          docs.map((doc) => doc.attachments[0]?.file),
        ],
        expected: [
          ['Health_Feeling-Rested-After-Sleep-And-Walking.md', 'Gratitude_Grateful-For-Help-With-Atlas-Today.md'],
          [undefined, ['Jane Doe']],
          [attachment],
          [attachment, attachment],
        ],
      })
      assert({
        given: 'filing completed',
        should: 'preserve the source and every spoken section, then remove retry data',
        actual: [
          await readFile(f.source, 'utf8'),
          docs[0].markdown.includes(SECTIONS[0].body) && docs[0].markdown.includes(SECTIONS[2].body),
          docs[1].markdown.includes(SECTIONS[1].body),
          await f.options.run.get('journal'),
        ],
        expected: ['synthetic audio bytes', true, true, null],
      })
    } finally {
      await rm(f.base, { recursive: true, force: true })
    }
  }
})

test('edited journal types reach saved files and tags and survive a partially filed retry', async () => {
  for (const kind of ['Audio', 'Video', 'Transcript'] as const) {
    const f = await fixture(['Atlas Notes', 'gratitude'], kind)
    try {
      f.models.group = async (_sections, selected) => {
        f.calls.push(`group:${selected.join(',')}`)
        return {
          groups: [
            { title: 'Atlas Notes', summary: 'Sleep and walking helped.', sections: [0, 2] },
            { title: 'Gratitude', summary: 'Grateful for help with Atlas.', sections: [1] },
          ],
        }
      }
      let enrichments = 0
      f.models.tags = async () => {
        if (++enrichments === 2) throw new Error('Synthetic interrupted enrichment')
        return undefined
      }
      const first = await fileRecordedJournal(f.options, f.models)
      const checkpoint = (await f.options.run.get('journal'))?.data
      f.models.tags = async () => undefined
      const retry = await fileRecordedJournal(f.options, f.models)
      const files = retry.data?.files ?? []
      const docs = await Promise.all(
        files.map(async (file) => JournalDocument.fromMarkdown(await readFile(file, 'utf8'))),
      )
      assert({
        given: 'a suggested type changed to a new name before filing stops after its first entry',
        should: 'resume with the chosen names in filenames and tags, without asking or regrouping again',
        actual: [
          first.ok,
          checkpoint?.selected,
          retry.ok,
          files.map((file) => path.basename(file)),
          docs.map((doc) => String(doc.tags)),
          f.calls,
          SECTIONS.every((section) => docs.filter((doc) => doc.markdown.includes(section.body)).length === 1),
        ],
        expected: [
          false,
          ['Atlas Notes', 'Gratitude'],
          true,
          ['Atlas-Notes_Feeling-Rested-After-Sleep-And-Walking.md', 'Gratitude_Grateful-For-Help-With-Atlas-Today.md'],
          [`Journal/${kind}; Journal/Atlas-Notes`, `Journal/${kind}; Journal/Gratitude`],
          ['organize', 'suggest', 'review', 'group:Atlas Notes,Gratitude', 'polish', 'name'],
          true,
        ],
      })
    } finally {
      await rm(f.base, { recursive: true, force: true })
    }
  }
})

test('unchecked topics remain in a separate journal and empty selections preserve the entire recording', async () => {
  for (const selection of [['Health'], []]) {
    const f = await fixture(selection)
    try {
      if (!selection.length)
        f.models.name = async () => [{ fileName: '0', summary: 'A Restful Day With Helpful Company' }]
      const result = await fileRecordedJournal(f.options, f.models)
      const docs = await Promise.all(
        (result.data?.files ?? []).map(async (file) => JournalDocument.fromMarkdown(await readFile(file, 'utf8'))),
      )
      assert({
        given: `${selection.length} selected types`,
        should: 'keep unchecked speech rather than discarding it',
        actual: [
          result.ok,
          docs.length,
          docs.some((doc) => String(doc.tags).includes('Journal/Misc')),
          SECTIONS.every((section) => docs.filter((doc) => doc.markdown.includes(section.body)).length === 1),
        ],
        expected: [true, selection.length ? 2 : 1, true, true],
      })
    } finally {
      await rm(f.base, { recursive: true, force: true })
    }
  }
})

test('explicit topic assignments merge all sections into one typed journal or route a topic to Misc deterministically', async () => {
  const merged = await fixture(['Health'])
  const separateMisc = await fixture(['Health'])
  try {
    merged.reply.assignments = { Health: 'Health', Gratitude: 'Health' }
    merged.models.name = async (entries) => {
      merged.calls.push('name')
      assert({
        given: 'all suggested topics merged into Health',
        should: 'name one combined entry in spoken order',
        actual: entries.map((entry) => entry.content),
        expected: [SECTIONS.map((section) => section.body).join('\n\n')],
      })
      return [{ fileName: '0', summary: 'Rested After Sleep Walking And Support' }]
    }
    const mergedResult = await fileRecordedJournal(merged.options, merged.models)
    const mergedFiles = mergedResult.data?.files ?? []
    const mergedDocs = await Promise.all(
      mergedFiles.map(async (file) => JournalDocument.fromMarkdown(await readFile(file, 'utf8'))),
    )
    assert({
      given: 'an unchecked topic explicitly merged into Health',
      should: 'create one Health journal with every section in spoken order and skip re-bucketing',
      actual: [
        mergedResult.ok,
        merged.calls,
        mergedFiles.map((file) => path.basename(file)),
        mergedDocs.map((doc) => String(doc.tags)),
        SECTIONS.every((section) => mergedDocs[0].markdown.includes(section.body)),
      ],
      expected: [
        true,
        ['organize', 'suggest', 'review', 'polish', 'name'],
        ['Health_Rested-After-Sleep-Walking-And-Support.md'],
        ['Journal/Audio; Journal/Health'],
        true,
      ],
    })

    separateMisc.reply.assignments = { Health: 'Health', Gratitude: null }
    const miscResult = await fileRecordedJournal(separateMisc.options, separateMisc.models)
    const miscFiles = miscResult.data?.files ?? []
    const miscDocs = await Promise.all(
      miscFiles.map(async (file) => JournalDocument.fromMarkdown(await readFile(file, 'utf8'))),
    )
    assert({
      given: 'an unchecked topic explicitly sent to a separate Misc journal',
      should: 'create Health and Misc journals deterministically without re-bucketing',
      actual: [
        miscResult.ok,
        separateMisc.calls,
        miscFiles.map((file) => path.basename(file)),
        miscDocs.map((doc) => String(doc.tags)),
      ],
      expected: [
        true,
        ['organize', 'suggest', 'review', 'polish', 'name'],
        ['Health_Feeling-Rested-After-Sleep-And-Walking.md', 'Misc_Grateful-For-Help-With-Atlas-Today.md'],
        ['Journal/Audio; Journal/Health', 'Journal/Audio; Journal/Misc'],
      ],
    })
  } finally {
    await rm(merged.base, { recursive: true, force: true })
    await rm(separateMisc.base, { recursive: true, force: true })
  }
})

test('adding an extra journal type re-buckets while folding unplaced sections into their assigned type instead of Misc', async () => {
  const f = await fixture(['Atlas Notes', 'Leadership'])
  try {
    f.reply.assignments = { Health: 'Atlas Notes', Gratitude: 'Atlas Notes' }
    f.models.group = async (_sections, selected) => {
      f.calls.push(`group:${selected.join(',')}`)
      return {
        groups: [
          { title: 'Leadership', summary: 'Leading on Atlas.', sections: [1] },
          { title: 'Leftover Rest', summary: 'Sleep and walking.', sections: [0, 2] },
        ],
      }
    }
    f.models.name = async (entries) => {
      f.calls.push('name')
      return entries.map((entry, index) => ({
        fileName: entry.fileName,
        summary: index === 0 ? 'Rested Notes For Atlas' : 'Leading With Support',
      }))
    }
    const result = await fileRecordedJournal(f.options, f.models)
    const files = result.data?.files ?? []
    const docs = await Promise.all(
      files.map(async (file) => JournalDocument.fromMarkdown(await readFile(file, 'utf8'))),
    )
    assert({
      given: 'an added Other journal type whose re-bucketing left a Remainder for sections assigned to Atlas Notes',
      should: 'move those sections into Atlas Notes rather than spawning an unexpected Misc journal',
      actual: [
        result.ok,
        f.calls,
        files.map((file) => path.basename(file)),
        docs.map((doc) => String(doc.tags)),
        SECTIONS.every((section) => docs.filter((doc) => doc.markdown.includes(section.body)).length === 1),
      ],
      expected: [
        true,
        ['organize', 'suggest', 'review', 'group:Atlas Notes,Leadership', 'polish', 'name'],
        ['Atlas-Notes_Rested-Notes-For-Atlas.md', 'Leadership_Leading-With-Support.md'],
        ['Journal/Audio; Journal/Atlas-Notes', 'Journal/Audio; Journal/Leadership'],
        true,
      ],
    })
  } finally {
    await rm(f.base, { recursive: true, force: true })
  }
})

test('a partial journal filing resumes without repeating preparation, copying audio, or overwriting edits', async () => {
  const f = await fixture()
  try {
    let enrichments = 0
    f.models.tags = async () => {
      if (++enrichments === 2) throw new Error('Synthetic interrupted enrichment')
      return undefined
    }
    const first = await fileRecordedJournal(f.options, f.models)
    const saved = first.data!.files[0]
    const edited = (await readFile(saved, 'utf8')) + '\nA later personal edit.\n'
    await writeFile(saved, edited)
    f.models.tags = async () => undefined
    const retry = await fileRecordedJournal(f.options, f.models)
    assert({
      given: 'a run that stopped after saving its first journal',
      should: 'reuse all completed work and preserve the edited first entry',
      actual: [
        first.ok,
        retry.ok,
        retry.data?.files.length,
        retry.data?.files[0] === saved,
        (await readFile(saved, 'utf8')) === edited,
        f.calls,
      ],
      expected: [false, true, 2, true, true, ['organize', 'suggest', 'review', 'polish', 'name']],
    })
    const journals = await readdir(path.dirname(saved))
    assert({
      given: 'the resumed import',
      should: 'leave exactly two journal files',
      actual: journals.length,
      expected: 2,
    })
  } finally {
    await rm(f.base, { recursive: true, force: true })
  }
})

test('cancelled type review files nothing and cannot consume the source recording', async () => {
  const f = await fixture(null)
  try {
    const result = await fileRecordedJournal(f.options, f.models)
    assert({
      given: 'a cancelled journal-type review',
      should: 'keep the recording and preparation for retry without filing',
      actual: [result.ok, result.data?.files, f.calls, await readFile(f.source, 'utf8')],
      expected: [false, [], ['organize', 'suggest', 'review'], 'synthetic audio bytes'],
    })
  } finally {
    await rm(f.base, { recursive: true, force: true })
  }
})

test('the type review shows when the entries are filed, and a corrected time moves every entry and the recording', async () => {
  const f = await fixture()
  const moved = new PlainDateTime('2031-03-12 07:45')
  try {
    f.reply.when = moved.toString()
    const result = await fileRecordedJournal({ ...f.options, whenNote: 'from the video' }, f.models)
    const files = result.data?.files ?? []
    const docs = await Promise.all(
      files.map(async (file) => JournalDocument.fromMarkdown(await readFile(file, 'utf8'))),
    )
    const journalDir = path.join(dayDir(moved.plainDate), 'journal')
    assert({
      given: 'a recording proposed for one time and corrected at the type review',
      should: 'show the proposed time and where it came from, then file every entry and the recording at the new time',
      actual: [
        result.ok,
        [f.review()?.when, f.review()?.whenNote],
        files.map((file) => path.relative(f.options.context.config.DIR_TIME, path.dirname(file))),
        docs.map((doc) => doc.markdown.split('\n').find((line) => line.startsWith('# **'))),
        await readdir(path.join(f.options.context.config.DIR_DAY_ATTACHMENTS, dayAttachmentsDir(moved.plainDate))),
      ],
      expected: [
        true,
        ['2031-03-16 08:00', 'from the video'],
        [journalDir, journalDir],
        ['# **Health: 2031-03-12 - Wed - 07:45**', '# **Gratitude: 2031-03-12 - Wed - 07:45**'],
        ['2031-03-16_091234_Rest-And-Help-With-Atlas.m4a'],
      ],
    })
  } finally {
    await rm(f.base, { recursive: true, force: true })
  }
})

test('a retry files at the time it states until something is saved, and keeps a time chosen at review', async () => {
  const moved = new PlainDateTime('2031-03-12 07:45')
  const stated = await fixture(null)
  const chosen = await fixture()
  try {
    const cancelled = await fileRecordedJournal(stated.options, stated.models)
    stated.reply.answer = ['Health', 'Gratitude']
    const retried = await fileRecordedJournal({ ...stated.options, when: moved, whenStated: true }, stated.models)
    assert({
      given: 'a review cancelled at the proposed time, then Start again with a time the person typed',
      should: 'ask again at the typed time, call it theirs, and file there',
      actual: [
        cancelled.ok,
        retried.ok,
        [stated.review()?.when, stated.review()?.whenNote],
        (retried.data?.files ?? []).map((file) => path.basename(path.dirname(path.dirname(file)))),
      ],
      expected: [false, true, [moved.toString(), 'yours'], ['03-12', '03-12']],
    })

    // The time is corrected at review, then the recording goes missing before anything is saved.
    chosen.reply.when = moved.toString()
    const naming = chosen.models.name
    chosen.models.name = async (entries, signal) => {
      await rm(chosen.source)
      return naming(entries, signal)
    }
    const stopped = await fileRecordedJournal(chosen.options, chosen.models)
    await writeFile(chosen.source, 'synthetic audio bytes')
    chosen.models.name = naming
    const resumed = await fileRecordedJournal(chosen.options, chosen.models)
    assert({
      given: 'a time chosen at review, then Start again that only proposes the original time',
      should: 'keep the chosen time without asking again',
      actual: [
        stopped.ok,
        resumed.ok,
        chosen.calls.filter((call) => call === 'review').length,
        (resumed.data?.files ?? []).map((file) => path.basename(path.dirname(path.dirname(file)))),
      ],
      expected: [false, true, 1, ['03-12', '03-12']],
    })
  } finally {
    await rm(stated.base, { recursive: true, force: true })
    await rm(chosen.base, { recursive: true, force: true })
  }
})

test('once an entry is saved, a retry keeps the saved time and says so', async () => {
  const f = await fixture()
  try {
    let enrichments = 0
    f.models.tags = async () => {
      if (++enrichments === 2) throw new Error('Synthetic interrupted enrichment')
      return undefined
    }
    const first = await fileRecordedJournal(f.options, f.models)
    f.models.tags = async () => undefined
    const retry = await fileRecordedJournal(
      { ...f.options, when: new PlainDateTime('2031-03-12 07:45'), whenStated: true },
      f.models,
    )
    assert({
      given: 'one entry saved before the run stopped, then Start again with another time',
      should: 'file the rest beside it and say the saved time was kept',
      actual: [
        first.ok,
        retry.ok,
        (retry.data?.files ?? []).map((file) => path.basename(path.dirname(path.dirname(file)))),
        (f.options.context.output as BufferedOutput).hasLog(
          'Kept 2031-03-16 08:00: journals from this recording are already saved for that day.',
        ),
      ],
      expected: [false, true, ['03-16', '03-16'], true],
    })
  } finally {
    await rm(f.base, { recursive: true, force: true })
  }
})

test('journal naming failure has a descriptive fallback and never overwrites an existing filename', async () => {
  const f = await fixture()
  try {
    f.models.name = async () => {
      throw new Error('Synthetic naming failure')
    }
    const prepared = { ...f.options, noAutoRel: true }
    // Reserve the same name the suggested title would use.
    const dir = path.join(f.options.context.config.DIR_TIME, dayDir(WHEN.plainDate), 'journal')
    await mkdir(dir, { recursive: true })
    const existing = path.join(dir, 'Health_Rest.md')
    await writeFile(existing, 'An existing unrelated journal.')
    const result = await fileRecordedJournal(prepared, f.models)
    assert({
      given: 'failed naming and a filename collision',
      should: 'save the journals with a numeric suffix while keeping the existing document',
      actual: [result.ok, path.basename(result.data!.files[0]), await readFile(existing, 'utf8')],
      expected: [true, 'Health_Rest-2.md', 'An existing unrelated journal.'],
    })
  } finally {
    await rm(f.base, { recursive: true, force: true })
  }
})

test('polished prose reaches naming and saved journals and logs partial fallbacks', async () => {
  const f = await fixture(['Health'])
  try {
    f.reply.assignments = { Health: 'Health', Gratitude: 'Health' }
    f.models.polish = async (sections) => {
      f.calls.push('polish')
      return {
        sections: sections.map((section, index) =>
          index === 0 ? { ...section, body: 'I got a full night of sleep.', words: 7 } : section,
        ),
        fallbackCount: 1,
      }
    }
    f.models.name = async (entries) => {
      f.calls.push('name')
      assert({
        given: 'polished sections',
        should: 'pass the polished prose to naming',
        actual: entries[0].content.startsWith('I got a full night of sleep.'),
        expected: true,
      })
      return [{ fileName: '0', summary: 'Rested Night And Helpful Walk' }]
    }
    const result = await fileRecordedJournal(f.options, f.models)
    const saved = await readFile(result.data!.files[0], 'utf8')
    assert({
      given: 'a recording whose sections are lightly copy-edited',
      should: 'write the polished prose to disk and report any fallback sections',
      actual: [
        result.ok,
        saved.includes('I got a full night of sleep.'),
        saved.includes(SECTIONS[0].body),
        (f.options.context.output as BufferedOutput).hasLog('Kept the original transcript text for 1 of 3 sections.'),
      ],
      expected: [true, true, false, true],
    })
  } finally {
    await rm(f.base, { recursive: true, force: true })
  }
})

test('a transcript journal has nothing to extract or transcribe, and keeps the transcript', () => {
  assert({
    given: 'a recorded journal that arrives as its transcript',
    should: 'skip extracting and transcribing, and say the transcript is saved with the journals',
    actual: recordedJournalPlan('Transcript', 'auto').map((step) => step.label),
    expected: [
      'Checking names',
      'Organizing the journal',
      'Choosing journal types',
      'Polishing the writing',
      'Naming the journal entries',
      'Saving journals and transcript',
    ],
  })
})

test('journal type detection works for an empty notebook and retains custom types', () => {
  const menu = recordingTypeMenu([
    { name: 'Dreams', count: 2 },
    { name: 'Audio', count: 5 },
    { name: 'Self-Improvement', count: 1 },
  ])
  assert({
    given: 'custom types, recording provenance, and an otherwise new notebook',
    should: 'offer useful defaults without duplicating spellings or suggesting Audio as a topic',
    actual: [
      menu[0].name,
      menu.some((item) => item.name === 'Health'),
      menu.some((item) => item.name === 'Audio'),
      menu.filter((item) => item.name.replace('-', ' ') === 'Self Improvement').length,
    ],
    expected: ['Dreams', true, false, 1],
  })
})
