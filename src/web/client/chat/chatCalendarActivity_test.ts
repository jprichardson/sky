import { assert, test } from '#test'
import type { Run } from './chat.tsx'
import { calendarActivitySummary, calendarRunLabel } from './chatCalendarActivity.ts'

const run = (output: unknown, changes: Partial<Run> = {}): Run => ({
  tool: 'calendar_schedule',
  at: 1,
  started: 1000,
  finished: 2000,
  status: 'success',
  lines: [],
  input: { request: 'Atlas planning' },
  output,
  ...changes,
})

test('calendar activity reserves Created strictly for confirmed receipts', () => {
  const unconfirmed = [
    run({ status: 'ready' }),
    run({ status: 'needs_input' }),
    run({ status: 'unsupported' }),
    run({ state: 'creating' }),
    run({ state: 'uncertain' }),
    run({ state: 'failed' }),
    run({ success: false, retryable: false }),
    run(undefined),
    run({ status: 'ready' }, { error: 'Stopped' }),
    run(undefined, { status: null, phase: 'running' }),
  ]
  assert({
    given: 'confirmed, prepared, uncertain, unsupported, failed, and in-flight calendar runs',
    should: 'return Created only for confirmed state=created and never claim creation otherwise',
    actual: {
      confirmed: calendarRunLabel(run({ state: 'created' })),
      anyUnconfirmedClaimsCreated: unconfirmed.some((r) => calendarRunLabel(r) === 'Created'),
      errorOverridesReady:
        calendarRunLabel(run({ status: 'ready' }, { error: 'Stopped' })) !== calendarRunLabel(run({ status: 'ready' })),
      runningSummaryClaimsCreated: calendarActivitySummary(unconfirmed).includes('Created'),
    },
    expected: {
      confirmed: 'Created',
      anyUnconfirmedClaimsCreated: false,
      errorOverridesReady: true,
      runningSummaryClaimsCreated: false,
    },
  })

  const burst = [
    run({ success: true, status: 'unsupported', unsupported: ['Recurring series are unsupported.'] }),
    ...Array.from({ length: 11 }, () => run({ success: true, status: 'ready', draftId: 'draft' })),
  ]
  assert({
    given: 'a burst of one unsupported request and eleven prepared drafts, then a non-retryable stop',
    should: 'summarize the counts compactly and label retryable=false as Stopped for your input',
    actual: [
      calendarActivitySummary(burst),
      calendarRunLabel(run({ success: false, retryable: false, status: 'fail' }, { status: 'error' })),
    ],
    expected: ['Unsupported request · Draft prepared × 11', 'Stopped for your input'],
  })
})
