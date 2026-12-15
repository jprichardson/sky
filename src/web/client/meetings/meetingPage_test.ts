import { assert, test } from '#test'
import { meetingHref, meetingRouteOf, trimMeetingHtml } from './route.ts'

test('meeting page - trimMeetingHtml strips title and header sections while preserving the body', () => {
  const html =
    '<h1 id="t">Atlas launch check-in</h1>\n<h2 id="timedate">Time/Date</h2>\n<ul><li>Friday</li></ul>\n<h2 id="attendees">Attendees</h2>\n<ul><li>Jane</li></ul>\n<h2 id="summary">Meeting Summary</h2>\n<p>Went well.</p>\n<h2 id="decisions">Decisions</h2>\n<ul><li>Ship it</li></ul>'
  const trimmed = trimMeetingHtml(html)
  assert({
    given: 'meeting HTML with h1, Time/Date, Attendees, and later sections',
    should: 'drop the h1 and header sections while keeping summary and decisions in order',
    actual: {
      startsWithSummary: trimmed.startsWith('<h2 id="summary">Meeting Summary</h2>'),
      hasHeaderSections: trimmed.includes('Time/Date') || trimmed.includes('Attendees') || trimmed.includes('Friday'),
      hasDecisions: trimmed.includes('<h2 id="decisions">Decisions</h2>\n<ul><li>Ship it</li></ul>'),
      untouched: trimMeetingHtml('<p>Just a note.</p>'),
      trailingHeaderRemoved: trimMeetingHtml('<h2>Summary</h2><p>x</p><h2>Attendees</h2><ul><li>Jane</li></ul>'),
    },
    expected: {
      startsWithSummary: true,
      hasHeaderSections: false,
      hasDecisions: true,
      untouched: '<p>Just a note.</p>',
      trailingHeaderRemoved: '<h2>Summary</h2><p>x</p>',
    },
  })
})

test('meeting page - routes round-trip day meeting paths and reject other files', () => {
  assert({
    given: 'meeting paths under week and month layouts plus non-meeting files',
    should: 'build encoded meeting URLs only for day meeting files',
    actual: [
      meetingHref('time/2026/W34/08-18/actions/meetings/14-00_Zoom_Jane_X.md'),
      meetingHref('time/2026/08/17-23/08-18/actions/meetings/A B.md'),
      meetingHref('time/2026/W34/08-18/actions/messages/x.md'),
      meetingHref('people/Jane.md'),
    ],
    expected: ['/2026-08-18/meetings/14-00_Zoom_Jane_X', '/2026-08-18/meetings/A%20B', null, null],
  })
  assert({
    given: 'a meeting URL with an encoded space and non-meeting routes',
    should: 'decode the day and slug only for valid meeting routes',
    actual: [
      meetingRouteOf('/2026-08-18/meetings/A%20B'),
      meetingRouteOf('/2026-08-18/meetings/'),
      meetingRouteOf('/2026-08-18/files'),
      meetingRouteOf('/explorer/time/x.md'),
    ],
    expected: [{ ymd: '2026-08-18', slug: 'A B' }, null, null, null],
  })
})
