import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { beeperNotice } from './notice.ts'

const NOW = Instant.from('2026-12-04T15:00:00Z').epochMilliseconds
const ago = (hours: number) => Instant.fromEpochMilliseconds(NOW - hours * 3_600_000).toString()

test('beeper notice - speaks up once no sync has finished for two hours, with the reason', () => {
  const closed = 'Beeper Desktop is closed, and it did not start when Sky opened it. Open it from Applications.'
  const threeHours = beeperNotice({ nowMs: NOW, failure: closed, lastFinished: ago(3) })
  const threeDays = beeperNotice({ nowMs: NOW, failure: closed, lastFinished: ago(72) })
  assert({
    given:
      'a failing run whose last finished sync was 1 hour, 3 hours and 3 days ago, one with none yet, and a clean run',
    should: 'stay quiet under two hours and before any finished sync, then include duration and reason',
    actual: [
      beeperNotice({ nowMs: NOW, failure: closed, lastFinished: ago(1) }),
      Boolean(threeHours?.title && threeHours.message.includes('3 hours') && threeHours.message.includes(closed)),
      Boolean(threeDays?.title && threeDays.message.includes('3 days') && threeDays.message.includes(closed)),
      beeperNotice({ nowMs: NOW, failure: closed }),
      beeperNotice({ nowMs: NOW, stuck: [] }),
    ],
    expected: [null, true, true, null, null],
  })
})

test('beeper notice - names the chats Beeper has left unanswered for two hours', () => {
  const one = beeperNotice({
    nowMs: NOW,
    stuck: [
      { chat: 'Atlas team', since: ago(1) },
      { chat: 'Book club', since: ago(3) },
    ],
  })
  const two = beeperNotice({
    nowMs: NOW,
    stuck: [
      { chat: 'Atlas team', since: ago(3) },
      { chat: 'Book club', since: ago(5) },
    ],
  })
  assert({
    given: 'a chat unanswered for an hour, one for 3 hours beside it, and two for 3 and 5 hours',
    should: 'wait out the first two hours, then name each long one with the longest wait',
    actual: [
      beeperNotice({ nowMs: NOW, stuck: [{ chat: 'Atlas team', since: ago(1) }] }),
      Boolean(
        one?.title &&
        !one.message.includes('Atlas team') &&
        one.message.includes('Book club') &&
        one.message.includes('3 hours'),
      ),
      Boolean(
        two?.title.includes('2') &&
        two.message.includes('Atlas team') &&
        two.message.includes('Book club') &&
        two.message.includes('5 hours'),
      ),
    ],
    expected: [null, true, true],
  })
})
