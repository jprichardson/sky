/** What Sky says about tonight's moon and a day that earned one. */

import type { Tonight } from '#lib/needsResponse/store.ts'
import { moonLook } from './moons.ts'

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** Tonight could be the month's first moon, its best one, or another like it. */
function chase(tonight: Tonight, left: number): 'first' | 'best' | 'another' {
  const held = tonight.moons.find((moon) => moon.month === tonight.day.slice(0, 7))
  if (!held) return 'first'
  return tonight.answered + left > held.answered ? 'best' : 'another'
}

/** The banner over Needs response. `left` is how many of today's messages still wait. */
export function bannerWords(tonight: Tonight, left: number): { title: string; line: string } {
  const name = `${moonLook(tonight.day).name} Moon`
  const month = MONTHS[Number(tonight.day.slice(5, 7)) - 1]
  const prize = chase(tonight, left)
  if (left > 0) {
    return {
      title: 'to go',
      line: {
        first: `and ${month}’s ${name} is yours`,
        best: `for your biggest ${name} yet`,
        another: `for another ${name}`,
      }[prize],
    }
  }
  return {
    title: ['', 'Everyone answered', 'Both answered'][tonight.answered] ?? `All ${tonight.answered} answered`,
    line: {
      first: `Stay clear until you leave and the ${name} is yours`,
      best: `Stay clear until you leave for your biggest ${name} yet`,
      another: `Stay clear until you leave for another ${name}`,
    }[prize],
  }
}

/** The whole-screen moment, once nobody from today is waiting. */
export function moonriseLine(tonight: Tonight): string {
  const name = `${moonLook(tonight.day).name} Moon`
  const came =
    tonight.answered === 1
      ? 'One message needed an answer today.'
      : `${tonight.answered} messages needed an answer today.`
  const prize = {
    first: `the ${name} is yours`,
    best: `it’s your biggest ${name} yet`,
    another: `you have another ${name}`,
  }
  return `${came} If nobody’s waiting when you leave tonight, ${prize[chase(tonight, 0)]}.`
}

/** Under the moon on a day's summary. */
export function moonLine(answered: number): string {
  if (answered === 1) return 'The one message that came in got an answer.'
  return answered === 2 ? 'Both messages got an answer.' : `All ${answered} messages got an answer.`
}
