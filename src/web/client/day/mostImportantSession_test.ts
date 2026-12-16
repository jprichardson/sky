import { assert, test } from '#test'
import type { MISessionView } from '../../../service/handler/day/mostImportantSession.ts'
import {
  broadcastMostImportantChange,
  describeMostImportantStatus,
  emptyDraft,
  reconcileServerSession,
  subscribeMostImportantChanges,
} from './mostImportantSession.ts'

test('describeMostImportantStatus summarizes active requests, drafts, suggestions, errors, and other days', () => {
  const idle = emptyDraft()
  const runningSuggest = describeMostImportantStatus({
    state: idle,
    busy: { action: 'suggest', started: 0, progress: { stage: 'context' } },
    error: '',
    readyToDraft: false,
  })
  const runningDraft = describeMostImportantStatus({
    state: { ...idle, step: 'interview', statement: 'Ship the Atlas brief' },
    busy: { action: 'draft', started: 0, progress: { stage: 'writing' } },
    runningSubject: 'Ship the Atlas brief',
    error: '',
    readyToDraft: false,
  })
  const suggestionsReady = describeMostImportantStatus({
    state: {
      ...idle,
      step: 'choose',
      visible: 3,
      suggestions: [
        { summary: 'Send Atlas proposal', reason: 'Unblock Jane.' },
        { summary: 'Review Widget scope', reason: 'Keep launch on track.' },
        { summary: 'Share survey notes', reason: 'Align the team.' },
        { summary: 'Draft handoff', reason: 'Support is waiting.' },
      ],
    },
    busy: null,
    error: '',
    readyToDraft: false,
  })
  const interviewWaiting = describeMostImportantStatus({
    state: {
      ...idle,
      step: 'interview',
      statement: 'Send Atlas proposal',
      question: 'Should Jane review pricing only?',
    },
    busy: null,
    error: '',
    readyToDraft: false,
  })
  const reviewReady = describeMostImportantStatus({
    state: {
      ...idle,
      step: 'review',
      draft: { summary: 'Send Atlas pricing options', dueBy: '', body: 'Clear scope.' },
    },
    busy: null,
    error: '',
    readyToDraft: false,
  })
  const failedSuggest = describeMostImportantStatus({
    state: idle,
    busy: null,
    error: 'The model is unavailable.',
    readyToDraft: false,
  })
  const otherDay = describeMostImportantStatus({
    state: idle,
    busy: null,
    error: '',
    readyToDraft: false,
    otherActive: [{ ymd: '2030-06-16', running: true, subject: 'Review Widget scope' }],
  })
  const emptyWrite = describeMostImportantStatus({
    state: { ...idle, step: 'write', statement: '   ' },
    busy: null,
    error: '',
    readyToDraft: false,
  })

  assert({
    given: 'each lifecycle state of Most Important creation',
    should: 'produce clear section copy, action labels, and dismissibility rules',
    actual: {
      idle: describeMostImportantStatus({
        state: idle,
        busy: null,
        error: '',
        readyToDraft: false,
      }),
      emptyWrite,
      runningSuggest,
      runningDraft,
      suggestionsReady,
      interviewWaiting,
      reviewReady,
      failedSuggest,
      otherDay,
    },
    expected: {
      idle: null,
      emptyWrite: null,
      runningSuggest: {
        tone: 'running',
        title: "Finding what's most important",
        detail: 'Reading your recent days and plans…',
        actionLabel: 'Open',
        dismissible: false,
      },
      runningDraft: {
        tone: 'running',
        title: 'Ship the Atlas brief',
        detail: 'Writing your draft…',
        actionLabel: 'Open',
        dismissible: false,
      },
      suggestionsReady: {
        tone: 'ready',
        title: '3 suggestions ready',
        detail: 'Recommended: Send Atlas proposal',
        actionLabel: 'View suggestions',
        dismissible: true,
      },
      interviewWaiting: {
        tone: 'ready',
        title: 'Send Atlas proposal',
        detail: 'Should Jane review pricing only?',
        actionLabel: 'Continue draft',
        dismissible: false,
      },
      reviewReady: {
        tone: 'ready',
        title: 'Send Atlas pricing options',
        detail: 'Draft ready to review',
        actionLabel: 'Continue draft',
        dismissible: false,
      },
      failedSuggest: {
        tone: 'error',
        title: 'Most important request',
        detail: 'The model is unavailable.',
        actionLabel: 'Open',
        dismissible: true,
      },
      otherDay: {
        tone: 'running',
        title: 'Review Widget scope',
        detail: 'In progress on 2030-06-16',
        actionLabel: 'Go to 2030-06-16',
        href: '/2030-06-16',
        dismissible: false,
      },
    },
  })
})

test('reconcileServerSession preserves local seeded drafts, attaches without timer jitter, and clears after remote save', () => {
  const localDraft = {
    ...emptyDraft(),
    step: 'review' as const,
    draft: { summary: 'Review Atlas', dueBy: '', body: 'Original body.' },
  }
  const emptyRemote: MISessionView = {
    revision: 0,
    active: false,
    cleared: false,
    saved: false,
    running: null,
    draft: null,
    error: null,
    readyToDraft: false,
    otherActive: [],
  }
  const keepSeeded = reconcileServerSession(
    { draft: localDraft, revision: null, busy: null, attachedJobId: null, error: '', readyToDraft: false },
    emptyRemote,
    10_000,
  )

  const runningRemote: MISessionView = {
    revision: 2,
    active: true,
    cleared: false,
    saved: false,
    running: { id: 'job-1', action: 'suggest', elapsedMs: 6_000, progress: { stage: 'thinking', documents: 14 } },
    draft: emptyDraft(),
    error: null,
    readyToDraft: false,
    otherActive: [],
  }
  const firstAttach = reconcileServerSession(
    { draft: emptyDraft(), revision: null, busy: null, attachedJobId: null, error: '', readyToDraft: false },
    runningRemote,
    10_000,
  )
  const secondAttach = reconcileServerSession(
    {
      draft: emptyDraft(),
      revision: 2,
      busy: firstAttach.kind === 'update' ? firstAttach.busy : null,
      attachedJobId: 'job-1',
      error: '',
      readyToDraft: false,
    },
    {
      ...runningRemote,
      running: { id: 'job-1', action: 'suggest', elapsedMs: 7_050, progress: { stage: 'writing', documents: 14 } },
    },
    11_000,
  )
  const savedRemote = reconcileServerSession(
    {
      draft: localDraft,
      revision: 5,
      busy: { action: 'save', started: 9_000, progress: { stage: 'saving' } },
      attachedJobId: 'job-save',
      error: '',
      readyToDraft: false,
    },
    { ...emptyRemote, revision: 6, cleared: true, saved: true },
    12_000,
  )
  const savedInOtherTab = reconcileServerSession(
    { draft: localDraft, revision: 5, busy: null, attachedJobId: null, error: '', readyToDraft: false },
    { ...emptyRemote, revision: 6, cleared: true, saved: true },
    12_000,
  )
  const discardedElsewhere = reconcileServerSession(
    { draft: localDraft, revision: 5, busy: null, attachedJobId: null, error: '', readyToDraft: false },
    { ...emptyRemote, revision: 6, cleared: true, saved: false },
    12_000,
  )
  const ownStreamPreserved = reconcileServerSession(
    {
      draft: emptyDraft(),
      revision: 1,
      busy: { action: 'suggest', started: 9_500, progress: null },
      attachedJobId: null,
      error: '',
      readyToDraft: false,
    },
    { ...emptyRemote, revision: 2, active: true, draft: localDraft },
    12_000,
  )

  assert({
    given: 'server session snapshots across mount, reattach polling, remote save, discard, and direct streaming',
    should: 'reconcile cleanly without dropping local seeded drafts or jittering the elapsed timer',
    actual: {
      keepSeeded: keepSeeded.kind,
      firstStarted: firstAttach.kind === 'update' ? firstAttach.busy?.started : null,
      secondStarted: secondAttach.kind === 'update' ? secondAttach.busy?.started : null,
      secondStage: secondAttach.kind === 'update' ? secondAttach.busy?.progress?.stage : null,
      savedKind: savedRemote.kind,
      savedInOtherTabKind: savedInOtherTab.kind,
      discardedKind: discardedElsewhere.kind,
      ownStreamKind: ownStreamPreserved.kind,
    },
    expected: {
      keepSeeded: 'keep',
      firstStarted: 4_000,
      secondStarted: 4_000,
      secondStage: 'writing',
      savedKind: 'saved',
      savedInOtherTabKind: 'saved',
      discardedKind: 'cleared',
      ownStreamKind: 'keep',
    },
  })
})

test('reconcileServerSession ignores stale lower revisions while preserving restart recovery for attached pollers', () => {
  const reviewDraft = {
    ...emptyDraft(),
    step: 'review' as const,
    statement: 'Review Atlas proposal',
    draft: { summary: 'Review Atlas proposal', dueBy: '', body: 'Clear scope.' },
  }
  const interviewDraft = {
    ...emptyDraft(),
    step: 'interview' as const,
    statement: 'Review Atlas proposal',
    question: null,
  }
  const baseRemote: MISessionView = {
    revision: 0,
    active: false,
    cleared: false,
    saved: false,
    running: null,
    draft: null,
    error: null,
    readyToDraft: false,
    otherActive: [],
  }

  const staleRunning = reconcileServerSession(
    { draft: reviewDraft, revision: 8, busy: null, attachedJobId: null, error: '', readyToDraft: false },
    {
      ...baseRemote,
      revision: 5,
      active: true,
      running: { id: 'job-old', action: 'question', elapsedMs: 500, progress: null },
      draft: interviewDraft,
    },
    10_000,
  )
  const staleActive = reconcileServerSession(
    { draft: reviewDraft, revision: 8, busy: null, attachedJobId: null, error: '', readyToDraft: false },
    { ...baseRemote, revision: 6, active: true, draft: interviewDraft, readyToDraft: true },
    10_000,
  )
  const staleCleared = reconcileServerSession(
    { draft: reviewDraft, revision: 8, busy: null, attachedJobId: null, error: '', readyToDraft: false },
    { ...baseRemote, revision: 6, cleared: true, saved: false },
    10_000,
  )
  const staleOwnStream = reconcileServerSession(
    {
      draft: interviewDraft,
      revision: 6,
      busy: { action: 'draft', started: 9_000, progress: null },
      attachedJobId: null,
      error: '',
      readyToDraft: false,
    },
    { ...baseRemote, revision: 4, active: true, draft: interviewDraft },
    10_000,
  )
  const restartWhileAttached = reconcileServerSession(
    {
      draft: interviewDraft,
      revision: 6,
      busy: { action: 'draft', started: 9_000, progress: null },
      attachedJobId: 'job-before-restart',
      error: '',
      readyToDraft: false,
    },
    {
      ...baseRemote,
      revision: 1,
      active: true,
      draft: interviewDraft,
      error: 'Sky restarted while writing your draft. Try again.',
      readyToDraft: true,
    },
    12_000,
  )

  assert({
    given:
      'stale lower-revision running, active, cleared, and own-stream snapshots plus a service restart while attached',
    should:
      'never rewind state or revision for stale snapshots, while still recovering an attached poller after restart',
    actual: {
      staleRunning,
      staleActive,
      staleCleared,
      staleOwnStream,
      restartKind: restartWhileAttached.kind,
      restartRevision: restartWhileAttached.revision,
      restartAttached: restartWhileAttached.kind === 'update' ? restartWhileAttached.attachedJobId : 'unexpected',
      restartError: restartWhileAttached.kind === 'update' ? restartWhileAttached.error : '',
      restartReady: restartWhileAttached.kind === 'update' ? restartWhileAttached.readyToDraft : false,
    },
    expected: {
      staleRunning: { kind: 'keep', revision: 8 },
      staleActive: { kind: 'keep', revision: 8 },
      staleCleared: { kind: 'keep', revision: 8 },
      staleOwnStream: { kind: 'keep', revision: 6 },
      restartKind: 'update',
      restartRevision: 1,
      restartAttached: null,
      restartError: 'Sky restarted while writing your draft. Try again.',
      restartReady: true,
    },
  })
})

test('broadcastMostImportantChange suppresses same-tab self-echo while notifying other tabs for the same day', async () => {
  const received: string[] = []
  const delivered = Promise.withResolvers<void>()
  const record = (label: string) => {
    received.push(label)
    if (received.length === 2) delivered.resolve()
  }
  const offSameDay = subscribeMostImportantChanges('2030-06-17', () => record('same-day'), 'tab-a')
  const offOtherDay = subscribeMostImportantChanges('2030-06-18', () => record('other-day'), 'tab-a')
  try {
    broadcastMostImportantChange('2030-06-17', 'tab-a')
    broadcastMostImportantChange('2030-06-18', 'tab-b')
    broadcastMostImportantChange('2030-06-17', 'tab-b')
    await delivered.promise
    assert({
      given: 'broadcasts from the same tab and from another tab across two dates',
      should: 'ignore same-tab self-echo and deliver cross-tab changes only to matching day subscribers',
      actual: received,
      expected: ['other-day', 'same-day'],
    })
  } finally {
    offSameDay()
    offOtherDay()
  }
})
