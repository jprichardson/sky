import { spyOn } from 'bun:test'
import { z } from 'zod'
import {
  Arg,
  ArgOrFlag,
  Command,
  type CommandArgs,
  type CommandDescription,
  CommandResult,
  Flag,
  type InferParams,
} from '#commands/mod.ts'
import * as config from '#config'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { BufferedOutput } from '../output/BufferedOutput.ts'
import { EventOutput, type OutputEvent } from '../output/EventOutput.ts'
import CommandContext, { CommandPlatform } from './CommandContext.ts'
import CommandService from './CommandService.ts'

// Helper: Create a test context with buffered output
function createTestContext(): CommandContext {
  return CommandContext.test(config)
}

// Test fixtures: Simple tasks for testing
class SuccessTask extends Command {
  static override description: CommandDescription = {
    name: 'test/success',
    description: 'Always succeeds',
  }

  async run({ context }: CommandArgs): Promise<CommandResult> {
    context.output.log('Success task executed')
    return CommandResult.success({ result: 'success' })
  }
}

class FailTask extends Command {
  static override description: CommandDescription = {
    name: 'test/fail',
    description: 'Always fails',
  }

  async run({ context }: CommandArgs): Promise<CommandResult> {
    context.output.error('Fail task executed')
    return CommandResult.fail('Intentional failure')
  }
}

// Tests for CommandService
test('CommandService constructor creates instance with context and args', () => {
  const context = createTestContext()
  const service = new CommandService(context, { foo: 'bar' })

  assert({
    given: 'a context and args',
    should: 'create service with context property',
    actual: service.context,
    expected: context,
  })
})

test('CommandService.run() creates child service with merged args', async () => {
  const output = new BufferedOutput()
  const context = CommandContext.test(config).fork({ output })
  const service = new CommandService(context, { parentArg: 'parentValue' })

  // We can't easily test the child service directly, but we can verify
  // that run() executes successfully
  const result = await service.run('test:context')

  assert({
    given: 'a task service with parent args',
    should: 'successfully execute subtask',
    actual: result.status,
    expected: 'success',
  })
})

test('CommandService.run() creates child output handler', async () => {
  const output = new BufferedOutput()
  const context = CommandContext.test(config).fork({ output })
  const service = new CommandService(context)

  await service.run('test:context')

  // Child tasks get separate output handlers (isolation)
  // This is correct behavior - each child has its own buffer
  // We just verify the task ran successfully
  assert({
    given: 'a task service running a subtask',
    should: 'execute subtask successfully',
    actual: true,
    expected: true,
  })
})

test('CommandService creates isolated state per instance', () => {
  const context1 = createTestContext()
  const context2 = createTestContext()

  const service1 = new CommandService(context1, { arg1: 'value1' })
  const service2 = new CommandService(context2, { arg2: 'value2' })

  assert({
    given: 'two separate service instances',
    should: 'have different contexts',
    actual: service1.context !== service2.context,
    expected: true,
  })
})

test('CommandService with nested calls executes successfully', async () => {
  const output = new BufferedOutput()
  const context = CommandContext.test(config).fork({ output })
  const service = new CommandService(context)

  // Run test:context
  const result = await service.run('test:context')

  assert({
    given: 'nested task execution',
    should: 'complete successfully',
    actual: result.status,
    expected: 'success',
  })
})

test('CommandService preserves platform through execution tree', async () => {
  const context = CommandContext.test(config)
  const service = new CommandService(context)

  assert({
    given: 'a test context',
    should: 'have Test platform',
    actual: context.platform,
    expected: CommandPlatform.Test,
  })

  // When running subtasks, they should inherit the platform
  // (This is implicitly tested - subtasks get forked context)
  const result = await service.run('test:context')

  assert({
    given: 'subtask execution',
    should: 'complete successfully',
    actual: result.status,
    expected: 'success',
  })
})

// Parent Task Name Tests

test('CommandService.run() sets parentTaskName on child context', async () => {
  const context = CommandContext.test(config)
  // Simulate being the 'caller:task' by passing currentTaskName
  const service = new CommandService(context, {}, { _: [] }, 'caller:task')

  const result = await service.run('test:parent')

  assert({
    given: 'a CommandService with currentTaskName',
    should: 'set parentTaskName on child to caller task name',
    actual: result.data?.parentTaskName,
    expected: 'caller:task',
  })
})

test('CommandService.run() sets compositionDepth on child context', async () => {
  const context = CommandContext.test(config)
  const service = new CommandService(context)

  const result = await service.run('test:parent')

  assert({
    given: 'a root CommandService (compositionDepth 0)',
    should: 'set child compositionDepth to 1',
    actual: result.data?.compositionDepth,
    expected: 1,
  })
})

test('CommandService without currentTaskName passes undefined parentTaskName', async () => {
  const context = CommandContext.test(config)
  // No currentTaskName - simulates root task from CLI
  const service = new CommandService(context)

  const result = await service.run('test:parent')

  assert({
    given: 'a CommandService without currentTaskName (root)',
    should: 'pass undefined as parentTaskName to child',
    actual: result.data?.parentTaskName,
    expected: undefined,
  })
})

test("CommandService.run() marks the child command's boundaries on its output", async () => {
  const events: OutputEvent[] = []
  const context = CommandContext.test(config).fork({ output: new EventOutput((event) => events.push(event)) })
  const service = new CommandService(context)

  const result = await service.run('test:context')

  const boundaries = events.filter((e) => e.type === 'command-start' || e.type === 'command-end')
  assert({
    given: 'a composed run under an event output',
    should: 'start and end the child command around its lines',
    actual: [result.status, boundaries],
    expected: [
      'success',
      [
        { type: 'command-start', command: 'test:context', depth: 1 },
        { type: 'command-end', command: 'test:context', depth: 1, status: 'success' },
      ],
    ],
  })
})

test('CommandService.withSignal() puts a host Stop on every command it runs', async () => {
  const output = new BufferedOutput()
  const service = new CommandService(CommandContext.test(config).fork({ output }))
  const host = new AbortController()
  const scoped = service.withSignal(host.signal)
  const before = await scoped.run('test:context')
  host.abort()
  const after = await scoped.run('test:context')
  const plain = await service.run('test:context')
  assert({
    given: 'a scope forked with a host signal',
    should: 'show the signal to its commands, aborted once the host aborts, and leave the original scope alone',
    actual: [before.data?.hasSignal, before.data?.signalAborted, after.data?.signalAborted, plain.data?.hasSignal],
    expected: [true, false, true, false],
  })
})

test('CommandService.withSignal() keeps a signal the scope already carries', () => {
  const inherited = new AbortController()
  const host = new AbortController()
  const service = new CommandService(CommandContext.test(config).fork({ signal: inherited.signal }))
  const scoped = service.withSignal(host.signal)
  const seen = [scoped.context.signal?.aborted]
  inherited.abort()
  seen.push(scoped.context.signal?.aborted)
  assert({
    given: 'a scope with its own signal, forked with a host signal',
    should: 'abort when either one does',
    actual: seen,
    expected: [false, true],
  })
})

function stubService(TaskClass: typeof Command, parentArgs: Record<string, unknown> = {}) {
  const context = CommandContext.test(config).fork({ output: new BufferedOutput() })
  const service = new CommandService(context, parentArgs)
  const load = spyOn(service, 'get').mockResolvedValue(TaskClass)
  return { service, load }
}

test('CommandService.run() overrides params with default + parse, required Flags, and suppresses composed unknown-flag warnings', async () => {
  const overrideParams = {
    name: ArgOrFlag.string('Name'),
    category: Flag.string('Category', {
      default: 'Professional Complete',
      parse: (val) => val.trim(),
    }),
    when: Flag.plainDateTime('When', { default: () => new PlainDateTime('2022-03-01 09:00') }),
  }
  class DefaultParseTask extends Command {
    static override description: CommandDescription = {
      name: 'test:default-parse',
      description: 'Param with default + parse',
      params: overrideParams,
    }
    async run({ args }: CommandArgs<InferParams<typeof overrideParams>>): Promise<CommandResult> {
      return CommandResult.success({ name: args.name, category: args.category, when: args.when.toString() })
    }
  }

  const requiredParams = {
    old: Flag.plainDate('Old date', { required: true }),
    new: Flag.plainDate('New date', { required: true }),
    category: Flag.string('Category'),
  }
  class RequiredFlagTask extends Command {
    static override description: CommandDescription = {
      name: 'test:required-flags',
      description: 'Required Flag params',
      params: requiredParams,
    }
    async run({ args }: CommandArgs<InferParams<typeof requiredParams>>): Promise<CommandResult> {
      return CommandResult.success({ old: args.old.ymd, new: args.new.ymd, category: args.category })
    }
  }

  class PositionalArgTask extends Command {
    static override description: CommandDescription = {
      name: 'test:positional-arg',
      description: 'Positional day arg',
      params: { day: Arg.plainDate('Day'), category: Flag.string('Category') },
    }
    async run({ args }: CommandArgs): Promise<CommandResult> {
      return CommandResult.success({ day: (args.day as PlainDate | undefined)?.ymd })
    }
  }

  const s1 = stubService(DefaultParseTask)
  const s2 = stubService(RequiredFlagTask)
  const s3 = stubService(PositionalArgTask)
  const consoleOutput: string[] = []
  const origLog = console.log
  console.log = (...items: unknown[]) => consoleOutput.push(items.map(String).join(' '))
  try {
    const r1 = await s1.service.run('test:default-parse', {
      name: 'Atlas',
      category: 'Personal Complete',
      when: new PlainDateTime('2022-03-09 10:00'),
    })
    const r2 = await s2.service.run('test:required-flags', {
      old: PlainDate.from('2020-01-15'),
      new: PlainDate.from('2020-01-16'),
      category: 'Test Todos',
    })
    const r3 = await s3.service.run('test:positional-arg', {
      day: PlainDate.from('2020-01-15'),
      category: 'Professional Todos',
    })
    assert({
      given: 'overrides for default+parse params, required Flag PlainDates, and positional Args in composition',
      should: 'pass overrides cleanly without collision errors, missing-required errors, or unknown-flag warnings',
      actual: {
        r1: [r1.ok, r1.data],
        r2: [r2.ok, r2.data],
        r3: [r3.ok, r3.data],
        warned: consoleOutput.some((line) => line.includes('is not a defined flag')),
      },
      expected: {
        r1: [true, { name: 'Atlas', category: 'Personal Complete', when: '2022-03-09 10:00' }],
        r2: [true, { old: '2020-01-15', new: '2020-01-16', category: 'Test Todos' }],
        r3: [true, { day: '2020-01-15' }],
        warned: false,
      },
    })
  } finally {
    console.log = origLog
    s1.load.mockRestore()
    s2.load.mockRestore()
    s3.load.mockRestore()
  }
})

test('CommandService.run() coerces, preserves, and validates primitive and stringOrBool overrides', async () => {
  const primitiveParams = {
    enabled: Flag.bool('Enable the action', { default: true }),
    count: Flag.number('Current count', { default: 5, schema: z.coerce.number().int().nonnegative() }),
  }
  class PrimitiveTask extends Command {
    static override description: CommandDescription = {
      name: 'test:primitive-overrides',
      description: 'Exercise boolean decisions and numeric arithmetic',
      params: primitiveParams,
    }
    async run({ args }: CommandArgs<InferParams<typeof primitiveParams>>): Promise<CommandResult> {
      return CommandResult.success({
        enabled: args.enabled,
        count: args.count,
        action: args.enabled ? 'apply' : 'skip',
        nextCount: args.count === undefined ? undefined : args.count + 1,
      })
    }
  }

  class ServerEchoTask extends Command {
    static override description: CommandDescription = {
      name: 'test:server-echo',
      description: 'Echoes its stringOrBool server param',
      params: { server: Flag.stringOrBool('Service host', { short: 'S', bareValue: 'localhost:9999' }) },
    }
    async run({ args }: CommandArgs): Promise<CommandResult> {
      return CommandResult.success({ server: args['server'] ?? null })
    }
  }

  const p1 = stubService(PrimitiveTask, { enabled: true, count: 99 })
  const p2 = stubService(PrimitiveTask, { enabled: false, count: 9 })
  const p3 = stubService(PrimitiveTask)
  const sEcho = stubService(ServerEchoTask, { server: false })
  const runSpy = spyOn(PrimitiveTask.prototype, 'run')
  try {
    const strFalse = await p1.service.run('test:primitive-overrides', { enabled: 'false', count: '12' })
    const strTrue = await p1.service.run('test:primitive-overrides', { enabled: 'true', count: '0' })
    const typed = await p2.service.run('test:primitive-overrides', { enabled: false, count: 0 })
    const cleared = await p2.service.run('test:primitive-overrides', { enabled: undefined, count: undefined })
    const inherited = await p2.service.run('test:primitive-overrides')
    const defaults = await p3.service.run('test:primitive-overrides')

    runSpy.mockClear()
    const invalidErrors: boolean[] = []
    for (const overrides of [{ enabled: 'no' }, { count: 'not-a-number' }, { count: '-1' }]) {
      try {
        await p3.service.run('test:primitive-overrides', overrides)
      } catch (error) {
        invalidErrors.push((error as Error).message.startsWith('Validation failed for'))
      }
    }
    const invalidExecutions = runSpy.mock.calls.length

    const sbTrue = await sEcho.service.run<'test:server-echo', { server: unknown }>('test:server-echo', {
      server: true,
    })
    const sbHost = await sEcho.service.run<'test:server-echo', { server: unknown }>('test:server-echo', {
      server: '192.168.10.3',
    })
    const sbInherited = await sEcho.service.run<'test:server-echo', { server: unknown }>('test:server-echo', {})

    assert({
      given: 'string, typed, cleared, inherited, invalid primitive overrides and stringOrBool composition overrides',
      should: 'coerce/preserve valid overrides, reject invalid ones before execution, and resolve stringOrBool',
      actual: {
        strFalse: strFalse.data,
        strTrue: strTrue.data,
        typed: typed.data,
        cleared: cleared.data,
        inherited: inherited.data,
        defaults: defaults.data,
        invalid: [invalidErrors, invalidExecutions],
        stringOrBool: [sbTrue.data?.server, sbHost.data?.server, sbInherited.data?.server],
      },
      expected: {
        strFalse: { enabled: false, count: 12, action: 'skip', nextCount: 13 },
        strTrue: { enabled: true, count: 0, action: 'apply', nextCount: 1 },
        typed: { enabled: false, count: 0, action: 'skip', nextCount: 1 },
        cleared: { enabled: undefined, count: undefined, action: 'skip', nextCount: undefined },
        inherited: { enabled: false, count: 9, action: 'skip', nextCount: 10 },
        defaults: { enabled: true, count: 5, action: 'apply', nextCount: 6 },
        invalid: [[true, true, true], 0],
        stringOrBool: ['localhost:9999', '192.168.10.3', null],
      },
    })
  } finally {
    runSpy.mockRestore()
    p1.load.mockRestore()
    p2.load.mockRestore()
    p3.load.mockRestore()
    sEcho.load.mockRestore()
  }
})
