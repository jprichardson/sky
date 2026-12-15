import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import type { Locator, Page } from 'playwright'
import type { CaptureRequest, CaptureResponse } from '#lib/workstreams/captureTypes.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import { ActivitySchema, type WorkstreamRecord, type WorkstreamReport } from '#lib/workstreams/types.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'

const INTENTION = 'Bring 12 customers into the Atlas pilot.'
const SUGGESTION = 'Launch the Atlas pilot with twelve invited customers.'
const QUESTION = 'Is the vendor approval still holding up invitations?'
const CONTEXT = 'The pilot scope is agreed. Customer invitations are the next step.'
const NOW = '2025-03-15 12:00'

/** With `underProject`, the item is in view on the map beneath the open project's dialog, so it has no hit target yet. */
async function visibleCanvasItem(page: Page, selector: string, underProject = false): Promise<void> {
  await page.waitForFunction(
    ({ target, underProject }) => {
      const canvas = document.querySelector('.sky-workstreams-canvas')
      const card = document.querySelector(target)
      if (!canvas || !card) return false
      const viewport = canvas.getBoundingClientRect()
      const rect = card.getBoundingClientRect()
      const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return (
        rect.width > 0 &&
        rect.left >= viewport.left &&
        rect.right <= viewport.right &&
        rect.top >= viewport.top &&
        rect.bottom <= viewport.bottom &&
        (underProject || (!!center && card.contains(center)))
      )
    },
    { target: selector, underProject },
    { timeout: 2000 },
  )
}

interface CaptureCall {
  input: CaptureRequest
  resolve: (response: CaptureResponse) => void
  reject: (error: Error) => void
}

function captureResponse(input: CaptureRequest, changes: Partial<CaptureResponse> = {}): CaptureResponse {
  return {
    title: 'Atlas pilot',
    outcome: input.intent,
    suggestedOutcome: SUGGESTION,
    understanding: CONTEXT,
    horizon: input.horizon ?? 'few-months',
    horizonLabel: input.horizon === 'few-weeks' ? 'A few weeks' : 'A few months',
    question: null,
    sources: [{ id: 'synthetic-notes', path: 'time/pilot-notes.md', label: 'Pilot notes' }],
    contextLimited: false,
    ...changes,
  }
}

const timing: Partial<CaptureResponse> = {
  horizon: null,
  horizonLabel: 'Timing not set',
  question: { field: 'timing', prompt: 'Roughly when do you want this done?', choices: [] },
}
const clarification: Partial<CaptureResponse> = {
  question: { field: 'situation', prompt: QUESTION, choices: [] },
}

async function captureFixture(mobile = false, theme: 'light' | 'dark' = 'light') {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-capture-wizard-'))
  const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root, () =>
    NOW.slice(0, 10),
  )
  const calls: CaptureCall[] = []
  const waiters = new Set<() => void>()
  const waitForCalls = (count: number) =>
    new Promise<void>((resolve, reject) => {
      if (calls.length >= count) {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        waiters.delete(check)
        reject(new Error(`Timed out waiting for capture call #${count}`))
      }, 10_000)
      const check = () => {
        if (calls.length < count) return
        clearTimeout(timer)
        waiters.delete(check)
        resolve()
      }
      waiters.add(check)
    })
  const app = createTestHttpApp([path.join(root, 'workstreams'), path.join(root, 'time')], {
    chat: {
      timeDir: path.join(root, 'time'),
      createSession: async () => {
        throw new Error('The capture fixture never starts a chat.')
      },
    },
    workstreams: {
      store,
      now: () => NOW,
      today: () => NOW.slice(0, 10),
      setup: async () => ({}),
      automation: async () => null,
      capture: (input) =>
        new Promise((resolve, reject) => {
          calls.push({ input, resolve, reject })
          for (const notify of waiters) notify()
        }),
      draft: async () => {
        throw new Error('Capture must not request a full project draft.')
      },
      run: async () => {
        throw new Error('This fixture creates human-led work only.')
      },
      planDay: async () => {
        throw new Error('The capture fixture never changes a day.')
      },
    },
  })
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  const browser = await launchSharedBrowser()
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    isMobile: mobile,
    hasTouch: mobile,
  })
  page.setDefaultTimeout(10_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/settings/_api/settings', (route) => route.fulfill({ json: { theme, textSize: 'normal' } }))
  await page.goto(`http://127.0.0.1:${address.port}/projects`)
  if (theme === 'dark')
    await page.waitForFunction(() => document.documentElement.getAttribute('data-mantine-color-scheme') === 'dark')
  // The capture dialog. The project it creates opens as a dialog of its own on a wide screen.
  const dialog = page.getByRole('dialog').and(page.locator(':not(.sky-workstream-dialog)'))
  const intention = () => dialog.getByRole('textbox', { name: 'What do you want to get done?', exact: true })
  const submit = async (text: string) => {
    const target = calls.length + 1
    const box = page.getByRole('textbox', { name: 'What do you want to get done?', exact: true })
    await box.fill(text)
    if (mobile) await page.getByRole('button', { name: 'Send', exact: true }).click()
    else await box.press('Enter')
    await waitForCalls(target)
  }
  const answer = async (index: number, changes: Partial<CaptureResponse> = {}) => {
    await waitForCalls(index + 1)
    calls[index]!.resolve(captureResponse(calls[index]!.input, changes))
  }
  const screenshot = async (name: string) => {
    await maybeScreenshot(page, name, { envVar: 'SKY_WORKSTREAM_CAPTURE_SCREENSHOTS', animations: 'disabled' })
  }
  return {
    root,
    store,
    page,
    dialog,
    intention,
    calls,
    errors,
    waitForCalls,
    submit,
    answer,
    screenshot,
    cleanup: async () => {
      for (const call of calls) call.resolve(captureResponse(call.input))
      await browser.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
    },
  }
}

/** Real touch input exercises the browser's pointer/touch dispatch and scrolling, rather than calling React handlers. */
async function swipe(page: Page, target: Locator, dx: number, dy = 0): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  const rect = await target.boundingBox()
  if (!rect) throw new Error('Missing swipe target')
  const x = rect.x + (dx < 0 ? 0.8 : 0.2) * rect.width
  const y = rect.y + rect.height / 2
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let step = 1; step <= 6; step++)
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: x + (dx * step) / 6, y: y + (dy * step) / 6 }],
      })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await session.detach()
  }
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox()
  if (!box) throw new Error('Missing browser fixture control.')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function choose(page: Page, label: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

async function clickEdge(page: Page, name: RegExp): Promise<void> {
  const point = await page.getByRole('button', { name }).evaluate((element) => {
    const edge = element as SVGPathElement
    const middle = edge.getPointAtLength(edge.getTotalLength() / 2)
    const matrix = edge.getScreenCTM()!
    return {
      x: matrix.a * middle.x + matrix.c * middle.y + matrix.e,
      y: matrix.b * middle.x + matrix.d * middle.y + matrix.f,
    }
  })
  await page.mouse.click(point.x, point.y)
}

test(
  {
    name: 'overview recovers existing work from distant saved cameras and leaves later navigation alone',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await captureFixture()
    const id = 'existing-atlas-pilot'
    const card = `.sky-workstreams-card[data-workstream="${id}"]`
    try {
      await f.store.create({ id, title: 'Atlas pilot', outcome: 'Bring twelve customers into the pilot.' }, NOW)
      await writeFile(path.join(f.store.stateDir, 'layout.json'), JSON.stringify({ [id]: { x: -840, y: -480 } }))
      await f.page.evaluate(() => {
        localStorage.setItem('sky-workstreams-view', 'map')
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: -12000, y: 9000, zoom: 1 }))
        localStorage.setItem('sky-workstreams-camera-timeline', JSON.stringify({ x: 14000, y: -16000, zoom: 1 }))
      })
      await f.page.reload()
      await f.page.locator(card).waitFor()
      await visibleCanvasItem(f.page, card)
      assert({
        given:
          'an overview reload at 100% with a distant saved camera and an existing card at negative world coordinates',
        should: 'show the complete card with a real hit target without selecting it or opening details',
        actual: [
          new URL(f.page.url()).pathname,
          await f.page.locator(card).getAttribute('data-selected'),
          await f.page.locator('.sky-workstream-detail').count(),
        ],
        expected: ['/projects', 'false', 0],
      })
      await f.screenshot('overview-negative-map.png')

      const world = f.page.locator('.sky-canvas-world')
      const pan = async (x: number, y: number) => {
        const previous = await world.getAttribute('style')
        const canvas = await f.page.locator('.sky-workstreams-canvas').boundingBox()
        if (!canvas) throw new Error('Missing canvas')
        await f.page.mouse.move(canvas.x + canvas.width / 4, canvas.y + canvas.height * 0.75)
        await f.page.mouse.wheel(x, y)
        await f.page.waitForFunction(
          (before) => document.querySelector('.sky-canvas-world')?.getAttribute('style') !== before,
          previous,
        )
      }
      // Only a narrow window leaves the map in reach beside an open project; a wide one covers it with a dialog.
      await f.page.setViewportSize({ width: 880, height: 1000 })
      await visibleCanvasItem(f.page, card)
      await f.page.locator(card).locator('.sky-workstreams-card-open').click()
      await f.page.locator('.sky-workstream-detail').waitFor()
      await pan(12000, -9000)
      await f.page.getByRole('button', { name: 'Close project', exact: true }).click()
      await visibleCanvasItem(f.page, card)
      await f.page.setViewportSize({ width: 1440, height: 1000 })
      await visibleCanvasItem(f.page, card)
      assert({
        given: 'the camera moved away while details were open',
        should: 'recover the unselected overview when details close',
        actual: [new URL(f.page.url()).pathname, await f.page.locator(card).getAttribute('data-selected')],
        expected: ['/projects', 'false'],
      })

      await f.page.getByText('Timeline', { exact: true }).click()
      const lane = `.sky-workstreams-lane-label[data-workstream="${id}"]`
      await visibleCanvasItem(f.page, lane)
      assert({
        given: 'switching to Timeline with its own offscreen saved camera',
        should: 'show a complete, clickable lane label without opening details',
        actual: [
          await f.page.locator(lane).getAttribute('data-selected'),
          await f.page.locator('.sky-workstream-detail').count(),
        ],
        expected: ['false', 0],
      })
      await f.screenshot('overview-recovered-timeline.png')
      await f.page.evaluate(() => {
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: 16000, y: -12000, zoom: 1 }))
      })
      await f.page.getByText('Map', { exact: true }).click()
      await visibleCanvasItem(f.page, card)

      await pan(12000, -9000)
      const panned = await world.getAttribute('style')
      await f.page.getByRole('button', { name: 'Zoom in (+)', exact: true }).click()
      await f.page.waitForFunction(
        (previous) => document.querySelector('.sky-canvas-world')?.getAttribute('style') !== previous,
        panned,
      )
      const userCamera = await world.getAttribute('style')
      const [refreshed] = await Promise.all([
        f.page.waitForResponse(
          (result) => result.url().endsWith('/workstreams/_api/status') && result.status() === 200,
        ),
        f.page.evaluate(() => window.dispatchEvent(new Event('focus'))),
      ])
      await refreshed.finished()
      await f.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert({
        given: 'manual pan away and zoom on the recovered overview followed by the polling refresh path',
        should: 'preserve the owner’s camera without repeatedly recentering or starting a capture',
        actual: [await world.getAttribute('style'), f.calls.length, f.errors],
        expected: [userCamera, 0, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'capture wizard restores visited steps, invalidates edited branches, adopts wording by choice and retries ambiguous saves',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await captureFixture()
    const nav = f.dialog.getByRole('navigation', { name: 'Project setup steps' })
    const back = f.dialog.getByRole('button', { name: 'Back', exact: true })
    const next = f.dialog.getByRole('button', { name: 'Continue', exact: true })
    const ready = f.dialog.getByRole('button', { name: 'Start project', exact: true })
    const question = f.dialog.getByRole('textbox', { name: QUESTION, exact: true })
    try {
      await f.submit(INTENTION)
      await f.answer(0, timing)
      await f.dialog.getByRole('button', { name: 'A few months', exact: true }).waitFor()
      await back.click()
      assert({
        given: 'the first timing question and a step back',
        should: 'restore the original intention as editable text',
        actual: await f.intention().inputValue(),
        expected: INTENTION,
      })
      await next.click()
      await f.dialog.getByRole('button', { name: 'A few months', exact: true }).waitFor()
      assert({
        given: 'unchanged forward navigation to a visited question',
        should: 'restore the result without another model request',
        actual: f.calls.length,
        expected: 1,
      })
      await f.dialog.getByRole('button', { name: 'A few months', exact: true }).click()
      assert({
        given: 'a timing option selected before Continue',
        should: 'mark the choice without submitting or creating work',
        actual: [
          await f.dialog.getByRole('button', { name: 'A few months', exact: true }).getAttribute('aria-pressed'),
          f.calls.length,
          (await f.store.list()).length,
        ],
        expected: ['true', 1, 0],
      })
      await next.click()
      await f.answer(1, clarification)
      await question.fill('The vendor approved the scope.')
      await question.press('Enter')
      await f.answer(2)
      await ready.waitFor()
      assert({
        given: 'a complete starting point with context and alternative wording from Sky',
        should: 'keep the original outcome and leave both context and suggested wording secondary',
        actual: [
          await f.dialog.locator('.sky-workstream-capture-outcome').textContent(),
          await f.dialog.getByText(CONTEXT, { exact: true }).isVisible(),
          await f.dialog.getByText(SUGGESTION, { exact: true }).isVisible(),
          (await f.store.list()).length,
        ],
        expected: [INTENTION, false, false, 0],
      })
      await f.dialog.getByText('Context Sky found', { exact: true }).click()
      await f.dialog.getByText(CONTEXT, { exact: true }).waitFor()
      await f.dialog.getByText('Context Sky found', { exact: true }).click()
      await back.click()
      assert({
        given: 'Back from review to the answered question',
        should: 'restore the exact answer draft',
        actual: await question.inputValue(),
        expected: 'The vendor approved the scope.',
      })
      await next.click()
      await ready.waitFor()
      assert({
        given: 'an unchanged answer revisited and continued',
        should: 'reuse the review instead of asking Sky again',
        actual: f.calls.length,
        expected: 3,
      })

      await nav.getByRole('button', { name: 'Timing', exact: true }).click()
      await f.dialog.getByRole('button', { name: 'This week', exact: true }).click()
      await next.click()
      await f.dialog.getByRole('button', { name: 'Add to this week', exact: true }).waitFor()
      assert({
        given: 'timing changed to this week after reaching a project review',
        should: 'replace the old creation action without saving anything',
        actual: [await ready.count(), f.calls.length, (await f.store.list()).length],
        expected: [0, 3, 0],
      })
      await nav.getByRole('button', { name: 'Timing', exact: true }).click()
      await f.dialog.getByRole('button', { name: 'A few weeks', exact: true }).click()
      await next.click()
      await f.waitForCalls(4)
      assert({
        given: 'another timing change while the new result is pending',
        should: 'invalidate both previous final actions',
        actual: [await ready.count(), await f.dialog.getByRole('button', { name: 'Add to this week' }).count()],
        expected: [0, 0],
      })
      await f.answer(3, clarification)
      await question.waitFor()
      assert({
        given: 'the same useful question after the timing change',
        should: 'retain its answer as an editable draft',
        actual: await question.inputValue(),
        expected: 'The vendor approved the scope.',
      })
      await next.click()
      await f.answer(4)
      await ready.waitFor()
      await nav.getByRole('button', { name: 'Intention', exact: true }).click()
      const changed = 'Bring 24 customers into the Atlas pilot.'
      await f.intention().fill(changed)
      await next.click()
      await f.waitForCalls(6)
      assert({
        given: 'a revised original intention',
        should: 'request a new understanding before allowing creation',
        actual: [f.calls[5]!.input.intent, await ready.count(), (await f.store.list()).length],
        expected: [changed, 0, 0],
      })
      await f.answer(5)
      await ready.waitFor()
      await f.dialog.getByRole('button', { name: 'Sharpen wording', exact: true }).click()
      const outcome = f.dialog.getByRole('textbox', { name: 'Outcome', exact: true })
      assert({
        given: 'a changed intention and Sky’s proposed alternative',
        should: 'keep the current owner wording until the suggestion is explicitly selected',
        actual: await outcome.inputValue(),
        expected: changed,
      })
      await f.dialog.getByRole('button', { name: 'Use suggested wording', exact: true }).click()
      assert({
        given: 'explicit selection of Sky’s wording',
        should: 'put that suggestion into the editable outcome',
        actual: await outcome.inputValue(),
        expected: SUGGESTION,
      })
      await f.dialog.getByRole('button', { name: 'Done editing', exact: true }).click()
      await f.dialog.getByRole('checkbox', { name: 'Let Sky check in and prepare next steps', exact: true }).uncheck()
      await f.screenshot('wizard-review-desktop.png')

      // Lose the save response after the real server persists the project: retry must stay idempotent.
      const payloads: unknown[] = []
      await f.page.route('**/workstreams/_api/create', async (route) => {
        payloads.push(route.request().postDataJSON())
        const saved = await route.fetch()
        if (payloads.length === 1)
          await route.fulfill({ status: 503, json: { message: 'Synthetic response lost after saving.' } })
        else await route.fulfill({ response: saved })
      })
      await ready.click()
      const retrySave = f.dialog.getByRole('button', { name: 'Retry saving', exact: true })
      await retrySave.waitFor()
      assert({
        given: 'a save completed on the server but its response was lost',
        should: 'freeze the pending branch and offer an explicit retry',
        actual: [
          (await f.store.list()).length,
          await nav.getByRole('button', { name: 'Intention', exact: true }).isDisabled(),
          await f.dialog.getByRole('button', { name: 'Edit outcome', exact: true }).isDisabled(),
        ],
        expected: [1, true, true],
      })
      await retrySave.click()
      await f.dialog.waitFor({ state: 'hidden' })
      const items = await f.store.list()
      assert({
        given: 'retrying the ambiguous save after revisiting and editing steps',
        should: 'send the identical payload and request ID and retain exactly one project with the accepted wording',
        actual: [payloads.length, payloads[1], items.length, items[0]?.outcome, items[0]?.sky.mode, f.errors],
        expected: [2, payloads[0], 1, SUGGESTION, 'off', []],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'mobile capture swipes only between visited steps and preserves typing and vertical scrolling',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await captureFixture(true, 'dark')
    const nav = f.dialog.getByRole('navigation', { name: 'Project setup steps' })
    const next = f.dialog.getByRole('button', { name: 'Continue', exact: true })
    const timingHeading = f.dialog.getByRole('heading', { name: 'Roughly when do you want this done?', exact: true })
    const timingText = f.dialog.locator('.sky-workstream-capture-question .sky-workstream-capture-intent')
    const ready = f.dialog.getByRole('button', { name: 'Start project', exact: true })
    try {
      const initialBox = f.page.getByRole('textbox', { name: 'What do you want to get done?', exact: true })
      await initialBox.fill(INTENTION)
      await initialBox.press('Enter')
      assert({
        given: 'an intention being typed on a touch device',
        should: 'let Return add a line rather than submit',
        actual: [await initialBox.inputValue(), f.calls.length],
        expected: [INTENTION + '\n', 0],
      })
      await f.submit(INTENTION)
      await f.answer(0, timing)
      await timingHeading.waitFor()
      await swipe(f.page, timingText, -140)
      assert({
        given: 'a left swipe toward a step that has not been reached',
        should: 'stay on timing without submitting a choice or creating work',
        actual: [await timingHeading.isVisible(), f.calls.length, (await f.store.list()).length],
        expected: [true, 1, 0],
      })
      await swipe(f.page, timingText, 140)
      await f.intention().waitFor()
      assert({
        given: 'the original intention reopened by a right swipe',
        should: 'restore its text without another request',
        actual: [await f.intention().inputValue(), f.calls.length],
        expected: [INTENTION, 1],
      })
      await swipe(f.page, f.intention(), -140)
      assert({
        given: 'a horizontal drag beginning inside the text input',
        should: 'leave the current step and text intact',
        actual: [await f.intention().isVisible(), await f.intention().inputValue()],
        expected: [true, INTENTION],
      })
      await next.click()
      await timingHeading.waitFor()
      await f.dialog.getByRole('button', { name: 'A few months', exact: true }).click()
      await next.click()
      await f.answer(1)
      await ready.waitFor()
      const outcome = f.dialog.locator('.sky-workstream-capture-outcome')
      await swipe(f.page, outcome, -140)
      assert({
        given: 'a left swipe on the final review',
        should: 'never substitute for Start project',
        actual: [await ready.isVisible(), (await f.store.list()).length],
        expected: [true, 0],
      })
      await swipe(f.page, outcome, 140)
      await timingHeading.waitFor()
      await swipe(f.page, timingText, -140)
      await ready.waitFor()
      await swipe(f.page, outcome, 10, 100)
      assert({
        given: 'visited-step horizontal navigation followed by a mostly vertical gesture',
        should: 'restore the review without another request and keep vertical scrolling on that step',
        actual: [await ready.isVisible(), f.calls.length, (await f.store.list()).length],
        expected: [true, 2, 0],
      })
      await f.dialog.getByRole('button', { name: 'Edit outcome', exact: true }).click()
      const edit = f.dialog.getByRole('textbox', { name: 'Outcome', exact: true })
      await edit.press('Enter')
      await swipe(f.page, edit, 140)
      assert({
        given: 'typing and dragging within the outcome editor',
        should: 'preserve editing and keep the original wording available',
        actual: [
          await edit.isVisible(),
          (await edit.inputValue()).replace('\n', ''),
          (await edit.inputValue()).includes('\n'),
          f.calls.length,
        ],
        expected: [true, INTENTION, true, 2],
      })
      await edit.fill(INTENTION)
      await f.page.setViewportSize({ width: 390, height: 430 })
      await f.dialog.getByRole('button', { name: 'Done editing', exact: true }).scrollIntoViewIfNeeded()
      await f.screenshot('wizard-mobile-keyboard-dark.png')
      await f.dialog.getByRole('button', { name: 'Done editing', exact: true }).click()
      await ready.scrollIntoViewIfNeeded()
      await f.page.setViewportSize({ width: 390, height: 844 })
      await f.screenshot('wizard-review-mobile-dark.png')
      assert({
        given: 'mobile editing, navigation and a reduced keyboard viewport',
        should: 'keep the final action reachable without horizontal overflow, unsolicited saves or browser errors',
        actual: [
          await ready.isVisible(),
          await f.page.evaluate(() => document.documentElement.scrollWidth),
          await nav.getByRole('button', { name: 'Review', exact: true }).isEnabled(),
          (await f.store.list()).length,
          f.errors,
        ],
        expected: [true, 390, true, 0, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'new work joins a manually arranged group and clears filters from a zoomed-out canvas',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await captureFixture()
    const arranged = {
      'pilot-scope': { x: 4480, y: -1440, order: 0, color: 'mint' },
      'pilot-launch': { x: 4480, y: -1261, order: 1, color: 'violet' },
      'pilot-followup': { x: 4480, y: -1082, order: 2, color: 'blue' },
    }
    const status = async (): Promise<WorkstreamReport> =>
      (await f.page.request.get(new URL('/workstreams/_api/status', f.page.url()).href)).json()
    try {
      for (const [id, position] of Object.entries(arranged)) {
        await f.store.create(
          {
            id,
            title: id.replaceAll('-', ' '),
            outcome: 'Advance the Atlas pilot.',
            ...(id === 'pilot-scope'
              ? { stakeholders: [{ id: 'jane-doe', name: 'Jane Doe', role: 'Owner', contact: '' }] }
              : {}),
          },
          NOW,
        )
        const moved = await f.page.request.put(new URL('/workstreams/_api/layout', f.page.url()).href, {
          data: { id, ...position },
        })
        if (!moved.ok()) throw new Error('Could not arrange the synthetic project group.')
      }
      const before = await status()
      await f.page.evaluate(() => {
        localStorage.setItem('sky-workstreams-view', 'map')
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: -4000, y: 1700, zoom: 1 }))
      })
      await f.page.reload()
      await f.page.getByRole('button', { name: '＋ Add', exact: true }).click()
      await f.intention().fill('Prepare the Atlas customer workshop over the next few weeks.')
      await f.dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await f.answer(0, { horizon: 'few-weeks', horizonLabel: 'A few weeks' })
      await f.dialog.getByRole('checkbox', { name: 'Let Sky check in and prepare next steps', exact: true }).uncheck()
      const creation = f.page.waitForResponse(
        (value) => value.url().endsWith('/workstreams/_api/create') && value.request().method() === 'POST',
      )
      await f.dialog.getByRole('button', { name: 'Start project', exact: true }).click()
      const created = (await (await creation).json()) as WorkstreamRecord & {
        position?: WorkstreamReport['layout'][string]
      }
      await f.dialog.waitFor({ state: 'hidden' })
      const card = `.sky-workstreams-card[data-workstream="${created.id}"]`
      await visibleCanvasItem(f.page, card, true)
      const initial = await status()
      const position = initial.layout[created.id]
      assert({
        given: 'three projects manually stacked far from the default canvas origin',
        should: 'persist the new placement before revealing the created card and return that exact placement',
        actual: [Boolean(position), created.position, f.calls.length],
        expected: [true, position, 1],
      })
      if (!position) throw new Error('The newly created project has no saved canvas position.')
      const dimensions = await f.page.locator(card).evaluate((element) => ({
        width: (element as HTMLElement).offsetWidth,
        height: (element as HTMLElement).offsetHeight,
      }))
      const gaps = Object.values(arranged).map((old) => {
        const horizontal = Math.max(old.x - position.x - dimensions.width, position.x - old.x - dimensions.width, 0)
        const vertical = Math.max(old.y - position.y - dimensions.height, position.y - old.y - dimensions.height, 0)
        return Math.hypot(horizontal, vertical)
      })
      assert({
        given: 'the real card dimensions and the group’s saved positions',
        should: 'place new work adjacent to the group with separation from every existing card',
        actual: [Math.min(...gaps) <= 100, gaps.every((gap) => gap >= 40)],
        expected: [true, true],
      })
      assert({
        given: 'creation beside an existing arrangement',
        should: 'retain every prior coordinate, color, order, and canonical work revision',
        actual: [
          Object.fromEntries(Object.keys(arranged).map((id) => [id, initial.layout[id]])),
          initial.items.filter((item) => item.id in arranged).map((item) => [item.id, item.revision]),
        ],
        expected: [arranged, before.items.map((item) => [item.id, item.revision])],
      })
      const renderedPosition = await f.page.locator(card).evaluate((element) => ({
        x: Number.parseFloat((element as HTMLElement).style.left),
        y: Number.parseFloat((element as HTMLElement).style.top),
      }))
      const mapColor = await f.page.locator(card).evaluate((element) => getComputedStyle(element).backgroundColor)
      assert({
        given: 'the first render after creation',
        should: 'use the saved group placement immediately and inherit the default blue surface',
        actual: [renderedPosition, await f.page.locator(card).getAttribute('data-color')],
        expected: [{ x: position.x, y: position.y }, 'blue'],
      })

      await f.page.reload()
      await visibleCanvasItem(f.page, card, true)
      assert({
        given: 'a reload while the new project remains selected',
        should: 'restore the identical arrangement instead of recomputing a default grid position',
        actual: (await status()).layout,
        expected: initial.layout,
      })
      await f.page.getByRole('button', { name: 'Close project', exact: true }).click()
      await f.page.getByRole('button', { name: 'Fit', exact: true }).click()
      for (const id of [...Object.keys(arranged), created.id])
        await visibleCanvasItem(f.page, `.sky-workstreams-card[data-workstream="${id}"]`)
      await f.screenshot('created-near-arranged-group.png')

      await f.page.getByText('Timeline', { exact: true }).click()
      const lane = `.sky-workstreams-lane-label[data-workstream="${created.id}"]`
      await f.page.getByRole('button', { name: 'Fit', exact: true }).click()
      await visibleCanvasItem(f.page, lane)
      assert({
        given: 'the same new project in Timeline',
        should: 'retain the Map card’s default blue background',
        actual: await f.page.locator(lane).evaluate((element) => getComputedStyle(element).backgroundColor),
        expected: mapColor,
      })
      await f.page.getByText('Map', { exact: true }).click()
      await visibleCanvasItem(f.page, card)

      // Creating from a filtered, zoomed-out canvas clears filters and brings the new card into view.
      await f.page.evaluate(() => {
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: 18000, y: -12000, zoom: 0.1 }))
      })
      await f.page.reload()
      const search = f.page.getByLabel('Find a project', { exact: true })
      const person = f.page.getByRole('combobox', { name: 'Filter by stakeholder', exact: true })
      await search.fill('pilot scope')
      await person.click()
      await f.page.getByRole('option', { name: 'Jane Doe', exact: true }).click()
      await f.page.getByRole('button', { name: '＋ Add', exact: true }).click()
      await f.intention().fill('Ship a new Atlas milestone over the next few weeks.')
      await f.dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await f.answer(1)
      await f.dialog.getByRole('checkbox', { name: 'Let Sky check in and prepare next steps', exact: true }).uncheck()
      const filteredCreation = f.page.waitForResponse(
        (value) => value.url().endsWith('/workstreams/_api/create') && value.request().method() === 'POST',
      )
      await f.dialog.getByRole('button', { name: 'Start project', exact: true }).click()
      const revealed = (await (await filteredCreation).json()) as WorkstreamRecord
      await f.dialog.waitFor({ state: 'hidden' })
      await f.page.locator('.sky-workstream-detail').waitFor()
      await f.page.waitForFunction(
        (id) => {
          const canvas = document.querySelector('.sky-workstreams-canvas')
          const el = document.querySelector(`.sky-workstreams-card[data-workstream="${id}"]`)
          if (!canvas || !el) return false
          const viewport = canvas.getBoundingClientRect()
          const rect = el.getBoundingClientRect()
          return (
            rect.width >= Math.min(240, viewport.width * 0.7) &&
            rect.left >= viewport.left &&
            rect.right <= viewport.right &&
            rect.top >= viewport.top &&
            rect.bottom <= viewport.bottom
          )
        },
        revealed.id,
        { timeout: 2000 },
      )
      await f.screenshot('created-card-low-zoom-filters.png')
      assert({
        given: 'a new project created through restrictive filters with a far-away, 10% saved camera',
        should: 'clear the filters, bring the complete selected card into view on the map and raise no browser errors',
        actual: [
          await search.inputValue(),
          await person.inputValue(),
          await f.page.locator(`.sky-workstreams-card[data-workstream="${revealed.id}"]`).getAttribute('data-selected'),
          await f.page.locator('.sky-workstream-detail').isVisible(),
          f.errors,
        ],
        expected: ['', '', 'true', true, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'project relationships connect real work through canvas gestures, exact required results, and reviewed Sky proposals',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-relationships-e2e-'))
    const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root, () =>
      NOW.slice(0, 10),
    )
    const umbrella = await store.create(
      { id: 'program', title: 'Research program', outcome: 'Learn what makes the pilot useful.' },
      NOW,
    )
    const provider = await store.create(
      {
        id: 'widget',
        title: 'Widget research',
        outcome: 'Produce an agreed pilot brief.',
        activities: [
          ActivitySchema.parse({ id: 'brief', title: 'Agree the pilot brief', state: 'ready', start: '2025-03-15' }),
        ],
      },
      NOW,
    )
    const source = await store.create(
      {
        id: 'atlas',
        title: 'Atlas pilot',
        outcome: 'Launch a useful pilot.',
        activities: [
          ActivitySchema.parse({ id: 'launch', title: 'Start the pilot', state: 'ready', start: '2025-03-18' }),
        ],
        proposals: [
          {
            id: 'required-brief',
            kind: 'relation',
            title: 'Clarify the brief the pilot needs',
            reason: 'The pilot needs an agreed scope before it can start.',
            relationKind: 'prerequisite',
            targetId: provider.id,
            activityId: 'launch',
            requiredActivityId: 'brief',
          },
        ],
      },
      NOW,
    )
    const unavailable = async (): Promise<never> => {
      throw new Error('The browser fixture has no external executor.')
    }
    const app = createTestHttpApp([path.join(root, 'workstreams'), path.join(root, 'time')], {
      chat: { createSession: unavailable, timeDir: path.join(root, 'time') },
      workstreams: {
        store,
        now: () => NOW,
        today: () => NOW.slice(0, 10),
        setup: unavailable,
        automation: async () => null,
        draft: unavailable,
        run: unavailable,
        planDay: unavailable,
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address.')
    const origin = `http://127.0.0.1:${address.port}`
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1900, height: 1100 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      let layoutWrites = 0
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('request', (request) => {
        if (request.method() === 'PUT' && request.url().endsWith('/layout')) layoutWrites++
      })
      await page.goto(`${origin}/projects`)
      const card = (id: string) => page.locator(`.sky-workstreams-card[data-workstream="${id}"]`)
      await card(source.id).waitFor()
      const originalCamera = await page.locator('.sky-canvas-world').getAttribute('style')
      await page.getByRole('button', { name: 'Fit', exact: true }).click()
      await page.waitForFunction(
        (before) => document.querySelector('.sky-canvas-world')?.getAttribute('style') !== before,
        originalCamera,
      )
      const camera = () => page.locator('.sky-canvas-world').getAttribute('style')
      const beforeCamera = await camera()
      await card(source.id).hover()
      const from = await center(
        page.getByRole('button', { name: 'Relate Atlas pilot to another project', exact: true }),
      )
      const to = await center(card(provider.id))
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 8 })
      await page.mouse.up()
      await page.getByRole('dialog', { name: 'Relate projects', exact: true }).waitFor()
      assert({
        given: 'a connector dragged between projects',
        should: 'open a relationship editor without moving, selecting, or mutating the work',
        actual: [layoutWrites, await camera(), page.url(), (await store.get(source.id))!.revision],
        expected: [0, beforeCamera, `${origin}/projects`, source.revision],
      })
      await choose(page, 'Relationship', 'Contributes to')
      await page
        .getByRole('textbox', { name: 'Why this matters', exact: true })
        .fill('The pilot validates the research findings.')
      await page.getByRole('button', { name: 'Add relationship', exact: true }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert({
        given: 'saving a contribution',
        should: 'preserve its direction and explanation',
        actual: (await store.get(source.id))!.relations,
        expected: [
          { targetId: provider.id, kind: 'contributes', reason: 'The pilot validates the research findings.' },
        ],
      })
      await clickEdge(page, /Inspect relationship: Atlas pilot contributes to Widget research/)
      await page.getByRole('dialog', { name: 'Relationship', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Remove relationship', exact: true }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert({
        given: 'removing an inspected line',
        should: 'remove only that relationship',
        actual: [(await store.get(source.id))!.relations, (await store.get(provider.id))!.revision],
        expected: [[], provider.revision],
      })

      await card(source.id).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Relate to…', exact: true }).click()
      await choose(page, 'Relationship', 'Needs a result from')
      await choose(page, 'Other project', provider.title)
      await choose(page, 'Which activity is waiting?', 'Start the pilot')
      await choose(page, 'Which activity provides the result?', 'Agree the pilot brief')
      await page
        .getByRole('textbox', { name: 'What result is needed?', exact: true })
        .fill('A brief accepted by the pilot team.')
      await page.getByRole('button', { name: 'Add relationship', exact: true }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert({
        given: 'an activity needing a specific result from other work',
        should: 'save an exact activity prerequisite without adding a generic relationship',
        actual: [(await store.get(source.id))!.activities[0]!.requires, (await store.get(source.id))!.relations],
        expected: [
          [{ workstreamId: provider.id, activityId: 'brief', result: 'A brief accepted by the pilot team.' }],
          [],
        ],
      })

      const phone = await browser.newPage({ viewport: { width: 430, height: 900 }, isMobile: true, hasTouch: true })
      phone.setDefaultTimeout(10000)
      phone.on('pageerror', (error) => errors.push(error.message))
      await phone.goto(`${origin}/projects`)
      await phone.locator(`.sky-workstreams-card[data-workstream="${source.id}"]`).waitFor()
      await phone.getByRole('button', { name: `Project menu for ${source.title}`, exact: true }).click()
      await phone.getByRole('button', { name: 'Relate to…', exact: true }).click()
      await phone.getByRole('dialog', { name: 'Relate projects', exact: true }).waitFor()
      assert({
        given: 'touching the project menu on a phone',
        should: 'open the relationship editor as a bottom sheet',
        actual: await phone.locator('.mantine-Drawer-content').count(),
        expected: 1,
      })
      await choose(phone, 'Relationship', 'Part of')
      await choose(phone, 'Other project', umbrella.title)
      await phone.getByRole('button', { name: 'Add relationship', exact: true }).click()
      await phone.getByRole('dialog').waitFor({ state: 'hidden' })
      assert({
        given: 'choosing a larger project on mobile',
        should: 'save the parent without losing the exact prerequisite',
        actual: [(await store.get(source.id))!.parentId, (await store.get(source.id))!.activities[0]!.requires.length],
        expected: [umbrella.id, 1],
      })
      await phone.close()

      // An open project is a dialog over the map, so its Sky suggestion is reviewed from inside the project.
      await page.goto(`${origin}/projects/${source.id}`)
      await page.locator('.sky-workstream-detail').waitFor()
      const suggestedLine = page.getByRole('button', {
        name: /Review Sky suggestion: Atlas pilot needs a result from Widget research/,
      })
      await suggestedLine.waitFor({ state: 'attached' })
      await page.getByRole('button', { name: 'Review relationship', exact: true }).click()
      const review = page.getByRole('dialog', { name: 'Review relationship', exact: true })
      await review.waitFor()
      assert({
        given: 'a typed Sky suggestion, drawn on the map under its open project and reviewed from the project',
        should: 'retain its exact activities while requiring an explicit missing result before Apply',
        actual: [
          await suggestedLine.count(),
          await page.getByRole('combobox', { name: 'Relationship', exact: true }).inputValue(),
          await page.getByRole('combobox', { name: 'Which activity is waiting?', exact: true }).inputValue(),
          await page.getByRole('combobox', { name: 'Which activity provides the result?', exact: true }).inputValue(),
          await page.getByRole('textbox', { name: 'What result is needed?', exact: true }).inputValue(),
          await page.getByRole('button', { name: 'Apply relationship', exact: true }).isDisabled(),
        ],
        expected: [1, 'Needs a result from', 'Start the pilot', 'Agree the pilot brief', '', true],
      })
      await page
        .getByRole('textbox', { name: 'What result is needed?', exact: true })
        .fill('A brief accepted by the pilot team and research lead.')
      await page.getByRole('button', { name: 'Apply relationship', exact: true }).click()
      await review.waitFor({ state: 'hidden' })
      const accepted = (await store.get(source.id))!
      assert({
        given: 'applying an edited Sky relationship proposal',
        should: 'atomically save the reviewed relationship and remove its proposal, retaining other work',
        actual: [
          accepted.relations,
          accepted.proposals,
          accepted.parentId,
          accepted.activities[0]!.requires,
          layoutWrites,
          errors,
        ],
        expected: [
          [],
          [],
          umbrella.id,
          [
            {
              workstreamId: provider.id,
              activityId: 'brief',
              result: 'A brief accepted by the pilot team and research lead.',
            },
          ],
          0,
          [],
        ],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
    }
  },
)
