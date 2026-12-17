import { setTimeout as delay } from 'node:timers/promises'
import type { Locator, Page } from 'playwright'
import { SensitiveValue } from '#lib/credentials/SensitiveValue.ts'
import { assert, test } from '#test'
import type { PageProtocol } from './existing/connection.ts'
import { signInWithStoredLogin, type StoredLoginForm } from './storedLogin.ts'

const FORM: StoredLoginForm = {
  loginUrl: 'https://atlas.example/account/login',
  username: '#email',
  password: '#password',
  submit: 'button[type="submit"]',
  verificationToken: 'input[name="cf-turnstile-response"]',
}

const login = () => ({
  username: new SensitiveValue('jane@example.com'),
  password: new SensitiveValue('mock-Atlas-password-497!'),
})

interface FakeLoginPageOptions {
  onCurrent?: (call: number) => Promise<boolean> | boolean
  onTokenCheck?: (call: number) => Promise<string> | string
  onSubmit?: () => Promise<void> | void
  onErrorCheck?: (call: number) => Promise<boolean> | boolean
}

function fakeLoginTarget(options: FakeLoginPageOptions = {}) {
  let currentUrl = 'about:blank'
  let currentCalls = 0
  let tokenChecks = 0
  let errorChecks = 0
  let submits = 0
  let usedInputValue = 0

  const makeHandle = (kind: 'username' | 'password' | 'submit') => ({
    fill: async () => {},
    click: async () => {
      if (kind !== 'submit') return
      submits++
      await options.onSubmit?.()
    },
    evaluate: async () => {
      if (kind !== 'password') return true
      currentCalls++
      return options.onCurrent ? await options.onCurrent(currentCalls) : true
    },
    dispose: async () => {},
  })

  const page = {
    url: () => currentUrl,
    isClosed: () => false,
    addInitScript: async () => {},
    evaluate: async () => {},
    goto: async (url: string) => {
      currentUrl = url
    },
    locator: (selector: string) => {
      if (selector === FORM.username || selector === FORM.password || selector === FORM.submit) {
        const kind = selector === FORM.username ? 'username' : selector === FORM.password ? 'password' : 'submit'
        return {
          filter: () => ({
            count: async () => 1,
            elementHandle: async () => makeHandle(kind),
          }),
        } as unknown as Locator
      }
      if (selector === FORM.verificationToken) {
        return {
          first: () => ({
            count: async () => 1,
            inputValue: async () => {
              usedInputValue++
              throw new Error('Unexpected inputValue call with short timeout')
            },
            evaluateAll: async () => {
              tokenChecks++
              const value = options.onTokenCheck ? await options.onTokenCheck(tokenChecks) : ''
              return value !== ''
            },
          }),
        } as unknown as Locator
      }
      const countCheck = async () => {
        errorChecks++
        return (options.onErrorCheck ? await options.onErrorCheck(errorChecks) : false) ? 1 : 0
      }
      return {
        count: countCheck,
        filter: () => ({ count: countCheck }),
      } as unknown as Locator
    },
  } as unknown as Page

  const protocol = async () =>
    ({
      on: () => {},
      send: async () => ({ frameTree: { frame: { id: 'frame-1' } } }),
    }) as unknown as PageProtocol

  return {
    target: { page, protocol },
    setUrl: (url: string) => {
      currentUrl = url
    },
    stats: () => ({ currentCalls, tokenChecks, errorChecks, submits, usedInputValue }),
  }
}

test('verification wait rechecks after slow controls.current() crosses the deadline', async () => {
  let token = ''
  const fake = fakeLoginTarget({
    onTokenCheck: () => token,
    onCurrent: async (call) => {
      // Calls 1..4 run during captureControls and before/during/after fill;
      // call 5 runs inside the verification loop after the initial empty token check.
      if (call === 5) {
        await delay(70)
        token = 'token-atlas'
      }
      return true
    },
    onSubmit: () => fake.setUrl('https://atlas.example/'),
  })

  const result = await signInWithStoredLogin(fake.target, FORM, login(), {
    signedIn: async () => true,
    verificationWaitMs: 40,
    timeoutMs: 500,
    pollMs: 10,
    settleMs: 1,
  })

  assert({
    given: 'controls.current() stalls past verificationWaitMs while the token arrives',
    should: 'run a final token check at or after the deadline without calling inputValue and complete sign-in',
    actual: [result.status, fake.stats().submits, fake.stats().tokenChecks >= 2, fake.stats().usedInputValue],
    expected: ['signed_in', 1, true, 0],
  })
})

test('verification wait rechecks after a slow first token check crosses the deadline', async () => {
  let token = ''
  const fake = fakeLoginTarget({
    onTokenCheck: async (call) => {
      if (call === 1) {
        await delay(70)
        token = 'token-atlas'
        return ''
      }
      return token
    },
    onSubmit: () => fake.setUrl('https://atlas.example/'),
  })

  const result = await signInWithStoredLogin(fake.target, FORM, login(), {
    signedIn: async () => true,
    verificationWaitMs: 40,
    timeoutMs: 500,
    pollMs: 10,
    settleMs: 1,
  })

  assert({
    given: 'the initial token read stalls past verificationWaitMs while the token fills in the page',
    should: 'recheck at or after the deadline instead of treating the stale empty read as final',
    actual: [result.status, fake.stats().submits, fake.stats().tokenChecks],
    expected: ['signed_in', 1, 2],
  })
})

test('verification wait clamps sleep to remaining budget and checks at deadline when pollMs exceeds wait', async () => {
  let token = ''
  const fake = fakeLoginTarget({
    onTokenCheck: (call) => {
      if (call === 1) {
        token = 'token-atlas'
        return ''
      }
      return token
    },
    onSubmit: () => fake.setUrl('https://atlas.example/'),
  })

  const start = performance.now()
  const result = await signInWithStoredLogin(fake.target, FORM, login(), {
    signedIn: async () => true,
    verificationWaitMs: 40,
    timeoutMs: 50,
    pollMs: 5_000,
    settleMs: 1,
  })
  const elapsed = performance.now() - start

  assert({
    given: 'pollMs is much larger than verificationWaitMs and the token fills before the deadline',
    should: 'clamp waits to their deadlines, recheck at deadline, and sign in without sleeping pollMs',
    actual: [result.status, fake.stats().submits, fake.stats().tokenChecks, elapsed < 2_000],
    expected: ['signed_in', 1, 2, true],
  })
})

test('verification wait checks an already-filled token even when verificationWaitMs is zero', async () => {
  const fake = fakeLoginTarget({
    onTokenCheck: () => 'token-atlas',
    onSubmit: () => fake.setUrl('https://atlas.example/'),
  })

  const result = await signInWithStoredLogin(fake.target, FORM, login(), {
    signedIn: async () => true,
    verificationWaitMs: 0,
    timeoutMs: 500,
    pollMs: 10,
    settleMs: 1,
  })

  assert({
    given: 'a zero verification wait budget with a token already present',
    should: 'check at least once and submit immediately',
    actual: [result.status, fake.stats().submits],
    expected: ['signed_in', 1],
  })
})

test('post-submit answer wait rechecks after slow IPC crosses timeoutMs', async () => {
  const fake = fakeLoginTarget({
    onTokenCheck: () => 'token-atlas',
    onErrorCheck: async (call) => {
      if (call === 1) {
        await delay(70)
        fake.setUrl('https://atlas.example/')
      }
      return false
    },
  })

  const result = await signInWithStoredLogin(fake.target, FORM, login(), {
    signedIn: async () => true,
    verificationWaitMs: 100,
    timeoutMs: 40,
    pollMs: 10,
    settleMs: 1,
  })

  assert({
    given: 'the site navigates while an answer poll check stalls past timeoutMs',
    should: 'run a final post-deadline check and observe the completed sign-in',
    actual: [result.status, fake.stats().submits],
    expected: ['signed_in', 1],
  })
})

test('stuck verification wait stops promptly at verificationWaitMs without oversleeping pollMs', async () => {
  const fake = fakeLoginTarget({
    onTokenCheck: () => '',
  })

  const start = performance.now()
  const result = await signInWithStoredLogin(fake.target, FORM, login(), {
    signedIn: async () => false,
    verificationWaitMs: 40,
    timeoutMs: 500,
    pollMs: 5_000,
    settleMs: 1,
  })
  const elapsed = performance.now() - start

  assert({
    given: 'a verification token that never fills and pollMs larger than verificationWaitMs',
    should: 'return needs_person promptly without submitting or oversleeping pollMs',
    actual: [result.status, fake.stats().submits, fake.stats().tokenChecks >= 2, elapsed < 2_000],
    expected: ['needs_person', 0, true, true],
  })
})

test('verification wait stops immediately when the login form changes while waiting', async () => {
  const fake = fakeLoginTarget({
    onTokenCheck: () => '',
    onCurrent: (call) => call < 5,
  })

  const result = await signInWithStoredLogin(fake.target, FORM, login(), {
    signedIn: async () => false,
    verificationWaitMs: 5_000,
    timeoutMs: 500,
    pollMs: 10,
    settleMs: 1,
  })

  assert({
    given: 'the login page changes while waiting for the verification token',
    should: 'abort immediately as needs_person without submitting',
    actual: [result.status, result.reason, fake.stats().submits],
    expected: ['needs_person', 'The sign-in page changed while waiting for the site’s check.', 0],
  })
})
