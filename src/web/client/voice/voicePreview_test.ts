import { assert, test } from '#test'
import { playVoicePreview } from './voicePreview.ts'

test('a Live preview supplies silent input without a microphone and releases it after audio drains', async () => {
  const timers = new Map<number, { callback: () => void; ms: number }>()
  let timerId = 0
  let now = 0
  const settle = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  }
  const runTimers = async (ms: number) => {
    for (const [id, timer] of Array.from(timers)) {
      if (timer.ms !== ms) continue
      timers.delete(id)
      timer.callback()
    }
    await settle()
  }
  const track = { stopped: false, stop: () => void (track.stopped = true) }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  let contextClosed = 0
  let sourceStarted = false
  let sourceStopped = false
  const source = {
    offset: { value: 1 },
    connect: () => {},
    start: () => void (sourceStarted = true),
    stop: () => void (sourceStopped = true),
  }
  const sent: Array<{ type: string; content?: string }> = []
  const channel = {
    readyState: 'connecting',
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
    onopen: undefined as (() => void) | undefined,
    send: (text: string) => void sent.push(JSON.parse(text)),
    close: () => void (channel.readyState = 'closed'),
  }
  const peer = {
    iceGatheringState: 'complete',
    connectionState: 'new',
    localDescription: { type: 'offer', sdp: 'v=0\r\nsynthetic-offer' },
    ontrack: undefined as ((event: { streams: unknown[] }) => void) | undefined,
    tracks: [] as unknown[],
    level: 0,
    createDataChannel: () => channel,
    addTrack: (value: unknown) => void peer.tracks.push(value),
    createOffer: async () => peer.localDescription,
    setLocalDescription: async () => {},
    setRemoteDescription: async () => {},
    getStats: async () =>
      new Map([['audio', { id: 'audio', type: 'inbound-rtp', kind: 'audio', audioLevel: peer.level }]]),
    close: () => void (peer.connectionState = 'closed'),
  }
  const audio = Object.assign(new EventTarget(), {
    srcObject: null as unknown,
    paused: true,
    currentTime: 1,
    muted: false,
    volume: 1,
    play: async () => {
      audio.paused = false
    },
    pause: () => void (audio.paused = true),
  })
  const errors: string[] = []
  const captions: string[] = []
  let speaking = 0
  let ended = 0
  const emit = (event: unknown) => channel.onmessage?.({ data: JSON.stringify(event) })
  const preview = playVoicePreview(
    {
      voice: 'marin',
      audio: audio as unknown as HTMLAudioElement,
      onSpeaking: () => void speaking++,
      onTranscript: (text) => void captions.push(text),
      onError: (error) => void errors.push(error),
      onEnd: () => void ended++,
    },
    {
      createPeer: () => peer as unknown as RTCPeerConnection,
      createAudioContext: () =>
        ({
          createConstantSource: () => source,
          createMediaStreamDestination: () => ({ stream }),
          resume: async () => {},
          close: async () => void contextClosed++,
        }) as unknown as AudioContext,
      fetch: async () => Response.json({ sessionId: 'preview-test', sdp: 'answer', opening: 'Say the preview now.' }),
      warmSpeakers: async () => {},
      setTimer: (callback, ms) => {
        timers.set(++timerId, { callback, ms })
        return timerId
      },
      clearTimer: (id) => void timers.delete(id),
      now: () => now,
    },
  )

  await settle()
  channel.readyState = 'open'
  channel.onopen?.()
  peer.ontrack?.({ streams: [{}] })
  emit({ type: 'session.started' })
  await settle()
  assert({
    given: 'the preview connects and speakers warm up',
    should: 'run a generated silent track and request speech without opening a microphone',
    actual: [peer.tracks[0] === track, source.offset.value, sourceStarted, sent.map((event) => event.type)],
    expected: [true, 0, true, ['session.instructions.append']],
  })
  peer.level = 0.1
  await runTimers(150)
  emit({ type: 'session.output_transcript.delta', delta: 'Synthetic preview.' })
  peer.level = 0
  now = 2100
  await runTimers(150)
  preview.stop()
  assert({
    given: 'received audio and captions have drained',
    should: 'finish once and retain input only for the closing handshake',
    actual: [speaking, captions, ended, errors, track.stopped, sent.at(-1)?.type, audio.srcObject],
    expected: [1, ['Synthetic preview.'], 1, [], false, 'session.close', null],
  })
  emit({ type: 'session.closed' })
  assert({
    given: 'the Live session confirms it closed',
    should: 'release all generated audio, connection, and timers',
    actual: [track.stopped, sourceStopped, contextClosed, peer.connectionState, timers.size],
    expected: [true, true, 1, 'closed', 0],
  })
})
