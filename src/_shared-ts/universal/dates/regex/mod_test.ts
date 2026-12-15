import { assert, test } from '#test'
import { REGEX_DD_SUBSTR, REGEX_MMDD_SUBSTR, REGEX_YMD_EXACT, REGEX_YMD_SUBSTR } from './mod.ts'

test('date regexes extract expected capture groups', () => {
  const cases: Array<[string, RegExp, Record<string, Record<string, string> | undefined>]> = [
    [
      'REGEX_DD_SUBSTR',
      REGEX_DD_SUBSTR,
      {
        '05': { day: '05' },
        '2022-03-07/': { day: '07' },
        '2022-03-32': { day: '03' },
        '34': undefined,
        '# **2022-03-07 - Mon **\n': { day: '07' },
      },
    ],
    [
      'REGEX_MMDD_SUBSTR',
      REGEX_MMDD_SUBSTR,
      {
        '2023-10-05': { month: '10', day: '05' },
        '2022-03-07': { month: '03', day: '07' },
        '2022-03-32': undefined,
        '# **2022-03-07 - Mon **\n': { month: '03', day: '07' },
        '# **03-07 - Mon **\n': { month: '03', day: '07' },
        '03-07': { month: '03', day: '07' },
      },
    ],
    [
      'REGEX_YMD_EXACT',
      REGEX_YMD_EXACT,
      {
        '2022-03-07': { year: '2022', month: '03', day: '07' },
        '2022-03-32': undefined,
        '2022-3-12': undefined,
        '2022-13-12': undefined,
        '# **2022-03-07 - Mon **\n': undefined,
      },
    ],
    [
      'REGEX_YMD_SUBSTR',
      REGEX_YMD_SUBSTR,
      {
        '2023-10-05': { year: '2023', month: '10', day: '05' },
        '2022-03-07': { year: '2022', month: '03', day: '07' },
        '2022-03-32': undefined,
        '# **2022-03-07 - Mon **\n': { year: '2022', month: '03', day: '07' },
      },
    ],
  ]

  for (const [name, regex, fixtures] of cases) {
    for (const [inputStr, expected] of Object.entries(fixtures)) {
      const groups = inputStr.match(regex)?.groups
      assert({
        given: `${name} on "${inputStr}"`,
        should: 'match expected groups',
        actual: groups ? { ...groups } : undefined,
        expected,
      })
    }
  }
})
