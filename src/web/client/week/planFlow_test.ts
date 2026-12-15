import { renderPlanBody } from '#lib/weekPlan/document.ts'
import type { ProposeResult } from '#lib/weekPlan/types.ts'
import { assert, test } from '#test'
import { parseDocument } from '../editor/wysiwyg/parser.ts'
import { serializeDocument } from '../editor/wysiwyg/serializer.ts'
import {
  addGoal,
  addPriority,
  choicesKey,
  composeInput,
  emptyFlow,
  moveGoal,
  removeGoal,
  renameGoal,
  restoreFlow,
  started,
  toggleGoal,
  withProposal,
} from './planFlow.ts'

const PROPOSAL: ProposeResult = {
  proposal: {
    priorities: [
      { text: 'Atlas launch readiness', why: 'The date is fixed.', origin: 'kept' },
      { text: 'Hire the ops lead', why: 'The team is stretched.', origin: 'new' },
    ],
    dropped: [{ text: 'Close the Q4 books', why: 'The quarter closed.' }],
    goals: [
      {
        category: 'Professional',
        text: 'Sign off the Atlas checklist',
        stamp: 'Due Thursday',
        why: 'The launch depends on it.',
        pick: true,
      },
      {
        category: 'Professional',
        text: 'Decide whether to renew the lease',
        stamp: 'Open decision',
        why: '',
        pick: false,
      },
      { category: 'Personal', text: 'Walk on five mornings', stamp: 'Streak', why: 'Four so far.', pick: true },
    ],
  },
  read: ['Last week’s summary'],
  stackFrom: '2031-W06',
}

test('plan flow - composeInput reflects ticked goals, category order, in-place renames, and trimmed direction', () => {
  let state = withProposal(emptyFlow(), PROPOSAL, false)
  const beforeKey = choicesKey(state)
  state = toggleGoal(state, state.goals[0].id)
  state = renameGoal(state, state.goals[1].id, 'Decide whether to renew the office lease')
  state = addGoal(state, 'Professional', 'call the auditors')
  state = addGoal(state, 'Personal', 'dentist')
  state = removeGoal(state, state.goals.at(-1)!.id)
  const auditors = state.goals.find((g) => g.text === 'call the auditors')!
  state = moveGoal(state, auditors.id, 0)
  state = { ...state, direction: '  Keep Friday light. ' }

  assert({
    given: 'a toggled goal, a renamed unpicked goal, a reordered typed goal, a removed goal, and a direction',
    should: 'compose only ticked goals in category order with own flags preserved and direction trimmed',
    actual: {
      started: [started(emptyFlow()), started(state)],
      keyChanged: choicesKey(state) !== beforeKey,
      input: composeInput(state),
    },
    expected: {
      started: [false, true],
      keyChanged: true,
      input: {
        priorities: [
          { text: 'Atlas launch readiness', why: 'The date is fixed.' },
          { text: 'Hire the ops lead', why: 'The team is stretched.' },
        ],
        goals: [
          { category: 'Professional', text: 'call the auditors', why: '', own: true },
          { category: 'Personal', text: 'Walk on five mornings', why: 'Four so far.', own: false },
          { category: 'Professional', text: 'Decide whether to renew the office lease', why: '', own: false },
        ],
        direction: 'Keep Friday light.',
      },
    },
  })
})

test('plan flow - a rethink replaces Sky’s goals and keeps everything the person did', () => {
  let state = withProposal(emptyFlow(), PROPOSAL, false)
  state = addPriority(state, 'Rest on Sunday')
  state = addGoal(state, 'Personal', 'dentist')
  state = {
    ...state,
    step: 'goals',
    direction: 'Travel Thursday.',
    plan: { summaryLine: 'x', body: 'y' },
    planFor: 'k',
  }
  const before = choicesKey(state)
  const next = withProposal(
    state,
    {
      proposal: {
        priorities: [{ text: 'Something else entirely', why: '', origin: 'new' }],
        dropped: [{ text: 'Atlas launch readiness', why: 'ignored on a rethink' }],
        goals: [{ category: 'Professional', text: 'Pack for Thursday', stamp: 'Your direction', why: '', pick: true }],
      },
      read: ['Last week’s summary', 'Your 2 goals'],
      stackFrom: null,
    },
    true,
  )
  assert({
    given: 'a rethink with a direction, after a priority and a goal were typed and a plan was written',
    should: 'keep the order, the typed goal, the step and the stack’s week; swap Sky’s goals; and drop the stale plan',
    actual: {
      priorities: next.priorities.map((p) => p.text),
      leftOut: next.leftOut.map((p) => p.text),
      goals: next.goals.map((g) => `${g.text}${g.own ? ' (typed)' : ''}`),
      step: next.step,
      stackFrom: next.stackFrom,
      rethought: next.rethought,
      plan: next.plan,
      changed: choicesKey(next) !== before,
      newIds: next.goals.every((g) => g.own || !state.goals.some((old) => old.id === g.id)),
    },
    expected: {
      priorities: ['Atlas launch readiness', 'Hire the ops lead', 'Rest on Sunday'],
      leftOut: ['Close the Q4 books'],
      goals: ['Pack for Thursday', 'dentist (typed)'],
      step: 'goals',
      stackFrom: '2031-W06',
      rethought: 'Travel Thursday.',
      plan: null,
      changed: true,
      newIds: true,
    },
  })
})

test('plan flow - a kept draft comes back whole, and anything else starts over', () => {
  const state = { ...withProposal(emptyFlow(), PROPOSAL, false), step: 'goals' as const }
  assert({
    given: 'a saved draft, nothing saved, text that is not a draft, and a draft from another version',
    should: 'restore the first and start the others fresh',
    actual: [
      restoreFlow(JSON.stringify(state)),
      restoreFlow(null).ready,
      restoreFlow('{"step":').ready,
      restoreFlow(JSON.stringify({ ...state, version: 0 })).ready,
    ],
    expected: [state, false, false, false],
  })
})

test('plan flow - the plan body passes through the review editor unchanged', () => {
  const body = renderPlanBody({
    summary: 'Atlas ships this week.',
    priorities: [
      { text: 'Atlas launch readiness', why: 'The date is fixed.' },
      { text: 'Hire the ops lead', why: '' },
    ],
    goals: [
      { category: 'Professional', text: 'Sign off the Atlas checklist', why: 'The launch depends on it.', own: false },
      { category: 'Personal', text: 'Walk on five mornings', why: '', own: true },
    ],
  })
  assert({
    given: 'a plan with reasons under some lines, read and written back by the editor’s own parser',
    should: 'come back character for character, so the week page still reads every line',
    actual: serializeDocument(parseDocument(body)).trimEnd(),
    expected: body,
  })
})
