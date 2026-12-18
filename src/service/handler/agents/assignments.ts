import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import type {
  AssignmentCommand,
  AssignmentDetails,
  AssignmentReport,
  AssignmentSummary,
} from '#lib/agents/assignments.ts'
import { AgentError } from '#lib/agents/host.ts'
import { hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { assignmentPrefix, draftActivity, isAssignment } from '#lib/workstreams/assignment.ts'
import { workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { ActivitySchema, SkySchema, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import type { WorkstreamsRoutesOptions } from '../workstreams/mod.ts'

type Projects = Pick<
  WorkstreamsRoutesOptions,
  'store' | 'run' | 'setup' | 'automation' | 'planDay' | 'identityTime' | 'now'
>
const changed = 'The assignment changed. Reload it and review the latest draft before deciding.'

/** Runs only inside the receiving Sky. Personal Sky never reads this notebook or its project records. */
export function guestAssignments(projects: Projects) {
  const { store, now = workstreamNow } = projects
  async function describe(work: WorkstreamRecord, running: boolean): Promise<AssignmentDetails> {
    const task = work.activities.find((a) => a.id === draftActivity)
    if (!isAssignment(work) || !task) throw new AgentError('Assignment unavailable. Check the agent’s Projects page.')
    const draftId = task.artifactIds.at(-1)
    const draft = draftId
      ? await store.readArtifact(work, draftId).then(
          (file) => file.content,
          () => '',
        )
      : ''
    const approved = work.assignment?.approvedDigest
    const revision = hash(JSON.stringify([work.revision, draftId, draft]))
    let status: AssignmentSummary['status']
    let summary = work.sky.lastSummary || 'Waiting to start.'
    if (work.state === 'canceled') {
      status = 'canceled'
      summary = 'Canceled by the owner.'
    } else if (draftId && !draft.trim()) {
      status = 'paused'
      summary = 'The latest draft is missing or unreadable. Restore it in the agent’s project before continuing.'
    } else if (work.state === 'paused' || (await store.getGrant(work.id)).mode === 'off') {
      status = 'paused'
      summary = 'The project or Sky’s responsibility is paused. Review it in the agent’s Projects page.'
    } else if (approved && approved === hash(draft) && work.state === 'completed') {
      status = 'approved'
      summary = 'Approved by the owner. Nothing was published.'
    } else if (approved && draft) {
      status = 'review'
      summary = 'This draft changed after approval. Review the new wording.'
    } else if (task.state === 'waiting') {
      status = task.actionVerification?.outcome === 'accepted' && draft ? 'review' : 'waiting'
      summary = status === 'review' ? task.actionVerification!.rationale : task.waitingFor || summary
    } else if (work.state !== 'active' || task.state !== 'ready' || task.executor !== 'sky') {
      status = 'paused'
      summary = 'Review the assignment and Sky’s responsibility in the agent’s Projects page.'
    } else if (!running) {
      status = 'paused'
      summary = 'Resume the Projects automation in the agent’s notebook to continue.'
    } else if ((await store.runs(work)).some((run) => run.status === 'running')) {
      status = 'working'
      summary = 'Preparing the draft and checking it against the brief.'
    } else if (work.sky.error) {
      status = 'failed'
      summary = work.sky.error.includes('effort limit')
        ? 'The project reached its effort limit. Review its limits in Projects.'
        : 'Drafting failed. Check the agent’s Balanced model connection and project history, then retry.'
    } else {
      status = 'queued'
      summary = draft ? 'A revision is queued for the next project check.' : 'Queued in the agent’s notebook.'
    }
    return {
      id: work.id,
      title: work.title,
      due: work.due,
      revision,
      status,
      summary: summary.slice(0, 2400),
      brief: work.intent,
      feedback: task.notes,
      draft,
    }
  }

  async function report(agent: string, selectedId?: string, allowMissing = false): Promise<AssignmentReport> {
    const records = (await store.list()).filter(isAssignment).sort((a, b) => b.created.localeCompare(a.created))
    const running = records.length > 0 && (await projects.automation())?.status === 'active'
    const items: AssignmentSummary[] = []
    let selected: AssignmentDetails | undefined
    for (const work of records) {
      if (items.length >= 100 && work.id !== selectedId) continue
      const details = await describe(work, running)
      if (work.id === selectedId) selected = details
      const { brief: _brief, feedback: _feedback, draft: _draft, ...summary } = details
      if (items.length < 100) items.push(summary)
    }
    if (selectedId && !selected && !allowMissing)
      throw new AgentError('This assignment is no longer available. Refresh the list.')
    return { agent, protocol: 1, items, selected }
  }

  async function profile() {
    const text = (
      await store
        .resolveFile('me/about.md')
        .then(readOptional)
        .catch(() => undefined)
    )?.trim()
    if (!text || text.length > 16000)
      throw new AgentError(
        'Set a role and success criteria under About me in the agent’s notebook, within 16,000 characters.',
      )
    return text
  }

  async function accept(input: Extract<AssignmentCommand, { action: 'assign' }>) {
    const operationId = assignmentPrefix + input.requestId
    const requestHash = hash(JSON.stringify(input))
    const existing = await store.getByCreationOperation(operationId)
    if (existing && existing.assignment?.requestHash !== requestHash)
      throw new AgentError('This request was already used for another brief. Refresh before starting new work.')
    // A response lost after acceptance must never reactivate a revoked grant.
    if (existing && (await store.getGrant(existing.id)).revision !== hash('')) return { id: existing.id, wake: false }
    const role = existing?.assignment?.profile ?? (await profile())
    await projects.setup()
    const at = now()
    const task = ActivitySchema.parse({
      id: draftActivity,
      title: input.title,
      outcome: input.brief,
      executor: 'sky',
      due: input.due,
    })
    let work =
      existing ??
      (await store.create(
        {
          title: input.title,
          intent: input.brief,
          due: input.due,
          outcome: 'Deliver a private draft for the owner to review.',
          assignment: { profile: role, requestHash, retries: 0 },
          activities: [task],
          history: [
            {
              id: randomUUID(),
              kind: 'assigned',
              at,
              actor: 'human',
              summary: 'Assigned for private drafting and review.',
            },
          ],
        },
        at,
        { operationId, identityTime: projects.identityTime?.() ?? workstreamIdentityTime() },
      ))
    work = await projects.planDay(work.id, draftActivity, store.today(), work.revision)
    await store.configureSky(
      work.id,
      SkySchema.parse({
        mode: 'assist',
        instruction:
          'Work within this assignment. Prepare a private draft or ask the owner for missing facts. Stop for review.',
        reviewEveryHours: 1,
        actionPolicies: {
          [draftActivity]: {
            mode: 'deliverable',
            successCriteria:
              'The private draft addresses the brief and owner feedback, supports claims with supplied facts, invents no quotes, and is ready for the owner to review. Approval and publication are separate.',
          },
        },
      }),
      work.revision,
    )
    return { id: work.id, wake: true }
  }

  async function respond(input: Exclude<AssignmentCommand, { action: 'assign' }>, turnId?: string) {
    const work = await store.get(input.id)
    if (!work || !isAssignment(work)) throw new AgentError('This assignment could not be found.')
    if (
      turnId &&
      input.action === 'revise' &&
      work.history.some((entry) => entry.id === turnId && entry.kind === 'revise' && entry.summary === input.feedback)
    )
      return { id: work.id, wake: false }
    const current = await describe(work, (await projects.automation())?.status === 'active')
    if (input.revision !== current.revision || ['approved', 'canceled'].includes(current.status))
      throw new AgentError(changed)
    const task = work.activities.find((a) => a.id === draftActivity)!
    const assignment = work.assignment!
    const at = now()
    let summary: string
    let wake = false
    switch (input.action) {
      case 'approve':
        if (current.status !== 'review' || !current.draft) throw new AgentError(changed)
        assignment.approvedDigest = hash(current.draft)
        task.state = 'done'
        task.waitingFor = ''
        work.state = 'completed'
        summary =
          'Approved draft ' +
          task.artifactIds.at(-1) +
          ' (' +
          assignment.approvedDigest +
          '). No publication authorized.'
        break
      case 'cancel':
        work.state = 'canceled'
        task.state = 'canceled'
        summary = 'Canceled the assignment.'
        break
      case 'retry':
      case 'revise':
        if (input.action === 'retry' ? current.status !== 'failed' : !['review', 'waiting'].includes(current.status))
          throw new AgentError(changed)
        if (input.action === 'revise') {
          task.notes = [task.notes, input.feedback].filter(Boolean).join('\n\n')
          if (task.notes.length > 24000)
            throw new AgentError('Start a fresh brief. This assignment has reached its feedback limit.')
          summary = input.feedback
        } else {
          assignment.retries++
          summary = 'Requested another drafting attempt.'
        }
        delete assignment.approvedDigest
        delete task.actionVerification
        delete work.sky.error
        delete work.sky.waitingFor
        task.waitingFor = ''
        task.state = 'ready'
        work.state = 'active'
        wake = true
        break
    }
    work.history.push({
      id: turnId ?? randomUUID(),
      actor: 'human',
      kind: input.action,
      at,
      summary,
      ...(input.action === 'revise' && current.status === 'waiting' && { inReplyTo: current.summary }),
      activityId: draftActivity,
    })
    await store.put({ ...work, updated: at }, work.revision)
    return { id: work.id, wake }
  }

  return {
    profile,
    report,
    async details(id: string) {
      const item = await store.get(id)
      if (!item || !isAssignment(item)) return undefined
      return describe(item, (await projects.automation())?.status === 'active')
    },
    async submit(agent: string, input: AssignmentCommand, turnId?: string) {
      await store.initialize()
      const { id, wake } = await withLock(path.join(store.stateDir, 'assignments.lock'), () =>
        input.action === 'assign' ? accept(input) : respond(input, turnId),
      )
      // No request abort signal. The persisted project scan owns recovery after a service restart.
      if (wake && (await projects.automation())?.status === 'active') {
        void projects.run(id, undefined, 'context').catch(() => {
          // The runner records failures on the project; the scheduled scan can retry.
        })
      }
      return report(agent, id)
    },
  }
}
