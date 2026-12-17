import { homedir } from 'node:os'
import * as path from 'node:path'
import { agentRoots, DIR_BASE, DIR_SKY_LOCAL, DIR_USER_DATA, SKY_CONFIG_PATH } from '#config'
import { assert, test } from '#test'

test('A single agent key selects matching folders under the three storage roots', () => {
  const local = path.join(homedir(), '.sky')
  assert({
    given: 'a configured notebook and a local installation',
    should: 'keep the config path stable and derive every agent folder from its own root',
    actual: [DIR_SKY_LOCAL, SKY_CONFIG_PATH, agentRoots('atlas')],
    expected: [
      local,
      path.join(local, 'config.jsonc'),
      {
        DIR_BASE: path.join(DIR_BASE, 'agents', 'atlas'),
        DIR_USER_DATA: path.join(DIR_USER_DATA, 'agents', 'atlas'),
        DIR_SKY_LOCAL: path.join(local, 'agents', 'atlas'),
      },
    ],
  })
})

test('An agent key must name a single visible directory', () => {
  const invalid = ['', ' ', '.', '..', '.hidden', '/atlas', 'atlas/other', '..\\other', 'bad\0key']
  assert({
    given: 'empty names, hidden directories and paths that escape the agent directory',
    should: 'reject each key before resolving any paths',
    actual: invalid.filter((key) => {
      try {
        agentRoots(key)
        return true
      } catch {
        return false
      }
    }),
    expected: [],
  })
})
