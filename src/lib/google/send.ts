import { z } from 'zod'

const mailbox = z.email().max(254)
export const EmailDestination = z.object({
  account: mailbox.optional().describe('Connected Gmail address to send from. Omit for the work account.'),
  to: mailbox.describe('One verified recipient email address.'),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(300)
    // OpenAI rejects Unicode property escapes in tool schemas. Keep this check local to Zod.
    .refine((subject) => !/\p{Cc}/u.test(subject), 'Remove control characters from the email subject.'),
})
export type EmailDestination = z.infer<typeof EmailDestination>
