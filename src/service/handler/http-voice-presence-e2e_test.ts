import type { Page } from 'playwright'
import { assert, test } from '#test'
import { type VoiceEvent, type VoiceTurn } from '../../web/client/voice/voiceController.ts'
import { voiceConversation } from './chat/voiceTranscript.ts'
import { composerText, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

interface BrowserVoice {
  ready: number
  microphones: MediaStreamTrack[]
  connect: () => void
  emit: (event: VoiceEvent) => void
}

/** Exercise the real voice stage and Three.js canvas without a microphone, speaker output, or model connection. */
async function mockMedia(page: Page) {
  await page.addInitScript(() => {
    const context = new AudioContext()
    const peers: Peer[] = []
    const mock: BrowserVoice = {
      ready: 0,
      microphones: [],
      connect: () => {
        for (const peer of peers.slice(-1)) peer.connect()
      },
      emit: (event) => peers.at(-1)!.channel.emit(event),
    }
    Object.defineProperty(window, 'mockVoice', { value: mock })
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        const stream = context.createMediaStreamDestination().stream
        mock.microphones.push(...stream.getAudioTracks())
        return stream
      },
    })
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => [] })
    HTMLMediaElement.prototype.play = function () {
      Object.defineProperty(this, 'paused', { configurable: true, value: false })
      this.dispatchEvent(new Event('playing'))
      return Promise.resolve()
    }
    HTMLMediaElement.prototype.pause = function () {
      Object.defineProperty(this, 'paused', { configurable: true, value: true })
    }

    class Channel {
      readyState = 'connecting'
      onmessage?: (message: { data: string }) => void
      onopen?: () => void
      onclose?: () => void
      send(value: string) {
        if (JSON.parse(value).type === 'session.close') queueMicrotask(() => this.emit({ type: 'session.closed' }))
      }
      close() {
        this.readyState = 'closed'
        this.onclose?.()
      }
      emit(event: VoiceEvent) {
        this.onmessage?.({ data: JSON.stringify(event) })
      }
    }
    class Peer {
      channel = new Channel()
      connectionState = 'new'
      iceGatheringState = 'complete'
      localDescription = { type: 'offer', sdp: 'v=0\r\nmock-offer' }
      getStats() {
        return Promise.resolve(new Map())
      }
      ontrack?: (event: { streams: MediaStream[] }) => void
      onconnectionstatechange?: () => void
      constructor() {
        peers.push(this)
      }
      createDataChannel() {
        return this.channel
      }
      addTrack(_track: MediaStreamTrack, _stream: MediaStream) {}
      addTransceiver(_kind: string, _options: unknown) {}
      createOffer() {
        return Promise.resolve({ type: 'offer', sdp: 'mock-offer' })
      }
      setLocalDescription(_description: unknown) {
        return Promise.resolve()
      }
      setRemoteDescription(_description: unknown) {
        mock.ready++
        return Promise.resolve()
      }
      connect() {
        this.connectionState = 'connected'
        this.channel.readyState = 'open'
        this.channel.onopen?.()
        this.channel.emit({ type: 'session.started' })
        this.ontrack?.({ streams: [context.createMediaStreamDestination().stream] })
      }
      close() {
        this.connectionState = 'closed'
        this.onconnectionstatechange?.()
      }
    }
    Object.defineProperty(window, 'RTCPeerConnection', { value: Peer })
  })
}

test(
  {
    name: 'voice presence mounts its GPU canvas within mobile bounds and restores the chat and draft on end',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: '# Test notebook\n', tempPrefix: 'voice-presence-', day: true },
      async ({ page, origin, errors }) => {
        const turns = [
          { role: 'user', content: 'Plan the Atlas launch.' },
          { role: 'assistant', content: 'Start with the demo.' },
        ]
        const external: string[] = []
        const retiredAssets: string[] = []
        await mockMedia(page)
        page.on('request', (request) => {
          const pathname = new URL(request.url()).pathname
          if (/\.(?:glb|gltf)$/.test(pathname) || pathname.includes('headaudio')) retiredAssets.push(pathname)
        })
        await page.route('**/*', (route) => {
          const url = route.request().url()
          if (new URL(url).origin === origin) return route.continue()
          external.push(url)
          return route.abort()
        })
        await page.route('**/voice/**', (route) =>
          route.fulfill({
            json: route.request().url().endsWith('/session')
              ? {
                  sessionId: 'live_test',
                  sdp: 'mock-answer',
                  model: 'mock-live',
                  voice: 'mock-blue',
                  opening: 'Listen to the user.',
                  instructions: 'You are Sky.',
                  tools: [],
                }
              : { ok: true },
          }),
        )
        await page.route('**/chat', (route) => route.fulfill({ json: { threads: [] } }))
        await page.route('**/chat/**', (route) => {
          const pathname = new URL(route.request().url()).pathname
          if (pathname.endsWith('/settings')) {
            return route.fulfill({
              json: {
                model: {
                  current: 'test',
                  default: 'test',
                  choices: [{ name: 'test', label: 'Test model', provider: 'Test', roles: ['Thinking'] }],
                },
                contextTokens: 0,
                saves: true,
                kept: 0,
                documents: 0,
              },
            })
          }
          if (pathname.endsWith('/voice')) {
            const body = route.request().postDataJSON() as { after: number; turns: VoiceTurn[] }
            const appended = voiceConversation(body.turns)
            turns.push(...appended)
            return route.fulfill({ json: { appended: appended.length } })
          }
          return route.fulfill({ json: { turns, documents: 0, kept: 0, busy: false, plan: null } })
        })

        await page.goto(`${origin}/thread/voice-test`)
        await page.getByText('Start with the demo.', { exact: true }).waitFor()
        const composer = page.getByRole('textbox', { name: 'Message sky…', exact: true, includeHidden: true })
        const presence = page.locator('.sky-voice-presence')
        const draft = 'Keep this unsent thought for later.'
        await composer.fill(draft)
        await page.getByRole('button', { name: 'Start voice chat', exact: true }).click()
        await page.locator('.sky-voice-bar[data-phase="starting"]').waitFor()
        assert({
          given: 'voice is connecting with a prior conversation and an unsent draft',
          should: 'show Sky and call controls while hiding the conversation and composer',
          actual: {
            presence: await presence.isVisible(),
            sky: await presence.getByText('Sky', { exact: true }).isVisible(),
            sonny: await presence.getByText('Sonny', { exact: true }).isVisible(),
            previous: await page.getByText('Start with the demo.', { exact: true }).isVisible(),
            composer: await composer.isVisible(),
            end: await page.getByRole('button', { name: 'End voice', exact: true }).isVisible(),
          },
          expected: { presence: true, sky: true, sonny: false, previous: false, composer: false, end: true },
        })

        await page.waitForFunction(() => (window as unknown as { mockVoice: BrowserVoice }).mockVoice.ready === 1)
        await page.evaluate(() => (window as unknown as { mockVoice: BrowserVoice }).mockVoice.connect())
        await page.locator('.sky-voice-bar[data-phase="live"]').waitFor()
        await page.locator('.sky-voice-presence[aria-busy="false"]').waitFor()
        assert({
          given: 'the cloud form initializes in a connected call',
          should: 'render one accessible GPU visual without avatar assets or a loading error',
          actual: {
            clouds: await presence.getByRole('img').count(),
            canvases: await presence.locator('canvas').evaluateAll((canvases) =>
              canvases.map((element) => {
                const canvas = element as HTMLCanvasElement
                const rect = canvas.getBoundingClientRect()
                return canvas.width > 0 && canvas.height > 0 && rect.width > 0 && rect.height > 0
              }),
            ),
            renderer: await presence
              .locator('canvas')
              .evaluateAll((canvases) =>
                canvases.map((canvas) =>
                  ['WebGPU', 'WebGL2'].includes((canvas as HTMLCanvasElement).dataset.renderer ?? ''),
                ),
              ),
            retry: await presence.getByRole('button', { name: 'Retry voice visuals', exact: true }).count(),
            retiredAssets,
          },
          expected: { clouds: 1, canvases: [true], renderer: [true], retry: 0, retiredAssets: [] },
        })

        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForFunction(() => document.querySelector('.sky-side')!.getBoundingClientRect().right <= 0)
        await page.getByRole('button', { name: 'End voice', exact: true }).click({ trial: true })
        assert({
          given: 'the voice stage is viewed on a narrow screen',
          should: 'keep the cloud form inside the viewport and the end-call control available',
          actual: {
            clouds: await presence.locator('canvas').evaluateAll((canvases) =>
              canvases.map((canvas) => {
                const rect = canvas.getBoundingClientRect()
                return rect.left >= 0 && rect.right <= window.innerWidth && rect.width > 0
              }),
            ),
            end: await page.getByRole('button', { name: 'End voice', exact: true }).isVisible(),
          },
          expected: { clouds: [true], end: true },
        })

        await page.evaluate(() => {
          const { emit } = (window as unknown as { mockVoice: BrowserVoice }).mockVoice
          emit({
            type: 'session.input_transcript.delta',
            delta: 'What should the demo show?',
            start_ms: 1000,
            end_ms: 1800,
          })
          emit({
            type: 'session.output_transcript.delta',
            delta: 'Show the first complete workflow.',
            start_ms: 2000,
            end_ms: 3000,
          })
        })
        await page.getByRole('button', { name: 'End voice', exact: true }).click()
        await page.getByText('Sky: Show the first complete workflow.', { exact: true }).waitFor()
        assert({
          given: 'the user ends voice after a spoken exchange',
          should: 'restore the prior chat, spoken exchange, and unsent draft, release the mic, and avoid errors',
          actual: {
            previous: await page.getByText('Start with the demo.', { exact: true }).isVisible(),
            question: await page.getByText('What should the demo show?', { exact: true }).isVisible(),
            composer: await composer.isVisible(),
            draft: await composerText(composer),
            presence: await presence.count(),
            stopped: await page.evaluate(() =>
              (window as unknown as { mockVoice: BrowserVoice }).mockVoice.microphones.map(
                (track) => track.readyState === 'ended',
              ),
            ),
            external,
            retiredAssets,
            errors,
          },
          expected: {
            previous: true,
            question: true,
            composer: true,
            draft,
            presence: 0,
            stopped: [true],
            external: [],
            retiredAssets: [],
            errors: [],
          },
        })
      },
    )
  },
)
