import { z } from 'zod'
import { Id, WorkstreamSchema } from '#lib/workstreams/types.ts'

// The only data the two installations exchange. No destination, paths, credentials, tools or callbacks.
const note = z.string().trim().min(1).max(4000)
const review = { id: Id, revision: z.string().regex(/^[a-f0-9]{64}$/) }
export const AssignmentCommand = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('assign'),
    // A transport retry must find the same project even if the response was lost.
    requestId: z.uuid(),
    title: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[^\r\n]+$/),
    brief: z.string().trim().min(1).max(12000),
    due: WorkstreamSchema.shape.due,
  }),
  z.strictObject({ action: z.literal('revise'), ...review, feedback: note }),
  z.strictObject({ action: z.literal('approve'), ...review }),
  z.strictObject({ action: z.literal('cancel'), ...review }),
  z.strictObject({ action: z.literal('retry'), ...review }),
])
export type AssignmentCommand = z.infer<typeof AssignmentCommand>

const Summary = z.strictObject({
  ...review,
  title: z.string().max(200),
  due: WorkstreamSchema.shape.due,
  status: z.enum(['queued', 'working', 'waiting', 'review', 'approved', 'canceled', 'paused', 'failed']),
  summary: z.string().max(2400),
})
export type AssignmentSummary = z.infer<typeof Summary>
const Details = Summary.extend({
  brief: z.string().max(12000),
  feedback: z.string().max(24000),
  draft: z.string().max(24000),
})
export type AssignmentDetails = z.infer<typeof Details>
export const AssignmentReport = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(40),
  items: z.array(Summary).max(100),
  selected: Details.optional(),
})
export type AssignmentReport = z.infer<typeof AssignmentReport>

// A chat turn carries only the owner's words and, when replying, the version they saw.
// A model cannot supply a project identifier or any of the owner's review commands.
export const AgentMessage = z.strictObject({
  requestId: z.uuid(),
  text: z.string().trim().min(1).max(12000),
  replyTo: z.strictObject(review).optional(),
})
export type AgentMessage = z.infer<typeof AgentMessage>

export const AgentTurn = z.strictObject({
  requestId: z.uuid(),
  at: z.string().max(40),
  text: AgentMessage.shape.text,
  reply: z.string().trim().min(1).max(6000),
  workId: Id.optional(),
  image: z
    .strictObject({ title: z.string().trim().min(1).max(160), status: z.enum(['creating', 'ready', 'failed']) })
    .optional(),
  question: z.string().max(2400).optional(),
})
export type AgentTurn = z.infer<typeof AgentTurn>
export const AgentChat = AssignmentReport.extend({
  turns: z.array(AgentTurn).max(20),
  before: z.uuid().optional(),
})
export type AgentChat = z.infer<typeof AgentChat>
