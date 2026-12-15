import mri from 'mri'
import transformTypedParamsArgs from '#commands/lib/transformTypedParamsArgs/mod.ts'
import type { CommandTypesRegistry } from '#commands/mod.ts'
import { startArgs } from '#service/handler/import/startArgs.ts'
import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import JournalNewTask from './new.ts'

const WHEN = new PlainDateTime('2031-03-16 08:00')

test('journal:new CLI audio validation requires explicit --types while web import defers via split=auto', async () => {
  const rawArgs = mri(['journal:new', '--when', WHEN.toString(), '--from-audio', '/tmp/mock-recording.m4a'])
  const args = await transformTypedParamsArgs(JournalNewTask.description.params!, rawArgs)
  const validate = JournalNewTask.description.postProcess![0]
  const webStart = startArgs(
    { source: 'audio', runKey: null, suggestedWhen: WHEN.toString() },
    { kind: 'journal', when: WHEN.toString(), journalType: null, category: 'Personal', fresh: false },
    '/tmp/mock-recording.m4a',
  )

  assert({
    given: 'CLI --from-audio without --types vs explicit --types and web import startArgs',
    should: 'reject missing CLI --types despite the Mood default, accept explicit --types, and wire web split=auto',
    actual: [
      args.types,
      validate(args, rawArgs, JournalNewTask.description),
      validate(args, { ...rawArgs, types: 'Reflection' }, JournalNewTask.description),
      webStart.command,
      webStart.args.split,
      webStart.args.fromAudio,
    ],
    expected: [
      ['Mood'],
      '--from-audio requires --types to be specified (e.g. --types "Reflection")',
      undefined,
      'journal:new',
      'auto',
      '/tmp/mock-recording.m4a',
    ],
  })
})

function _verifyJournalTypes() {
  type Input = Partial<CommandTypesRegistry['journal:new']['paramsIn']>
  type Resolved = Parameters<JournalNewTask['run']>[0]['args']
  const _allowed: Input[] = [{}, { types: 'Mood, Health' }, { types: ['Mood', 'Health'] }]
  const _names: Resolved['types'] = ['Mood']
  // @ts-expect-error handlers receive arrays, never the accepted string input
  const _raw: Resolved['types'] = 'Mood'
  // @ts-expect-error the default guarantees a resolved array
  const _missing: Resolved['types'] = undefined
  // @ts-expect-error journal input arrays contain only strings
  const _invalid: Input = { types: [12] }
}
