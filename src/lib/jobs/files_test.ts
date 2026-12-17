import * as path from 'node:path'
import { DIR_BASE, DIR_SKY_LOCAL, DIR_STATE, DIR_USER_DATA } from '#config'
import { assert, test } from '#test'
import { localLockPath } from './files.ts'

test('Process locks follow the installation while the records stay portable', async () => {
  const keys = [path.join(DIR_BASE, 'time', 'write.lock'), path.join(DIR_STATE, 'write.lock')]
  const locks = await Promise.all(keys.map(localLockPath))
  const local = path.join(DIR_SKY_LOCAL, 'upgrades', 'admission')
  const adjacent = path.join(DIR_USER_DATA + '-archive', 'write.lock')
  assert({
    given: 'two portable records with the same lock name and explicit local and unrelated paths',
    should: 'map each portable key to a distinct, stable local path and keep other paths unchanged',
    actual: [
      locks.every((lock) => path.dirname(lock) === path.join(DIR_SKY_LOCAL, 'locks')),
      new Set(locks).size,
      await Promise.all(keys.map(localLockPath)),
      await Promise.all(locks.map(localLockPath)),
      await localLockPath(local),
      await localLockPath(adjacent),
    ],
    expected: [true, 2, locks, locks, local, adjacent],
  })
})
