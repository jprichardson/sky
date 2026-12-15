import * as config from '#config'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { BufferedOutput } from '../output/BufferedOutput.ts'
import { ConsoleOutput } from '../output/ConsoleOutput.ts'
import CommandContext, { CommandPlatform } from './CommandContext.ts'

test('CommandContext factories wire platform, output, env, and defaults', () => {
  const consoleEnv = { TEST: 'value' }
  const consoleCtx = CommandContext.console(config, consoleEnv, 'test:task')
  const testCtx = CommandContext.test(config, { env: { CUSTOM_VAR: 'custom_value' } })
  const serverEnv = { API_KEY: 'secret' }
  const serverCtx = CommandContext.server(config, serverEnv)

  assert({
    given: 'console, test, and server factories',
    should: 'bind the expected platform, output handler, config, env, and default depth/parent',
    actual: {
      console: [
        consoleCtx.platform,
        consoleCtx.output instanceof ConsoleOutput,
        consoleCtx.config === config,
        consoleCtx.env,
        consoleCtx.compositionDepth,
        consoleCtx.parentTaskName,
      ],
      test: [
        testCtx.platform,
        testCtx.output instanceof BufferedOutput,
        testCtx.env.NODE_ENV,
        testCtx.env.CUSTOM_VAR,
        testCtx.compositionDepth,
        testCtx.parentTaskName,
      ],
      server: [serverCtx.platform, serverCtx.output instanceof BufferedOutput, serverCtx.env],
    },
    expected: {
      console: [CommandPlatform.Console, true, true, consoleEnv, 0, undefined],
      test: [CommandPlatform.Test, true, 'test', 'custom_value', 0, undefined],
      server: [CommandPlatform.Server, true, serverEnv],
    },
  })
})

test('CommandContext.console() defers notebookNow computation until accessed and caches it', () => {
  let calls = 0
  const context = CommandContext.console(config, {}, undefined, true, {
    notebookNowProvider: () => {
      calls += 1
      return new ZonedDateTime('2025-03-15 10:30', 'America/New_York')
    },
  })
  const callsBefore = calls
  const first = context.notebookNow.plainDateTime.toString()
  const second = context.notebookNow.plainDateTime.toString()

  assert({
    given: 'a lazy notebookNow provider',
    should: 'not evaluate on construction and cache the first result across accesses',
    actual: [callsBefore, calls, first, second],
    expected: [0, 1, '2025-03-15 10:30', '2025-03-15 10:30'],
  })
})

test('CommandContext time overrides and defaults flow through fork()', () => {
  const defaultCtx = CommandContext.test(config)
  const nbTime = new ZonedDateTime('2025-03-15 10:30', 'America/New_York')
  const sysTime = new ZonedDateTime('2025-03-15 06:30', 'America/New_York')
  const original = CommandContext.test(config, { notebookNow: nbTime, systemNow: sysTime })
  const forked = original.fork({ output: new BufferedOutput() })

  assert({
    given: 'default and mocked times forked into a child context',
    should: 'align default times and preserve separate mocked notebookNow and systemNow across fork',
    actual: [
      defaultCtx.notebookNow.plainDateTime.toString() === defaultCtx.systemNow.plainDateTime.toString(),
      forked.notebookNow.plainDateTime.toString(),
      forked.systemNow.plainDateTime.toString(),
    ],
    expected: [true, '2025-03-15 10:30', '2025-03-15 06:30'],
  })
})

test('CommandContext.fork() creates immutable snapshots and carries composition chain metadata', () => {
  const originalEnv = { ORIGINAL: 'value' }
  const original = CommandContext.console(config, originalEnv)
  const newEnv = { NEW: 'value' }
  const newOutput = new BufferedOutput()
  const overridden = original.fork({ env: newEnv, platform: CommandPlatform.Test, output: newOutput })
  const cloned = original.fork({})

  const root = CommandContext.test(config)
  const taskA = root.fork({ compositionDepth: root.compositionDepth + 1, parentTaskName: undefined })
  const taskB = taskA.fork({ compositionDepth: taskA.compositionDepth + 1, parentTaskName: 'task:a' })
  const taskC = taskB.fork({ compositionDepth: taskB.compositionDepth + 1, parentTaskName: 'task:b' })
  const preserved = taskB.fork({})

  assert({
    given: 'forked contexts with selective overrides, empty overrides, and chained task composition',
    should: 'leave parents untouched while overriding requested fields and inheriting unspecified ones',
    actual: {
      distinctInstances: [overridden !== original, cloned !== original],
      overridden: [overridden.env, overridden.platform, overridden.output === newOutput, overridden.config === config],
      originalUntouched: [original.env, original.platform, original.output !== newOutput],
      clonedPreserved: [
        cloned.platform === original.platform,
        cloned.config === original.config,
        cloned.env === original.env,
        cloned.output === original.output,
      ],
      chain: [
        [root.compositionDepth, root.parentTaskName],
        [taskA.compositionDepth, taskA.parentTaskName],
        [taskB.compositionDepth, taskB.parentTaskName],
        [taskC.compositionDepth, taskC.parentTaskName],
        [preserved.compositionDepth, preserved.parentTaskName],
      ],
    },
    expected: {
      distinctInstances: [true, true],
      overridden: [newEnv, CommandPlatform.Test, true, true],
      originalUntouched: [originalEnv, CommandPlatform.Console, true],
      clonedPreserved: [true, true, true, true],
      chain: [
        [0, undefined],
        [1, undefined],
        [2, 'task:a'],
        [3, 'task:b'],
        [2, 'task:a'],
      ],
    },
  })
})
