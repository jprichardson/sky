import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { Arg, ArgOrFlag, Flag, type InferParams, type InferParamsInput } from './params.ts'

test('Param builders attach expected kinds, jsonTypes, and Zod coercion/date schemas', () => {
  const num = Flag.number('Count')
  const pdt = Flag.plainDateTime('When')
  const zdt = Flag.zonedDateTime('Event')
  const existingPdt = PlainDateTime.fromString('2026-01-15 10:30')
  const existingZdt = new ZonedDateTime('2026-01-15 10:30', 'America/New_York')

  const pdtFromStr = pdt.schema?.safeParse('2026-01-15 10:30')
  const pdtFromObj = pdt.schema?.safeParse(existingPdt)
  const zdtFromStr = zdt.schema?.safeParse('2026-01-15 10:30,America/New_York')
  const zdtFromObj = zdt.schema?.safeParse(existingZdt)

  assert({
    given: 'primitive and date parameter schemas',
    should: 'coerce numeric strings, parse date strings, pass through date instances, and map tool jsonTypes',
    actual: {
      kinds: [Flag.string('S').kind, Arg.string('A').kind, ArgOrFlag.string('AF').kind],
      jsonTypes: [Flag.bool('B').jsonType, pdt.jsonType, zdt.jsonType],
      numberCoercion: [num.schema?.safeParse(42).data, num.schema?.safeParse('123').data],
      pdtFromStr: pdtFromStr?.success ? pdtFromStr.data instanceof PlainDateTime : false,
      pdtIdentity: pdtFromObj?.success ? pdtFromObj.data === existingPdt : false,
      zdtFromStr: zdtFromStr?.success ? zdtFromStr.data instanceof ZonedDateTime : false,
      zdtIdentity: zdtFromObj?.success ? zdtFromObj.data === existingZdt : false,
    },
    expected: {
      kinds: ['flag', 'arg', 'arg-or-flag'],
      jsonTypes: ['boolean', 'string', 'string'],
      numberCoercion: [42, 123],
      pdtFromStr: true,
      pdtIdentity: true,
      zdtFromStr: true,
      zdtIdentity: true,
    },
  })
})

test('Flag.stringOrBool resolves presence signals through bareValue and requires bareValue at definition', () => {
  const param = Flag.stringOrBool('Server host', { short: 'S', bareValue: 'localhost:9999' })
  let missingBareValueThrew = false
  try {
    // @ts-expect-error bareValue is mandatory
    Flag.stringOrBool('Server host', {})
  } catch {
    missingBareValueThrew = true
  }

  assert({
    given: 'booleans, string booleans, host strings, numbers, and missing bareValue',
    should: 'resolve true to bareValue, false to undefined, stringify values, and throw without bareValue',
    actual: [
      param.schema?.parse(true),
      param.schema?.parse('true'),
      param.schema?.parse(false),
      param.schema?.parse('false'),
      param.schema?.parse('192.168.10.3'),
      param.schema?.parse(9999),
      missingBareValueThrew,
    ],
    expected: ['localhost:9999', 'localhost:9999', undefined, undefined, '192.168.10.3', '9999', true],
  })
})

test('Flag.bool accepts only canonical boolean spellings', () => {
  const param = Flag.bool('Toggle', { default: false })
  let nonCanonicalThrew = false
  try {
    param.schema?.parse('yes')
  } catch {
    nonCanonicalThrew = true
  }

  assert({
    given: "true, 'true', 'false', and a non-canonical string 'yes'",
    should: 'parse canonical spellings and reject non-canonical strings instead of truthifying',
    actual: [param.schema?.parse(true), param.schema?.parse('true'), param.schema?.parse('false'), nonCanonicalThrew],
    expected: [true, true, false, true],
  })
})

// Compile-time type checks (verified by dev:typecheck).
function _verifyStringArrayTypes() {
  const params = {
    defaulted: Flag.stringArray('Defaulted list', { default: () => ['Mood'] }),
    optional: Flag.stringArray('Optional list'),
    required: Flag.stringArray('Required list', { required: true }),
  }
  type Resolved = InferParams<typeof params>
  type Input = InferParamsInput<typeof params>

  const _arrays: Resolved = { defaulted: ['Mood'], optional: undefined, required: ['Health'] }
  const _overrides: Partial<Input>[] = [{}, { defaulted: 'Mood, Health' }, { defaulted: ['Mood', 'Health'] }]

  // @ts-expect-error resolved list parameters cannot be strings
  const _unresolved: Resolved['defaulted'] = 'Mood'
  // @ts-expect-error a defaulted list is guaranteed inside the handler
  const _absent: Resolved['defaulted'] = undefined
  // @ts-expect-error required list parameters cannot be undefined
  const _missing: Resolved['required'] = undefined
  // @ts-expect-error inputs must be strings or string arrays
  const _invalidInput: Input['defaulted'] = 123
  // @ts-expect-error array elements must be strings
  const _invalidElement: Input['defaulted'] = ['Mood', 123]
  // @ts-expect-error defaults use the resolved array type
  Flag.stringArray('Types', { default: 'Mood' })
  // @ts-expect-error parse hooks must produce arrays
  Flag.stringArray('Types', { parse: (value) => value })
}
