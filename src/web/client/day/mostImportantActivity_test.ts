import { assert, test } from '#test'
import {
  holdMostImportantActivity,
  type MostImportantActivityHost,
  type MostImportantActivityPayload,
  type MostImportantActivitySendOptions,
} from './mostImportantActivity.ts'

interface SentCall {
  ymd: string
  body: MostImportantActivityPayload
  keepalive: boolean
  signal?: AbortSignal
}

function page() {
  let visible = true
  let nextId = 0
  let interval: (() => void) | null = null
  let pageHide: (() => void) | null = null
  let pageShow: (() => void) | null = null
  let visibilityChange: (() => void) | null = null
  const sent: SentCall[] = []
  const host: MostImportantActivityHost = {
    newId: () => `session-${++nextId}`,
    visible: () => visible,
    send: (ymd, body, options: MostImportantActivitySendOptions) => {
      sent.push({ ymd, body, keepalive: options.keepalive, signal: options.signal })
    },
    every: (listener) => {
      interval = listener
      return () => {
        interval = null
      }
    },
    onPageHide: (listener) => {
      pageHide = listener
      return () => {
        pageHide = null
      }
    },
    onPageShow: (listener) => {
      pageShow = listener
      return () => {
        pageShow = null
      }
    },
    onVisibilityChange: (listener) => {
      visibilityChange = listener
      return () => {
        visibilityChange = null
      }
    },
  }
  return {
    host,
    sent,
    listening: () => Boolean(interval || pageHide || pageShow || visibilityChange),
    tick: () => interval?.(),
    hidePage: () => pageHide?.(),
    showPage: () => {
      visible = true
      pageShow?.()
    },
    setVisible: (next: boolean) => {
      visible = next
      visibilityChange?.()
    },
  }
}

test('pagehide followed by hidden visibilitychange releases once without re-acquiring the hold', () => {
  const browser = page()
  const stop = holdMostImportantActivity('2030-06-17', browser.host)
  const initialSignal = browser.sent[0]?.signal

  // Chromium fires pagehide and then visibilitychange(hidden) during a reload or tab close.
  browser.hidePage()
  browser.setVisible(false)
  browser.tick()
  stop()

  assert({
    given: 'a reload while the composer is open, firing pagehide then visibilitychange(hidden)',
    should:
      'abort the in-flight renewal, send one keepalive release, ignore hidden visibilitychange and stop listening',
    actual: {
      aborted: initialSignal?.aborted,
      calls: browser.sent.map(({ ymd, body, keepalive }) => ({ ymd, body, keepalive })),
      listening: browser.listening(),
    },
    expected: {
      aborted: true,
      calls: [
        { ymd: '2030-06-17', body: { id: 'session-1', active: true }, keepalive: false },
        { ymd: '2030-06-17', body: { id: 'session-1', active: false }, keepalive: true },
      ],
      listening: false,
    },
  })
})

test('visibilitychange renews only on visible, and bfcache pageshow starts a fresh session ID', () => {
  const browser = page()
  const stop = holdMostImportantActivity('2030-06-17', browser.host)

  browser.setVisible(false)
  browser.tick()
  browser.setVisible(true)
  browser.hidePage()
  browser.setVisible(false)
  browser.showPage()
  browser.tick()
  stop()

  assert({
    given:
      'hiding and ticking in a background tab, returning, then bfcache pagehide and pageshow, then closing the dialog',
    should:
      'skip renewal and interval ticks when hidden, renew when visible, mint a fresh session ID after pagehide, and release it on close',
    actual: browser.sent.map(({ body, keepalive }) => ({ ...body, keepalive })),
    expected: [
      { id: 'session-1', active: true, keepalive: false },
      { id: 'session-1', active: true, keepalive: false },
      { id: 'session-1', active: false, keepalive: true },
      { id: 'session-2', active: true, keepalive: false },
      { id: 'session-2', active: true, keepalive: false },
      { id: 'session-2', active: false, keepalive: true },
    ],
  })
})
