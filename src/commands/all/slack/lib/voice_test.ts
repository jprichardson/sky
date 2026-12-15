import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import MessageDocument from '#shared/models/Message/mod.ts'
import { parseSlackConversation } from '#shared/models/Message/slack/parse.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { captureText, type SlackCaptureMessage } from './captureMessages.ts'
import { buildTranscript, fallbackSummary } from './summarize.ts'
import { prepareSlackVoiceTranscripts, slackVttText, transcribeSlackVoiceMemo } from './transcribeVoiceMemo.ts'
import { updateSlackCapture } from './updateCapture.ts'
import { enrichSlackFiles } from './voiceFiles.ts'

test('Slack VTT parsing, native transcript bypass, and checkpointed voice recognition retry', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'slack-voice-retry-'))
  try {
    let nativeCalls = 0
    const nativeText = await transcribeSlackVoiceMemo(
      { voiceMemo: { workspaceUrl: 'https://atlas.slack.com', transcript: 'The complete memo.' } },
      '/not-read/memo.m4a',
      {
        recognize: async () => {
          nativeCalls++
          throw new Error('Must not transcribe')
        },
      },
    )

    const original = path.join(temp, 'memo.m4a')
    await writeFile(original, 'Synthetic audio bytes')
    const runs = new Set<string>()
    let calls = 0
    const options = {
      runs,
      runOptions: { dir: path.join(temp, 'runs'), now: () => '2026-04-10 09:00' },
      native: async () => undefined,
      recognize: async () => {
        calls++
        if (calls === 1) throw new Error('Temporary failure')
        return { text: 'Review Atlas tomorrow.' }
      },
    }
    const file = { voiceMemo: { workspaceUrl: 'https://atlas.slack.com' } }
    let failed = false
    try {
      await transcribeSlackVoiceMemo(file, original, options)
    } catch {
      failed = true
    }
    const first = await transcribeSlackVoiceMemo(file, original, options)
    const renamed = path.join(temp, 'renamed.m4a')
    await rename(original, renamed)
    const retry = await transcribeSlackVoiceMemo(file, renamed, options)

    assert({
      given: 'VTT text, native transcripts, and a retried recognition whose audio file later moved',
      should: 'keep VTT words, skip recognition for native transcripts, and reuse checkpoints by audio bytes',
      actual: {
        vtt: [
          slackVttText(
            'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\nNext step: review Atlas.\n\n2\n00:00:01.000 --> 00:00:02.000\nThen ship it.\n',
          ),
          slackVttText('<html>Sign in</html>'),
        ],
        native: [nativeText, nativeCalls],
        retry: [failed, first, retry, calls, runs.size, await readFile(renamed, 'utf8')],
      },
      expected: {
        vtt: ['Next step: review Atlas. Then ship it.', undefined],
        native: ['The complete memo.', 0],
        retry: [true, 'Review Atlas tomorrow.', 'Review Atlas tomorrow.', 2, 1, 'Synthetic audio bytes'],
      },
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('enrichSlackFiles classifies voice notes, refuses missing audio metadata, and restores external links', async () => {
  const voiceLookups: string[] = []
  const voiceFiles = await enrichSlackFiles(
    [
      { id: 'F0SHORT', mimetype: 'audio/mp4' },
      { id: 'F0LONG', mimetype: 'audio/mp4' },
      { id: 'F0MUSIC', mimetype: 'audio/mpeg' },
      { id: 'F0PHOTO', mimetype: 'image/png' },
      { id: 'F0PDF', mimetype: 'application/pdf' },
      { id: 'F0SHORT', mimetype: 'audio/mp4' },
    ],
    'https://atlas.slack.com',
    async (_workspace, id) => {
      voiceLookups.push(id)
      return {
        id,
        subtype: id === 'F0MUSIC' ? undefined : 'slack_audio',
        vtt: 'https://files.slack.com/example.vtt',
        transcription: { status: 'complete', preview: { content: 'Spoken words.', has_more: id !== 'F0SHORT' } },
      }
    },
  )

  let missingFailed = false
  try {
    await enrichSlackFiles([{ id: 'F0MEMO', mimetype: 'audio/mp4' }], 'https://atlas.slack.com', async () => undefined)
  } catch {
    missingFailed = true
  }

  const linkCalls: string[] = []
  const linkFiles = await enrichSlackFiles(
    [
      { id: 'F0DECK', name: 'Atlas slides', mode: 'external', error: 'Downloaded HTML instead of file' },
      { id: 'F0REMOTE', name: 'Linked report', error: 'Downloaded HTML instead of file' },
      { id: 'F0PDF', name: 'report.pdf', error: 'Unauthorized' },
      { id: 'F0UNKNOWN', mode: 'external', error: 'Unavailable' },
      { id: 'F0UNKNOWN', mode: 'external', error: 'Unavailable' },
      { id: 'F0UNSAFE', mode: 'external' },
      { id: 'F0MEMO', mimetype: 'audio/mp4', error: 'Unavailable' },
      { id: 'F0DECK', name: 'Atlas slides', path: '/tmp/mock-slack/F0DECK.html' },
    ],
    'https://atlas.slack.com',
    async (_workspace, id) => {
      linkCalls.push(id)
      if (id === 'F0UNKNOWN' || id === 'F0MEMO') throw new Error('Metadata unavailable')
      if (id === 'F0PDF') return { id, permalink: 'https://atlas.slack.com/files/F0PDF' }
      if (id === 'F0UNSAFE') return { id, external_url: 'javascript:alert(1)' }
      return {
        id,
        is_external: true,
        external_url: `https://example.com/docs/${id}`,
        permalink: `https://atlas.slack.com/files/${id}`,
      }
    },
  )

  assert({
    given: 'audio uploads, missing audio metadata, and failed external/hosted downloads',
    should:
      'classify voice memos without truncated previews, fail missing audio metadata, and recover safe external links',
    actual: {
      voiceLookups,
      voiceResults: voiceFiles.map((f) => [!!f.voiceMemo, f.voiceMemo?.transcript]),
      missingFailed,
      linkResults: linkFiles.map((file) => [file.externalUrl, file.sourceUrl, !!file.voiceMemo]),
      linkCalls,
    },
    expected: {
      voiceLookups: ['F0SHORT', 'F0LONG', 'F0MUSIC'],
      voiceResults: [
        [true, 'Spoken words.'],
        [true, undefined],
        [false, undefined],
        [false, undefined],
        [false, undefined],
        [true, 'Spoken words.'],
      ],
      missingFailed: true,
      linkResults: [
        ['https://example.com/docs/F0DECK', 'https://atlas.slack.com/files/F0DECK', false],
        ['https://example.com/docs/F0REMOTE', 'https://atlas.slack.com/files/F0REMOTE', false],
        [undefined, 'https://atlas.slack.com/files/F0PDF', false],
        [undefined, undefined, false],
        [undefined, undefined, false],
        [undefined, undefined, false],
        [undefined, undefined, false],
        ['https://example.com/docs/F0DECK', 'https://atlas.slack.com/files/F0DECK', false],
      ],
      linkCalls: ['F0DECK', 'F0REMOTE', 'F0PDF', 'F0UNKNOWN', 'F0UNSAFE', 'F0MEMO'],
    },
  })
})

test('prepareSlackVoiceTranscripts feeds metadata, deduplicates files, retries pending speech, and honors cancellation', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'slack-voice-metadata-'))
  try {
    const day = new PlainDate('2026-04-10')
    const audio = path.join(temp, 'voice.m4a')
    const pdf = path.join(temp, 'report.pdf')
    await writeFile(audio, 'original recording')
    await writeFile(pdf, 'original PDF')
    const voice = { workspaceUrl: 'https://atlas.slack.com' }
    const messages: SlackCaptureMessage[] = [
      {
        channelId: 'C0ATLAS',
        ts: '1770000000.000001',
        timeLabel: '2026-04-10 09:00',
        userName: 'Jane Doe',
        text: 'A quick question.',
      },
      {
        channelId: 'C0ATLAS',
        ts: '1770000000.000002',
        timeLabel: '2026-04-10 09:01',
        userName: 'John Smith',
        text: '',
        files: [
          { id: 'F0VOICE', name: 'voice.m4a', path: audio, voiceMemo: voice },
          { id: 'F0PENDING', name: 'pending.m4a', path: audio, voiceMemo: voice },
          { id: 'F0PDF', name: 'report.pdf', path: pdf },
        ],
      },
    ]
    const calls: string[] = []
    const output = { log: () => {} }
    const prepared = await prepareSlackVoiceTranscripts(messages, {
      output,
      transcribe: async (file) => {
        calls.push(file.id!)
        if (file.id === 'F0PENDING') throw new Error('Recognition unavailable')
        return 'Atlas launch ownership and approvals.'
      },
    })
    const unexpected = async () => {
      throw new Error('Prepared speech must not be recognized again')
    }
    const carried = await prepareSlackVoiceTranscripts(JSON.parse(JSON.stringify(prepared)), {
      output,
      transcribe: unexpected,
    })
    let doc = await updateSlackCapture({
      doc: new MessageDocument({ medium: 'Slack', summary: 'Atlas launch ownership', follow: 'atlas-follow' }),
      messages: carried,
      day,
      output,
      attachmentsRoot: temp,
      transcribe: unexpected,
    })
    const savedBeforeRetry = {
      occurrences: doc.markdown.split('Atlas launch ownership and approvals.').length - 1,
      messages: parseSlackConversation(doc.markdown).messages.length,
      attachments: doc.attachments.length,
      audioBytes: await readFile(path.join(temp, dayAttachmentsDir(day), doc.attachments[0].file), 'utf8'),
    }
    const retries: string[] = []
    doc = await updateSlackCapture({
      doc,
      messages,
      day,
      output,
      attachmentsRoot: temp,
      transcribe: async (file) => {
        retries.push(file.id!)
        return 'The missing spoken reply.'
      },
    })

    const sharedMsg: SlackCaptureMessage = {
      channelId: 'C0ATLAS',
      ts: '1770000000.000001',
      timeLabel: '2026-04-10 09:00',
      text: '',
      files: [{ id: 'F0VOICE', path: '/mock/voice.m4a', voiceMemo: voice }],
    }
    let sharedCalls = 0
    const deduped = await prepareSlackVoiceTranscripts([sharedMsg, { ...sharedMsg, ts: '1770000000.000002' }], {
      output,
      transcribe: async () => {
        sharedCalls++
        return 'Shared spoken words.'
      },
    })
    const controller = new AbortController()
    controller.abort(new Error('Cancelled'))
    let cancelErr: unknown
    try {
      await prepareSlackVoiceTranscripts([sharedMsg], { output, signal: controller.signal })
    } catch (caught) {
      cancelErr = caught
    }

    assert({
      given: 'voice preparation across metadata, save reuse, retry of pending speech, dedupe, and cancellation',
      should:
        'feed summary/tags without mutating input, reuse prepared speech, retry only pending items, and abort cleanly',
      actual: {
        transcript: buildTranscript(prepared[0], prepared.slice(1)),
        captureHasSpeech: captureText(prepared).includes('Atlas launch ownership and approvals.'),
        fallback: fallbackSummary(prepared[1]),
        inputUntouched: [messages[1].files![0].voiceTranscript, prepared[1].text],
        calls,
        savedBeforeRetry,
        retries,
        retriedPresent: [
          doc.markdown.includes('The missing spoken reply.'),
          doc.markdown.includes('Atlas launch ownership and approvals.'),
        ],
        dedupe: [sharedCalls, deduped.map((m) => m.files![0].voiceTranscript)],
        cancelled: cancelErr instanceof Error ? cancelErr.message : cancelErr,
      },
      expected: {
        transcript:
          'Jane Doe: A quick question.\n\nJohn Smith: *(voice memo transcript)*\n\nAtlas launch ownership and approvals.',
        captureHasSpeech: true,
        fallback: 'Atlas launch ownership and approvals.',
        inputUntouched: [undefined, ''],
        calls: ['F0VOICE', 'F0PENDING'],
        savedBeforeRetry: { occurrences: 1, messages: 2, attachments: 2, audioBytes: 'original recording' },
        retries: ['F0PENDING'],
        retriedPresent: [true, true],
        dedupe: [1, ['Shared spoken words.', 'Shared spoken words.']],
        cancelled: 'Cancelled',
      },
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
