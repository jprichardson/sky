import { z } from 'zod'
import {
  reviewSlackMessage,
  sendSlackMessage,
  SlackDestination,
  type SlackReview,
} from '#commands/all/slack/lib/send.ts'
import { EmailDestination, reviewEmail, sendEmail, type EmailReview } from '#lib/google/send.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import type { SendPermissions } from './permissions.ts'

export type MessageHost = { permissions: SendPermissions; secrets: SecretsProvider }
export const Destination = z.union([
  SlackDestination.strict(),
  EmailDestination.extend({ kind: z.literal('gmail') }).strict(),
])
export type Destination = z.infer<typeof Destination>
export type Review = SlackReview | EmailReview
export type ReviewedSend = {
  review: Review
  send: (signal?: AbortSignal) => Promise<{ url: string }>
}

export async function reviewMessage(
  host: MessageHost,
  destination: Destination,
  text: string,
  signal?: AbortSignal,
): Promise<ReviewedSend> {
  if (destination.kind === 'gmail') {
    const review = await reviewEmail(host, destination, text)
    return { review, send: (signal) => sendEmail(host, review, signal) }
  }
  const review = await reviewSlackMessage(host.permissions, destination, text, signal)
  return { review, send: (signal) => sendSlackMessage(host.permissions, review, signal) }
}
