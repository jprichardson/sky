import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HOUR_MS } from '#lib/nbfs/reminderExpiry.ts'
import { assert, test } from '#test'
import { ReminderExpiryNotice } from './ReminderExpiryNotice.tsx'

const render = (items: Array<{ text: string; remainingMs: number }>) =>
  renderToStaticMarkup(createElement(ReminderExpiryNotice, { items }))

test('ReminderExpiryNotice summarizes single, matching, and staggered expiring reminders with urgency', () => {
  const empty = render([])
  const singleHour = render([{ text: 'Renew passport', remainingMs: 4 * HOUR_MS }])
  const singleSoon = render([{ text: 'Renew passport', remainingMs: 0 }])
  const staggered = render([
    { text: 'Call Jane Doe', remainingMs: 4 * HOUR_MS },
    { text: 'Renew passport', remainingMs: 1 * HOUR_MS },
  ])
  const sameWindow = render([
    { text: 'Call Jane Doe', remainingMs: 4.1 * HOUR_MS },
    { text: 'Renew passport', remainingMs: 3.9 * HOUR_MS },
  ])

  assert({
    given: 'zero, one, two staggered, and two same-hour expiring reminders',
    should: 'omit when empty and render soonest rounded-hour headline with matching urgency',
    actual: {
      empty,
      singleHourText: singleHour.includes('1 reminder expiring in ~4 hours'),
      singleHourUrgency: singleHour.includes('data-urgency="warning"'),
      singleSoonText: singleSoon.includes('1 reminder expiring soon'),
      singleSoonUrgency: singleSoon.includes('data-urgency="critical"'),
      staggeredText: staggered.includes('2 reminders expiring within 24 hours · earliest in ~1 hour'),
      staggeredUrgency: staggered.includes('data-urgency="critical"'),
      sameWindowText: sameWindow.includes('2 reminders expiring in ~4 hours'),
    },
    expected: {
      empty: '',
      singleHourText: true,
      singleHourUrgency: true,
      singleSoonText: true,
      singleSoonUrgency: true,
      staggeredText: true,
      staggeredUrgency: true,
      sameWindowText: true,
    },
  })
})
