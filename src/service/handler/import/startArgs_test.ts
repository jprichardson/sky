import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { calendarDurationMinutes, matchedCalendarDuration } from './calendarDuration.ts'
import { filedPaths } from './createImportHost.ts'
import type { StartFields } from './jobs.ts'
import { startArgs } from './startArgs.ts'
import { startOnSavedDay } from './startOnSavedDay.ts'

const PROPOSED = '2026-01-27 14:05'
const memo = { source: 'audio' as const, runKey: 'abc123', suggestedWhen: PROPOSED }
const fields = (over: Partial<StartFields>): StartFields => ({
  kind: 'meeting',
  when: PROPOSED,
  category: 'Professional',
  categoryStated: false,
  journalType: null,
  fresh: false,
  ...over,
})

test('image notes capture all pages with a stated work range and a stable retry identity', () => {
  const start = startArgs(
    { ...memo, source: 'image', id: 'note-capture' },
    fields({ kind: 'note', when: '2026-01-27 15:30 - 16:30', summary: 'Planned Atlas', body: 'Reviewed the scope.' }),
    ['/tmp/Atlas-1.png', '/tmp/Atlas-2.heic'],
  )
  assert({
    given: 'two images chosen as notes with a work range',
    should: 'use the save-first note flow and preserve the selected time independently of image dates',
    actual: [start.command, { ...start.args, when: String(start.args.when) }, start.rawArgs],
    expected: [
      'notes:new',
      {
        fromImage: '/tmp/Atlas-1.png,/tmp/Atlas-2.heic',
        summary: 'Planned Atlas',
        body: 'Reviewed the scope.',
        workWhen: '2026-01-27 15:30 - 16:30',
        when: '2026-01-27 15:30',
        category: 'Professional Complete',
        run: 'note-capture',
      },
      { _: [], when: '2026-01-27 15:30' },
    ],
  })
})

test('a recorded video starts the reviewed journal split through the video door', () => {
  const start = startArgs({ ...memo, source: 'video' }, fields({ kind: 'journal' }), '/tmp/mock-recording.mov')
  assert({
    given: 'a video recording selected for import',
    should: 'extract video audio and review detected journal types before filing',
    actual: [start.command, start.args.fromVideo, start.args.fromAudio, start.args.split, start.rawArgs],
    expected: ['journal:new', '/tmp/mock-recording.mov', undefined, 'auto', { _: [] }],
  })
})

test('a transcript chosen as a journal starts the reviewed journal split from the transcript', () => {
  const start = startArgs({ ...memo, source: 'transcript' }, fields({ kind: 'journal' }), '/tmp/atlas-reflection.vtt')
  assert({
    given: 'a .vtt dropped on the day and filed as a journal',
    should: 'clean the transcript instead of transcribing, and review detected journal types before filing',
    actual: [start.command, start.args.fromZoomVtt, start.args.fromAudio, start.args.split, start.rawArgs],
    expected: ['journal:new', '/tmp/atlas-reflection.vtt', undefined, 'auto', { _: [] }],
  })
})

test('an existing conversation sends new audio to append without creating a day entry', () => {
  const file = 'time/2026/W05/01-27/actions/messages/09-30_iMessage-Audio_Atlas.md'
  const start = startArgs(
    { ...memo, source: 'imessage-audio' },
    fields({
      kind: 'message',
      appendTo: file,
      audioSpeakers: { 'reply.caf': 'Me' },
    }),
    ['/tmp/reply.caf'],
  )
  assert({
    given: 'a single CAF added to an existing conversation',
    should:
      'use the append command with the destination and speaker, without asking for a recipient or new filing time',
    actual: start,
    expected: {
      command: 'message:append',
      args: { file, fromAudioTurns: ['/tmp/reply.caf'], audioSpeakers: ['Me'], fresh: false },
      rawArgs: { _: [] },
    },
  })
})

test('CAF audio goes to one message with every turn and a fixed medium', () => {
  for (const files of [['/tmp/first.caf'], ['/tmp/first.caf', '/tmp/reply.CAF']]) {
    const start = startArgs(
      { ...memo, source: 'imessage-audio' },
      fields({
        kind: 'message',
        audioSpeakers: { 'first.caf': 'Jane Doe', 'reply.CAF': 'Me' },
      }),
      files,
    )
    assert({
      given: `${files.length} CAF files in one drop`,
      should: 'send the entire ordered group through the audio conversation pipeline',
      actual: [
        start.command,
        start.args.fromAudioTurns,
        start.args.audioSpeakers,
        start.args.medium,
        start.args.fromAudio,
        start.rawArgs,
      ],
      expected: [
        'message:new',
        files,
        ['Jane Doe', 'Me'].slice(0, files.length),
        'iMessage Audio',
        undefined,
        { _: [] },
      ],
    })
  }
})

test('message imports distinguish suggested categories from manual choices, including older saved jobs', () => {
  const inputs = [false, true, undefined]
  const raw = inputs.map(
    (categoryStated) =>
      startArgs(
        { ...memo, source: 'imessage-audio' },
        fields({ kind: 'message', category: 'Personal', categoryStated }),
        '/tmp/reply.caf',
      ).rawArgs,
  )
  assert({
    given: 'an untouched suggestion, a chosen Personal section, and a job saved before choice tracking',
    should: 'allow automatic iMessage categorization only for the untouched suggestion',
    actual: raw,
    expected: [{ _: [] }, { _: [], category: 'Personal Complete' }, { _: [], category: 'Personal Complete' }],
  })
})

test('a document starts a timed note with the work wording and a stable retry identity', () => {
  const start = startArgs(
    { source: 'document', runKey: null, suggestedWhen: '2025-01-01', id: 'import-one' },
    fields({
      kind: 'note',
      when: '2026-01-27 23:30 - 25:30',
      summary: 'Worked on the Atlas report',
      body: 'Revised the asks.',
      tags: 'Strategy; Planning',
    }),
    '/tmp/Atlas.pdf',
  )
  assert({
    given: 'a document with a work range on a different day from the file proposal',
    should: 'pass the range and user wording to notes:new without an audio pipeline',
    actual: {
      command: start.command,
      fromFile: start.args.fromFile,
      fromAudio: start.args.fromAudio,
      when: String(start.args.when),
      workWhen: start.args.workWhen,
      summary: start.args.summary,
      body: start.args.body,
      tags: start.args.tags,
      run: start.args.run,
    },
    expected: {
      command: 'notes:new',
      fromFile: '/tmp/Atlas.pdf',
      fromAudio: undefined,
      when: '2026-01-27 23:30',
      workWhen: '2026-01-27 23:30 - 25:30',
      summary: 'Worked on the Atlas report',
      body: 'Revised the asks.',
      tags: 'Strategy; Planning',
      run: 'import-one',
    },
  })
})

test('startArgs() — a when left as sky proposed it', () => {
  const start = startArgs(memo, fields({}), '/tmp/memo.m4a')
  assert({
    given: 'a memo filed as a meeting with the proposed when untouched',
    should: 'run meeting:new with the proposal as the default and as the clock, and nothing stated',
    actual: {
      command: start.command,
      when: String(start.args.when),
      clock: start.args.clock,
      source: start.args.fromVoiceMemo,
      run: start.args.run,
      category: start.args.category,
      rawArgs: start.rawArgs,
    },
    expected: {
      command: 'meeting:new',
      when: PROPOSED,
      clock: PROPOSED,
      source: '/tmp/memo.m4a',
      run: 'abc123',
      category: 'Professional Complete',
      rawArgs: { _: [] },
    },
  })
  const transcript = startArgs({ ...memo, source: 'transcript' }, fields({}), '/tmp/call.vtt')
  assert({
    given: 'a transcript with the proposed when untouched',
    should: 'go in by its own door, with the clock',
    actual: { source: transcript.args.fromZoomVtt, clock: transcript.args.clock, rawArgs: transcript.rawArgs },
    expected: { source: '/tmp/call.vtt', clock: PROPOSED, rawArgs: { _: [] } },
  })
})

test('startArgs() — a when the person changed', () => {
  const start = startArgs(memo, fields({ when: '2026-01-27 09:30' }), '/tmp/memo.m4a')
  assert({
    given: 'a memo whose When was typed over',
    should: 'state it, and pass no clock',
    actual: { when: String(start.args.when), clock: start.args.clock, rawArgs: start.rawArgs },
    expected: { when: '2026-01-27 09:30', clock: undefined, rawArgs: { _: [], when: '2026-01-27 09:30' } },
  })
})

test('startArgs() — a selected calendar slot is stated even when it matches the proposal', () => {
  const start = startArgs(memo, fields({ whenStated: true }), '/tmp/memo.m4a')
  assert({
    given: 'a recording dropped on a calendar slot at the proposed time',
    should: 'keep the selected time over anything the recording says',
    actual: { when: String(start.args.when), clock: start.args.clock, rawArgs: start.rawArgs },
    expected: { when: PROPOSED, clock: undefined, rawArgs: { _: [], when: PROPOSED } },
  })
})

test('startArgs() — a Meetings section drop chooses only the day', () => {
  for (const day of ['2026-01-27', '2026-01-26']) {
    const start = startArgs(memo, fields({ when: `${day} 14:05`, dayStated: true }), '/tmp/memo.m4a')
    assert({
      given: `a memo dropped on the Meetings section for ${day}, leaving the suggested clock time untouched`,
      should: 'state only the chosen date and preserve the original recording clock as context',
      actual: { when: String(start.args.when), day: start.args.day, clock: start.args.clock, rawArgs: start.rawArgs },
      expected: { when: `${day} 14:05`, day, clock: PROPOSED, rawArgs: { _: [] } },
    })
  }
  const edited = startArgs(memo, fields({ when: '2026-01-26 09:30', dayStated: true }), '/tmp/memo.m4a')
  assert({
    given: 'the time typed over after dropping on the Meetings section',
    should: 'state the full edited time',
    actual: { day: edited.args.day, clock: edited.args.clock, rawArgs: edited.rawArgs },
    expected: { day: '2026-01-26', clock: undefined, rawArgs: { _: [], when: '2026-01-26 09:30' } },
  })
})

test('startArgs() — the other doors', () => {
  const journal = startArgs(memo, fields({ kind: 'journal', journalType: 'Mood' }), '/tmp/memo.m4a')
  const note = startArgs(memo, fields({ kind: 'note', when: '2026-01-27 09:30' }), '/tmp/memo.m4a')
  assert({
    given: 'a memo filed as a journal entry, when untouched',
    should: 'detect types after transcription with nothing stated',
    actual: {
      command: journal.command,
      split: journal.args.split,
      rawArgs: journal.rawArgs,
      clock: journal.args.clock,
    },
    expected: { command: 'journal:new', split: 'auto', rawArgs: { _: [] }, clock: undefined },
  })
  assert({
    given: 'a memo filed as a note, when changed',
    should: 'run notes:new with the when stated',
    actual: { command: note.command, rawArgs: note.rawArgs },
    expected: { command: 'notes:new', rawArgs: { _: [], when: '2026-01-27 09:30' } },
  })
  const event = startArgs(memo, fields({ kind: 'event' }), '/tmp/memo.m4a')
  assert({
    given: 'a memo filed as an event',
    should: 'run event:new by its voice-memo door, named as the meeting door names it',
    actual: { command: event.command, memo: event.args.fromVoiceMemo, audio: event.args.fromAudio },
    expected: { command: 'event:new', memo: '/tmp/memo.m4a', audio: undefined },
  })
})

test("startArgs() — a video's transcript", () => {
  const video = startArgs({ ...memo, source: 'srt' }, fields({ kind: 'video' }), '/tmp/talk.srt')
  assert({
    given: 'an .srt filed as a video, when left as proposed',
    should:
      'run video:new by its own door with the record key, the proposal as the default and as the clock, and nothing stated',
    actual: {
      command: video.command,
      source: video.args.fromSrt,
      when: String(video.args.when),
      clock: video.args.clock,
      run: video.args.run,
      category: video.args.category,
      rawArgs: video.rawArgs,
    },
    expected: {
      command: 'video:new',
      source: '/tmp/talk.srt',
      when: PROPOSED,
      clock: PROPOSED,
      run: 'abc123',
      category: 'Professional Complete',
      rawArgs: { _: [] },
    },
  })
  const clip = startArgs({ ...memo, source: 'transcript' }, fields({ kind: 'video' }), '/tmp/clip.vtt')
  assert({
    given: "a Zoom Clip's .vtt filed as a video",
    should: 'run video:new by the Zoom transcript door, with the record key and the clock',
    actual: {
      command: clip.command,
      vtt: clip.args.fromZoomVtt,
      srt: clip.args.fromSrt,
      clock: clip.args.clock,
      run: clip.args.run,
    },
    expected: { command: 'video:new', vtt: '/tmp/clip.vtt', srt: undefined, clock: PROPOSED, run: 'abc123' },
  })
})

test('startArgs() — a screenshot', () => {
  const shot = startArgs({ ...memo, source: 'image' }, fields({ kind: 'message' }), '/tmp/chat.png')
  const memoMessage = startArgs(memo, fields({ kind: 'message' }), '/tmp/memo.m4a')
  assert({
    given: 'a screenshot filed as a message, when left as proposed',
    should: 'run message:new by its image door with the proposal as the default, and nothing stated',
    actual: {
      command: shot.command,
      image: shot.args.fromImage,
      audio: shot.args.fromAudio,
      when: String(shot.args.when),
      category: shot.args.category,
      rawArgs: shot.rawArgs,
    },
    expected: {
      command: 'message:new',
      image: '/tmp/chat.png',
      audio: undefined,
      when: PROPOSED,
      category: 'Professional Complete',
      rawArgs: { _: [] },
    },
  })
  assert({
    given: 'a memo filed as a message',
    should: 'still go in by the audio door',
    actual: [memoMessage.args.fromAudio, memoMessage.args.fromImage],
    expected: ['/tmp/memo.m4a', undefined],
  })
})

test('startArgs() — text, from a .txt or dragged onto the day', () => {
  const run = (source: 'text' | 'selection', kind: 'message' | 'meeting') => {
    const start = startArgs({ ...memo, source }, fields({ kind }), '/tmp/imports/j1/chat.txt')
    return {
      command: start.command,
      text: start.args.fromText,
      others: [start.args.fromAudio, start.args.fromImage, start.args.fromVoiceMemo],
      when: String(start.args.when),
      clock: start.args.clock,
      rawArgs: start.rawArgs,
    }
  }
  const message = (clock: string | undefined) => ({
    command: 'message:new',
    text: '/tmp/imports/j1/chat.txt',
    others: [undefined, undefined, undefined],
    when: PROPOSED,
    clock,
    rawArgs: { _: [] },
  })
  assert({
    given: 'a .txt and a dragged text, each filed as a message with the when left as proposed',
    should: 'run message:new by its text door, with nothing stated',
    actual: [run('text', 'message'), run('selection', 'message')],
    expected: [message(undefined), message(undefined)],
  })
  assert({
    given: 'the same two filed as a meeting',
    should: "go in by the meeting's text door; only the file's clock goes as a clock, never the moment of a drop",
    actual: [run('text', 'meeting'), run('selection', 'meeting')].map(({ command, text, clock }) => ({
      command,
      text,
      clock,
    })),
    expected: [
      { command: 'meeting:new', text: '/tmp/imports/j1/chat.txt', clock: PROPOSED },
      { command: 'meeting:new', text: '/tmp/imports/j1/chat.txt', clock: undefined },
    ],
  })
})

test('startArgs carries who one audio message is to', () => {
  const clip = ['/tmp/first.caf']
  const one = (extra: Partial<StartFields>) =>
    startArgs(
      { ...memo, source: 'imessage-audio' },
      fields({ kind: 'message', audioSpeakers: { 'first.caf': 'Jane Doe' }, ...extra }),
      clip,
    )
  assert({
    given: 'one CAF clip, with and without a recipient',
    should: 'pass the recipient as the door command --to, and nothing otherwise',
    actual: [one({ to: 'Joe Smith' }).args.to, one({}).args.to],
    expected: ['Joe Smith', undefined],
  })
})

test('startArgs() — calendar duration flows into meeting:new as a fallback when applicable', () => {
  const matched = {
    title: 'Atlas sync',
    start: '13:30',
    end: '14:00',
    who: ['Jane Doe'],
    relation: 'just-after' as const,
  }
  const slotDrop = startArgs(
    { ...memo, calendar: matched },
    fields({ when: '2026-01-27 09:00', whenStated: true, calendarDurationMinutes: 45 }),
    '/tmp/memo.m4a',
  )
  const autoMatch = startArgs({ ...memo, calendar: matched }, fields({}), '/tmp/memo.m4a')
  const movedToStart = startArgs({ ...memo, calendar: matched }, fields({ when: '2026-01-27 13:30' }), '/tmp/memo.m4a')
  const movedAway = startArgs({ ...memo, calendar: matched }, fields({ when: '2026-01-27 16:00' }), '/tmp/memo.m4a')
  const sectionDrop = startArgs({ ...memo, calendar: matched }, fields({ dayStated: true }), '/tmp/memo.m4a')
  const asJournal = startArgs(
    { ...memo, calendar: matched },
    fields({ kind: 'journal', calendarDurationMinutes: 45 }),
    '/tmp/memo.m4a',
  )
  assert({
    given: 'a slot drop, an automatic calendar match, edited times, a Meetings-section drop, and a journal import',
    should:
      'pass defaultDuration only when the meeting matches a calendar slot, letting slot drops win over auto-match',
    actual: [
      slotDrop.args.defaultDuration,
      autoMatch.args.defaultDuration,
      movedToStart.args.defaultDuration,
      movedAway.args.defaultDuration,
      sectionDrop.args.defaultDuration,
      asJournal.args.defaultDuration,
    ],
    expected: [45, 30, 30, undefined, undefined, undefined],
  })
})

test('startOnSavedDay places transcript starts on the saved day or prior day across midnight', () => {
  const localMs = (dt: string) => new ZonedDateTime(dt).epochMilliseconds
  assert({
    given: 'a transcript begun same day and one begun before midnight then saved after',
    should: 'resolve epochMilliseconds and notebook plainDateTime accurately',
    actual: [
      startOnSavedDay(localMs('2026-01-27 13:40'), 9 * 3600 + 6).epochMilliseconds,
      startOnSavedDay(localMs('2026-01-28 00:10'), 23 * 3600 + 30 * 60).epochMilliseconds,
      startOnSavedDay(localMs('2026-01-27 13:40'), 9 * 3600 + 6).plainDateTime.toString(),
    ],
    expected: [localMs('2026-01-27 09:00'), localMs('2026-01-27 23:30'), '2026-01-27 09:00'],
  })
})

test('filedPaths preserves ordered notebook-relative paths including absolute paths on a different filing day', () => {
  const config = { DIR_BASE: '/tmp/mock-notebook', DIR_TIME: '/tmp/mock-notebook/time' }
  const when = new PlainDateTime('2031-03-17 08:00')
  const journals = [
    '/tmp/mock-notebook/time/2031/W11/03-16/journal/Rest.md',
    '/tmp/mock-notebook/time/2031/W11/03-16/journal/Atlas.md',
  ]
  const meeting = '/tmp/mock-notebook/time/2031/W11/03-16/actions/meetings/12-00_Zoom_Jane-Doe_Atlas.md'
  const note = '/tmp/mock-notebook/time/2031/W11/03-16/actions/notes/Atlas-Notes.md'
  assert({
    given: 'journal, meeting, and note command outputs filed on a different day than fields.when',
    should: 'resolve actual notebook-relative filing paths in order',
    actual: {
      journals: filedPaths({ files: journals }, when, config),
      meeting: filedPaths({ file: meeting }, when, config),
      note: filedPaths({ filePath: note }, when, config),
    },
    expected: {
      journals: journals.map((file) => file.replace('/tmp/mock-notebook/', '')),
      meeting: ['time/2031/W11/03-16/actions/meetings/12-00_Zoom_Jane-Doe_Atlas.md'],
      note: ['time/2031/W11/03-16/actions/notes/Atlas-Notes.md'],
    },
  })
})

test('calendarDurationMinutes and matchedCalendarDuration handle normal, overnight, extended-hour, and moved times', () => {
  const calendar = { start: '08:15', end: '08:45' }
  const suggestedWhen = '2026-01-27 08:47'
  assert({
    given: 'clock bounds and voice memo calendar match adjustments',
    should: 'return positive whole minutes only for valid spans and unchanged calendar matches',
    actual: [
      [
        calendarDurationMinutes('09:30', '10:00'),
        calendarDurationMinutes('08:15', '09:45'),
        calendarDurationMinutes('23:30', '00:30'),
        calendarDurationMinutes('23:30', '24:30'),
        calendarDurationMinutes('10:00', '10:00'),
        calendarDurationMinutes('10:00', null),
        calendarDurationMinutes('', '10:30'),
        calendarDurationMinutes('10:99', '11:00'),
      ],
      [
        matchedCalendarDuration({ calendar, suggestedWhen, when: suggestedWhen }),
        matchedCalendarDuration({ calendar, suggestedWhen, when: '2026-01-27 08:15' }),
        matchedCalendarDuration({ calendar, suggestedWhen, when: '2026-01-27 08:25' }),
        matchedCalendarDuration({ calendar, suggestedWhen, when: '2026-01-27 14:00' }),
        matchedCalendarDuration({ calendar, suggestedWhen, when: '2026-01-26 08:15' }),
        matchedCalendarDuration({ calendar, suggestedWhen, when: suggestedWhen, dayStated: true }),
        matchedCalendarDuration({ calendar: { start: '08:15', end: null }, suggestedWhen, when: suggestedWhen }),
      ],
    ],
    expected: [
      [30, 90, 60, 60, null, null, null, null],
      [30, 30, 30, null, null, null, null],
    ],
  })
})
