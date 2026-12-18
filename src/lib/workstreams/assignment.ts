import type { SharedSource } from '#lib/agents/collectionSources.ts'
import { hash } from '#lib/outbox/files.ts'
import type { draftAssignment, WorkstreamReview } from './ai.ts'
import { WorkstreamError, type Workstream } from './types.ts'

/** Project IDs remain readable. The creation operation identifies a retried handoff from the owner. */
export const assignmentPrefix = 'agent-assignment:'
export const draftActivity = 'draft'
export function isAssignment(work: Workstream) {
  return Boolean(work.assignment && work.creationOperationId?.startsWith(assignmentPrefix))
}

// A short answer needs the question it answered. Keep agent-authored questions out of the cited sources.
export function assignmentContext(work: Workstream) {
  return {
    profile: work.assignment?.profile,
    clarifications: work.history
      .filter((entry) => entry.kind === 'revise' && entry.inReplyTo)
      .slice(-8)
      .map((entry) => ({ question: entry.inReplyTo, answer: entry.summary })),
  }
}

export function assignmentSources(work: Workstream) {
  const feedback = work.activities.find((a) => a.id === draftActivity)?.notes
  return [{ id: 'brief', content: work.intent }, ...(feedback ? [{ id: 'feedback', content: feedback }] : [])].map(
    (source) => ({ ...source, version: hash(source.content) }),
  )
}

/** The model receives the assigned material and can return only a draft or a question. */
export async function assignmentReview(
  work: Workstream,
  previous: { id: string; content: string; error?: string; truncated: boolean } | undefined,
  generate: typeof draftAssignment,
  signal: AbortSignal,
  sharedDocuments: SharedSource[] = [],
): Promise<WorkstreamReview> {
  const activity = work.activities.find((a) => a.id === draftActivity)!
  if (previous?.error || previous?.truncated)
    throw new WorkstreamError('Restore the last draft or shorten it before requesting changes.')
  const result = await generate(
    {
      ...assignmentContext(work),
      ...(sharedDocuments.length ? { sharedDocuments } : {}),
      title: work.title,
      brief: work.intent,
      due: work.due,
      feedback: activity.notes,
      previousDraft: previous?.content,
      qualityCheck: activity.actionVerification?.rationale,
    },
    signal,
  )
  const { draft, question, summary } = result
  if (!draft && !question)
    throw new WorkstreamError('The agent returned neither a draft nor a question. Retry this assignment.')
  return {
    summary,
    understanding: summary,
    waitingFor: question,
    unknowns: question ? [question] : [],
    artifact: draft ? { title: work.title, body: draft, activityId: draftActivity } : null,
    communication: null,
    activities: [],
    decisions: [],
    suggestions: [],
    relationships: [],
    outcomeSuggestion: '',
    subworkstreams: [],
    nextCheckMinutes: 15,
  }
}
