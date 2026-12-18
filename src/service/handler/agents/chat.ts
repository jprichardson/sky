import * as path from 'node:path'
import { z } from 'zod'
import { AgentTurn, AssignmentCommand, type AgentChat, type AgentMessage } from '#lib/agents/assignments.ts'
import { AgentError } from '#lib/agents/host.ts'
import { imageJob, imageId, imageStatus, readImage, reserveImage } from '#lib/agents/image.ts'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { OutboxError } from '#lib/outbox/types.ts'
import { replyToOwner } from '#lib/workstreams/ai.ts'
import { workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import type { WorkstreamsRoutesOptions } from '../workstreams/mod.ts'
import { guestAssignments } from './assignments.ts'

// Only private drafting and owner feedback can change assignments from a conversation.
// A saved, interrupted turn goes through the same validation on recovery.
const Handoff = AssignmentCommand.refine((command) => command.action === 'assign' || command.action === 'revise')
const Entry = z.strictObject({
  digest: z.string(),
  turn: AgentTurn,
  pending: Handoff.optional(),
  image: z
    .strictObject({
      id: z.string().regex(imageId),
      prompt: z.string().max(6000),
      reference: z.string().regex(imageId).optional(),
    })
    .optional(),
})
type Entry = z.infer<typeof Entry>

function completed(entries: Entry[]) {
  return entries.filter((entry) => !entry.pending).map((entry) => entry.turn)
}

function page(turns: AgentTurn[], before?: string) {
  const end = before ? turns.findIndex((turn) => turn.requestId === before) : turns.length
  if (end < 0) throw new AgentError('That message is missing. Refresh the chat to see the latest messages.')
  const slice = turns.slice(Math.max(0, end - 20), end)
  return { turns: slice, before: end > slice.length ? slice[0].requestId : undefined }
}

/** One direct conversation in the guest. The owner's general chat engine and tools never participate. */
export function guestChat(projects: WorkstreamsRoutesOptions) {
  const { store, now = workstreamNow } = projects
  const work = guestAssignments(projects)
  const file = path.join(store.stateDir, 'agent-chat.json')

  async function load() {
    await store.initialize()
    const data = await readOptional(file)
    return data ? z.array(Entry).parse(JSON.parse(data)) : []
  }

  async function report(agent: string, before?: string): Promise<AgentChat> {
    const entries = await load()
    const turns = completed(entries)
    const latest = turns.findLast((turn) => turn.workId)?.workId
    const current = page(turns, before)
    await Promise.all(
      current.turns.map(async (turn) => {
        if (!turn.image) return
        const id = entries.find((entry) => entry.turn === turn)?.image?.id
        turn.image.status = id
          ? await imageStatus(store.contentRoot, id, turn.requestId).catch(() => 'failed' as const)
          : 'failed'
      }),
    )
    // Removing an old project must not make the conversation inaccessible.
    return { ...(await work.report(agent, latest, true)), ...current }
  }

  async function prepare(input: AgentMessage, entries: Entry[], digest: string): Promise<Entry> {
    const { requestId, text, replyTo } = input
    const turns = completed(entries)
    const recent = turns.slice(-8)
    const previous = entries.findLast((entry) => entry.image)
    const reference =
      previous?.image && (await imageStatus(store.contentRoot, previous.image.id, previous.turn.requestId)) === 'ready'
        ? previous.image
        : undefined
    const latest = replyTo?.id ?? turns.findLast((turn) => turn.workId)?.workId
    const selected = latest ? await work.details(latest) : undefined
    if (replyTo && selected?.revision !== replyTo.revision)
      throw new AgentError('The work changed. Check the latest version before replying again.')
    const profile = await work.profile()
    const sharedDocuments = await store.sharedSources(text)
    const result = await replyToOwner(
      {
        profile,
        today: store.today(),
        previousImage: reference ? { title: previous?.turn.image?.title, prompt: reference.prompt } : undefined,
        conversation: recent.map(({ text, reply, question }, i) => ({
          number: i + 1,
          owner: text,
          agent: reply,
          question,
        })),
        work: selected && {
          title: selected.title,
          status: selected.status,
          summary: selected.summary,
          due: selected.due,
          ...(replyTo && { brief: selected.brief, feedback: selected.feedback, draft: selected.draft }),
        },
        ...(sharedDocuments.length ? { sharedDocuments } : {}),
        message: text,
      },
      AbortSignal.timeout(60_000),
    ).catch(() => {
      throw new AgentError(
        'The agent could not reply. Check shared model access and limits in Profile, or connect its Balanced model in the agent’s notebook. Then resend.',
      )
    })
    const turn: AgentTurn = { requestId, text, at: now(), reply: result.reply }
    if (result.intent === 'reply') return { digest, turn }
    if (result.intent === 'image' || result.intent === 'edit-image') {
      if (!result.imagePrompt || !result.title)
        throw new AgentError('Give the agent a subject and visual direction for the image and try again.')
      if (result.intent === 'edit-image' && !reference)
        throw new AgentError('There is no finished image to edit. Wait for one to finish or request a new image.')
      const id = await reserveImage(
        store.contentRoot,
        result.title,
        projects.identityTime?.() ?? workstreamIdentityTime(),
      )
      turn.image = { title: result.title, status: 'creating' }
      return {
        digest,
        turn,
        image: {
          id,
          prompt: result.imagePrompt,
          reference: result.intent === 'edit-image' ? reference?.id : undefined,
        },
      }
    }
    if (result.intent === 'revise') {
      if (!selected || !replyTo || !['review', 'waiting'].includes(selected.status))
        throw new AgentError('No draft is waiting for this reply. Open Work to check its status.')
      if (text.length > 4000) throw new AgentError('Shorten your feedback to 4,000 characters and resend.')
      if (selected.status === 'waiting') turn.question = selected.summary
      return { digest, turn, pending: Handoff.parse({ action: 'revise', ...replyTo, feedback: text }) }
    }

    // Copy actual owner messages into the project. Neither the model's paraphrase nor its own
    // previous answers count as a source, even when the request is just "yes, draft that".
    const sources = recent.filter((_, i) => result.sources.includes(i + 1)).map((item) => item.text)
    const brief = [...sources, text].join('\n\n')
    if (brief.length > 12000)
      throw new AgentError('The combined brief exceeds 12,000 characters. Send a shorter, self-contained request.')
    const command = Handoff.safeParse({
      action: 'assign',
      requestId,
      title: result.title,
      brief,
      due: result.due || undefined,
    })
    if (!command.success || result.sources.some((n) => n > recent.length))
      throw new AgentError(
        'The agent could not identify a clear brief or deadline. Restate your request and try again.',
      )
    return { digest, turn, pending: command.data }
  }

  async function send(agent: string, input: AgentMessage) {
    return withLock(file + '.lock', async () => {
      const entries = await load()
      const digest = hash(JSON.stringify(input))
      let entry = entries.find(({ turn }) => turn.requestId === input.requestId)
      if (entry && entry.digest !== digest)
        throw new AgentError('That message was already used. Refresh the conversation and resend your new text.')
      if (!entry) {
        entry = await prepare(input, entries, digest)
        entries.push(entry)
        // Save the exact command before changing a project. Retrying a lost reply must not
        // reclassify the message, grant fresh authority or launch a second job.
        await atomicWrite(file, JSON.stringify(entries))
        if (entry.image) {
          // Only the first acceptance launches a billable render. A lost reply can only read its status.
          await imageJob(input.requestId)
            .start({ root: store.contentRoot, ...entry.image })
            .catch(() => null)
        }
      }
      if (entry.pending) {
        const receipt = await work.submit(agent, entry.pending, input.requestId)
        entry.turn.workId = receipt.selected!.id
        delete entry.pending
        await atomicWrite(file, JSON.stringify(entries))
      }
      return report(agent)
    }).catch((error) => {
      if (error instanceof OutboxError) throw new AgentError('The agent is still replying. Wait a moment and retry.')
      throw error
    })
  }
  async function image(requestId: string) {
    const asset = (await load()).find((entry) => entry.turn.requestId === requestId)?.image
    return asset ? readImage(store.contentRoot, asset.id).catch(() => null) : null
  }
  return { report, send, image }
}
