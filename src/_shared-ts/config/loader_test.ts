import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { parse } from 'jsonc-parser'
import { assert, test } from '#test'
import { loadSkyConfig } from './loader.ts'
import { setConfigValue } from './write.ts'

test('agent mode requires a display identity and is independent of headless operation', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-agent-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const load = async (data: unknown) => {
      await writeFile(file, JSON.stringify(data))
      return loadSkyConfig(file).agent
    }
    const identity = { name: 'Atlas', role: 'Research' }
    assert({
      given: 'a personal server, an incomplete identity, and agents with and without a desktop',
      should: 'expose only the configured name and role on agent installations',
      actual: [
        await load({ headless: true }),
        await load({ agent: { name: 'Atlas', role: '  ' } }),
        await load({ agent: { ...identity, extra: 'local' } }),
        await load({ headless: true, agent: identity }),
      ],
      expected: [undefined, undefined, identity, identity],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('headless setup defaults to a calendar day with portable startup tasks', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-calendar-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const personal = loadSkyConfig(file)
    await writeFile(file, JSON.stringify({ headless: true, timezone: 'Pacific/Auckland', userDataDir: dir }))
    const agent = loadSkyConfig(file)
    await writeFile(file, JSON.stringify({ headless: true, commands: { day: { start: ['custom:start'] } } }))
    const custom = loadSkyConfig(file)
    assert({
      given: 'a headless notebook with and without a timezone and an explicit custom startup command',
      should: 'keep headless mode opt-in, default to the system zone, skip desktop opens and preserve overrides',
      actual: [
        Boolean(personal.headless),
        agent.headless,
        agent.timezone,
        agent.openSavedIn,
        agent.commands.day.start,
        custom.timezone,
        custom.commands.day.start,
      ],
      expected: [false, true, 'Pacific/Auckland', 'none', ['day:sr:update'], undefined, ['custom:start']],
    })
    await writeFile(file, JSON.stringify({ headless: true, timezone: 'Invalid/Nowhere' }))
    let message = ''
    try {
      loadSkyConfig(file)
    } catch (error) {
      message = (error as Error).message
    }
    assert({
      given: 'a misspelled timezone',
      should: 'identify the invalid setting instead of silently scheduling in another zone',
      actual: message.includes('timezone') && message.includes('IANA'),
      expected: true,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('calendar classification is opt-in and persists as a boolean without replacing other settings', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-calendar-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const results: unknown[] = [loadSkyConfig(file).calendar?.classifyEvents]
    for (const classifyEvents of [true, false, 'true', 1, null]) {
      await writeFile(file, JSON.stringify({ calendar: { classifyEvents } }))
      results.push(loadSkyConfig(file).calendar?.classifyEvents)
    }
    await writeFile(file, '{\n // Keep my theme.\n "web": { "theme": "dark" }\n}\n')
    setConfigValue(['calendar', 'classifyEvents'], true, file)
    const text = await readFile(file, 'utf8')
    assert({
      given: 'a missing config, boolean and invalid values, then a settings write',
      should: 'only enable for true and preserve the existing config and comments',
      actual: [
        results,
        loadSkyConfig(file).calendar,
        loadSkyConfig(file).web.theme,
        text.includes('// Keep my theme.'),
      ],
      expected: [[false, true, false, false, false, false], { classifyEvents: true }, 'dark', true],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('experimental Outbox is off unless the config explicitly enables the boolean', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-experimental-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const missing = loadSkyConfig(file).experimental.outbox === true
    const results: unknown[] = []
    for (const outbox of [undefined, true, false, 'true', 1, null]) {
      await writeFile(file, JSON.stringify({ experimental: { contextPreflight: true, outbox } }))
      const { experimental } = loadSkyConfig(file)
      results.push({ outbox: experimental.outbox === true, contextPreflight: experimental.contextPreflight })
    }
    assert({
      given: 'no config file, an omitted switch, valid booleans and truthy non-boolean values',
      should: 'enable Outbox only for true and preserve the independent preflight switch',
      actual: [missing, results],
      expected: [
        false,
        [false, true, false, false, false, false].map((outbox) => ({ outbox, contextPreflight: true })),
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('saving the Outbox switch preserves other experimental preferences and JSONC comments', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-experimental-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    await writeFile(file, '{\n  // Keep the other experiment.\n  "experimental": { "contextPreflight": true }\n}\n')
    setConfigValue(['experimental', 'outbox'], true, file)
    const enabled = loadSkyConfig(file).experimental
    setConfigValue(['experimental', 'outbox'], false, file)
    const text = await readFile(file, 'utf8')
    assert({
      given: 'the Outbox preference enabled and then disabled in an existing commented config',
      should: 'retain actual boolean values, the preflight setting and the owner’s comment',
      actual: [
        enabled,
        loadSkyConfig(file).experimental,
        parse(text).experimental,
        text.includes('// Keep the other experiment.'),
      ],
      expected: [
        { outbox: true, contextPreflight: true },
        { outbox: false, contextPreflight: true },
        { contextPreflight: true, outbox: false },
        true,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Google accounts keep the category the file gives them, by lower-case email', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-google-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const missing = loadSkyConfig(file).google
    await writeFile(
      file,
      JSON.stringify({
        google: {
          accountCategories: {
            'Jane.Doe@Example.com': 'Personal',
            'jane@atlas.example': 'Professional',
            'sam@example.com': 'personal',
            'bob@example.com': true,
          },
        },
      }),
    )
    const listed = loadSkyConfig(file).google
    await writeFile(file, JSON.stringify({ google: { accountCategories: ['jane@example.com'] } }))
    const malformed = loadSkyConfig(file).google
    await writeFile(file, '{\n  // Keep my theme.\n  "web": { "theme": "dark" }\n}\n')
    setConfigValue(['google', 'accountCategories', 'jane.doe@example.com'], 'Personal', file)
    const text = await readFile(file, 'utf8')
    assert({
      given:
        'no file, a file listing accounts with valid and invalid values, a list instead of a map, then a page write',
      should:
        'keep only Professional and Personal under lower-case emails, and write the email as one key beside the comments',
      actual: [
        missing,
        listed,
        malformed,
        loadSkyConfig(file).google,
        parse(text).google,
        loadSkyConfig(file).web.theme,
        text.includes('// Keep my theme.'),
      ],
      expected: [
        undefined,
        { accountCategories: { 'jane.doe@example.com': 'Personal', 'jane@atlas.example': 'Professional' } },
        undefined,
        { accountCategories: { 'jane.doe@example.com': 'Personal' } },
        { accountCategories: { 'jane.doe@example.com': 'Personal' } },
        'dark',
        true,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('day review hours default to five and preserve valid numbers including disabled', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-review-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const values: unknown[] = [loadSkyConfig(file).dayReview?.idleHours]
    for (const idleHours of [0, 2.5, 24, -1, 25, '5', null]) {
      await writeFile(file, JSON.stringify({ dayReview: { idleHours } }))
      values.push(loadSkyConfig(file).dayReview?.idleHours)
    }
    assert({
      given: 'missing, disabled, fractional and invalid periods',
      should: 'use numeric settings safely',
      actual: values,
      expected: [5, 0, 2.5, 24, 5, 5, 5, 5],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('day review recovery options default to disabled and validate booleans and integer ranges', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-review-recovery-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const defaults = loadSkyConfig(file).dayReview
    await writeFile(
      file,
      JSON.stringify({
        dayReview: {
          idleHours: 3,
          autoRefreshSummaries: true,
          autoCloseDays: true,
          autoCloseAfterDays: 4,
          meetingExpireDays: 7,
          multiDayCatchUp: true,
        },
      }),
    )
    const enabled = loadSkyConfig(file).dayReview
    await writeFile(
      file,
      JSON.stringify({
        dayReview: {
          autoRefreshSummaries: 'yes',
          autoCloseDays: 1,
          autoCloseAfterDays: 0,
          meetingExpireDays: -1,
          multiDayCatchUp: null,
        },
      }),
    )
    const invalid = loadSkyConfig(file).dayReview
    assert({
      given: 'missing, enabled, and invalid day review recovery settings',
      should: 'default every recovery feature to disabled, accept valid values, and reject invalid ones',
      actual: [defaults, enabled, invalid],
      expected: [
        {
          idleHours: 5,
          autoRefreshSummaries: false,
          autoCloseDays: false,
          autoCloseAfterDays: 2,
          meetingExpireDays: 0,
          multiDayCatchUp: false,
        },
        {
          idleHours: 3,
          autoRefreshSummaries: true,
          autoCloseDays: true,
          autoCloseAfterDays: 4,
          meetingExpireDays: 7,
          multiDayCatchUp: true,
        },
        {
          idleHours: 5,
          autoRefreshSummaries: false,
          autoCloseDays: false,
          autoCloseAfterDays: 2,
          meetingExpireDays: 0,
          multiDayCatchUp: false,
        },
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('reminders rollover and expireDays default cleanly and reject invalid values', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-reminders-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const results: unknown[] = [loadSkyConfig(file).reminders]
    for (const reminders of [
      { autoRollover: false, expireDays: 0 },
      { autoRollover: true, expireDays: 5 },
      { autoRollover: 'no', expireDays: -1 },
      { autoRollover: true, expireDays: 2.5 },
      { autoRollover: true, expireDays: 366 },
    ]) {
      await writeFile(file, JSON.stringify({ reminders }))
      results.push(loadSkyConfig(file).reminders)
    }
    assert({
      given: 'missing, valid, disabled, and invalid reminders settings',
      should: 'apply valid values and fall back to defaults otherwise',
      actual: results,
      expected: [
        { autoRollover: true, expireDays: 3 },
        { autoRollover: false, expireDays: 0 },
        { autoRollover: true, expireDays: 5 },
        { autoRollover: true, expireDays: 3 },
        { autoRollover: true, expireDays: 3 },
        { autoRollover: true, expireDays: 3 },
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('openSavedIn defaults to browser, validates allowed targets, and preserves JSONC comments on write', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-open-saved-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const values: unknown[] = [loadSkyConfig(file).openSavedIn]
    for (const openSavedIn of ['browser', 'code', 'none', 'terminal', 1, null]) {
      await writeFile(file, JSON.stringify({ openSavedIn }))
      values.push(loadSkyConfig(file).openSavedIn)
    }
    await writeFile(file, '{\n  // Keep my editor.\n  "editor": "code"\n}\n')
    setConfigValue(['openSavedIn'], 'none', file)
    const text = await readFile(file, 'utf8')
    assert({
      given: 'missing, valid, and invalid openSavedIn values, then a settings write',
      should: 'default to browser, accept browser/code/none, and keep existing settings and comments',
      actual: [
        values,
        loadSkyConfig(file).openSavedIn,
        loadSkyConfig(file).editor,
        text.includes('// Keep my editor.'),
      ],
      expected: [['browser', 'browser', 'code', 'none', 'browser', 'browser', 'browser'], 'none', 'code', true],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('proofread switches start on, and take only true or false', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-proofread-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const results: unknown[] = [loadSkyConfig(file).proofread]
    for (const proofread of [{ spelling: false, grammar: false }, { grammar: false }, { spelling: 'no', grammar: 0 }]) {
      await writeFile(file, JSON.stringify({ proofread }))
      results.push(loadSkyConfig(file).proofread)
    }
    assert({
      given: 'no setting, both checks off, grammar alone off, and values that are not true or false',
      should: 'start with both on, take each switch on its own, and keep the default for anything else',
      actual: results,
      expected: [
        { spelling: true, grammar: true },
        { spelling: false, grammar: false },
        { spelling: true, grammar: false },
        { spelling: true, grammar: true },
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('podcast host voices default cleanly, validate known names, and preserve JSONC comments on write', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-podcast-config-'))
  const file = path.join(dir, 'config.jsonc')
  try {
    const results: unknown[] = [loadSkyConfig(file).podcast]
    for (const podcast of [
      { voices: { A: 'Kore', B: 'Puck' } },
      { voices: { A: 'Sulafat' } },
      { voices: { A: 'UnknownVoice', B: 123 } },
    ]) {
      await writeFile(file, JSON.stringify({ podcast }))
      results.push(loadSkyConfig(file).podcast)
    }
    await writeFile(file, '{\n  // Keep my theme.\n  "web": { "theme": "dark" }\n}\n')
    setConfigValue(['podcast', 'voices', 'A'], 'Zephyr', file)
    setConfigValue(['podcast', 'voices', 'B'], 'Charon', file)
    const text = await readFile(file, 'utf8')
    assert({
      given: 'missing, valid, partial, and invalid podcast voice settings, then settings writes',
      should: 'resolve valid host voices, fall back to defaults otherwise, and preserve comments',
      actual: [results, loadSkyConfig(file).podcast, loadSkyConfig(file).web.theme, text.includes('// Keep my theme.')],
      expected: [
        [
          { voices: { A: 'Aoede', B: 'Zubenelgenubi' } },
          { voices: { A: 'Kore', B: 'Puck' } },
          { voices: { A: 'Sulafat', B: 'Zubenelgenubi' } },
          { voices: { A: 'Aoede', B: 'Zubenelgenubi' } },
        ],
        { voices: { A: 'Zephyr', B: 'Charon' } },
        'dark',
        true,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
