import { z } from 'zod'
import { normalizeGmailReceiptUrl } from '#lib/google/gmailLinks.ts'
import { WritingDraftId } from './draftId.ts'
import {
  DraftInputSchema,
  LessonSchema,
  MAX_WRITING_CHARS,
  QuestionSchema,
  WriterModelSchema,
  type VoiceDraft,
  type VoiceDraftInput,
  type VoiceEditInput,
} from './types.ts'

export const DraftVersionSchema = z.object({
  version: z.number().int().positive(),
  text: z.string().min(1).max(MAX_WRITING_CHARS),
  author: z.enum(['sky', 'you']),
  agentModel: WriterModelSchema.optional(),
  created: z.string(),
  direction: z.string().max(4000),
  accepted: z.boolean(),
  beeperDrafts: z
    .array(z.object({ id: z.string().min(1), accountID: z.string().min(1), label: z.string() }))
    .optional(),
  /** Private copies in Slack's composer, separate from the confirmed and attempted sends below. */
  slackDrafts: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string(),
        url: z.string().regex(/^https:\/\/[a-z0-9.-]+\.slack(?:-gov)?\.com\/archives\/[CDG][A-Z0-9]+(?:\/p\d+)?$/),
      }),
    )
    .optional(),
  gmailDrafts: z
    .array(
      z.object({
        id: z.string().min(1),
        account: z.email(),
        to: z.union([z.email(), z.array(z.email()).min(1)]),
        url: z.string().regex(/^https:\/\/mail\.google\.com\/mail\/\?authuser=[^#]+#drafts\?compose=[^#]+$/),
      }),
    )
    .optional(),
  /** Written before dispatch. A missing receipt means the owner must check the conversation before another send. */
  deliveries: z
    .array(
      z.object({
        provider: z.enum(['slack', 'gmail', 'beeper']),
        beeperMessageID: z.string().min(1).optional(),
        sender: z.string(),
        workspace: z.string().url().optional(),
        target: z.string(),
        label: z.string(),
        subject: z.string().optional(),
        url: z
          .string()
          .transform(normalizeGmailReceiptUrl)
          .pipe(
            z
              .string()
              .regex(
                /^https:\/\/(?:[a-z0-9.-]+\.slack(?:-gov)?\.com\/archives\/([CDG][A-Z0-9]+)\/p\d+(?:\?thread_ts=\d+\.\d{6}&cid=\1)?|mail\.google\.com\/mail\/\?authuser=[^&#/?\s]+#all\/[a-zA-Z0-9_-]+)$/,
              ),
          )
          .optional(),
      }),
    )
    .optional(),
  restoredFrom: z.number().int().positive().optional(),
  /** The version this one is compared with when Sky learns from it. Set for the owner's edits and accepted revisions. */
  learnFrom: z.number().int().positive().optional(),
  explanation: z.string().max(4000).optional(),
  /** The one question Sky asked about this edit, when the owner gave no reason with it. */
  question: QuestionSchema.optional(),
  /** The owner's exact words about why: their reason given with the edit, or their answer to the question. */
  answer: z.string().trim().min(1).max(4000).optional(),
  lesson: LessonSchema.optional(),
  /** The rules now hold this lesson. The writer stops reading it here; the version stays as history. */
  folded: z.boolean().optional(),
  /** History carried in from elsewhere, already taught or never the owner's: nothing to learn here. */
  learningDone: z.boolean().optional(),
  learningError: z.string().optional(),
})

export const WritingDraftSchema = z.object({
  id: WritingDraftId,
  source: z.string(),
  created: z.string(),
  updated: z.string(),
  revision: z.number().int().positive(),
  input: DraftInputSchema,
  versions: z.array(DraftVersionSchema).min(1),
})

export const ChatDraftInputSchema = DraftInputSchema.extend({
  meaning: z
    .string()
    .trim()
    .max(MAX_WRITING_CHARS)
    .optional()
    .describe('Required for a new message. A revision can use the current draft text.'),
  draftId: WritingDraftId.optional(),
  draftRevision: z.number().int().positive().optional(),
  newDraft: z.boolean().optional(),
  /** The exact words to revise when no draftId names them: this chat's draft that holds them, or words from elsewhere. */
  original: z.string().min(1).max(MAX_WRITING_CHARS).optional(),
  unmetRequirement: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .optional()
    .describe(
      "For a second pass on this draft in one turn, identify the owner's specific instruction the returned version missed.",
    ),
})

export type WritingDraft = z.infer<typeof WritingDraftSchema>
export type DraftVersion = z.infer<typeof DraftVersionSchema>
export type ChatDraftInput = z.input<typeof ChatDraftInputSchema>
/** `unsaved`: shown from the words Sky wrote, with no notebook record until the owner first uses it. */
export type WritingDraftView = WritingDraft & {
  turn: number
  unsaved?: boolean
  failedEdit?: { callId: string; instruction: string; error: string }
}

export interface WritingDraftToolHost {
  /** A new draft has no record yet: it returns under a provisional id, and the owner's first use saves it under a readable one. */
  draft(
    input: ChatDraftInput,
    signal?: AbortSignal,
    expectedInput?: VoiceDraftInput,
  ): Promise<VoiceDraft & { draftId: string; draftRevision: number; unsaved?: true; message?: string }>
  accept(id: string, revision: number): Promise<unknown>
  learn(input: VoiceEditInput & { draftId?: string; draftRevision?: number }): Promise<unknown>
}

/** Only surfaces that can bind a send to the current version have a delivery toolbar. */
export const supportsReviewedSend = (draft: WritingDraft) =>
  draft.source.startsWith('chat:') || draft.source.startsWith('needs-response:')

export const currentDraftVersion = (draft: WritingDraft): DraftVersion => draft.versions.at(-1)!

/** A writer result as its draft shows it: words returned as a quote lose the quote markers. */
export function unquotedDraft(text: string): string {
  const quoted = text.split(/\r?\n/).every((line) => !line.trim() || line.startsWith('>'))
  return quoted ? text.replace(/^> ?/gm, '') : text
}
