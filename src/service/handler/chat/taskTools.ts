import { tool } from 'ai'
import { z } from 'zod'
import type { CommandResult } from '#commands/mod.ts'
import { browserTaskHost } from '#lib/browser/task/host.ts'
import { browserOutcome } from '#lib/browser/task/outcome.ts'
import type { ChatPlanController } from './plan.ts'
import { planRefusal, type TaskAdmission } from './taskAdmission.ts'

/** Plan intent determines which run owns a task. The chat model selects the tool for each operation. */
export function createTaskTools(options: {
  plan: ChatPlanController
  admit: TaskAdmission
  runBrowser: (objective: string, signal?: AbortSignal) => Promise<CommandResult>
}) {
  const { plan, admit, runBrowser } = options
  return {
    ...plan.tools(async (status) => {
      const intent = await admit()
      // A requested file adjustment can update existing results without restarting the rest of the plan.
      if (status === 'paused' && plan.plan?.status === 'paused' && intent.kind === 'action') return
      const refusal = planRefusal(intent, status)
      if (refusal) return refusal
    }),
    browser_task: tool({
      description:
        'Use the selected browser when the user explicitly requests it or a website operation needs it. ' +
        'Prefer connected tools for supported operations. If a tool lacks the specific operation, use the browser for that part, even in a connected app. Check its report for limitations and prior changes first. ' +
        'Use notion_edit for Notion page edits and local image uploads, including attachments from this chat. ' +
        'Never bypass failed authentication, disabled permissions, approvals or declined actions. Use the dedicated tools for sending messages, Gmail Trash, email searches and reads, and paginating results. ' +
        'A small browser task does not require a plan; create a live checklist only for delegated work with several meaningful outcomes. ' +
        'Give the objective and destination folder when collecting files. Only completed means the whole task succeeded. Check partial results before retrying. ' +
        'To learn something from a page, put the person’s actual question in the objective, such as which issues it lists and how serious each is, and the browser answers it from the page. ' +
        'Do not ask the browser to return a page’s full text.',
      inputSchema: z.object({
        objective: z
          .string()
          .trim()
          .min(1)
          .max(12_000)
          .describe(
            'The specific operation, target and how to verify it. Include any progress to preserve. For a question, request read-only inspection.',
          ),
        uploads: z.object({ paths: z.array(z.string().min(1)).min(1).max(50), origin: z.string().url() }).optional(),
      }),
      execute: async (
        { objective, uploads }: { objective: string; uploads?: { paths: string[]; origin: string } },
        options?: { abortSignal?: AbortSignal },
      ) => {
        const signal = options?.abortSignal
        signal?.throwIfAborted()
        const intent = await admit()
        signal?.throwIfAborted()
        if (intent.kind === 'draft')
          return {
            success: false,
            outcome: 'blocked',
            error: 'The user asked for a draft plan only. No browser task started.',
          }
        // The checklist is optional. An unrelated paused plan does not own this task.
        if (intent.kind === 'workflow') await plan.begin()
        const tracked = plan.plan?.status === 'working' && intent.kind !== 'answer' && intent.kind !== 'action'
        let needsYou: string | undefined
        const result = await browserTaskHost.run(
          {
            needsYou: async (message, show) => {
              // The task's window comes forward only when the plan waits for the person to act in it.
              if (tracked) {
                await show?.()
                return plan.wait(message, 'browser', signal)
              }
              needsYou = message
              return false
            },
            ...(tracked
              ? {
                  nativeSignIn: <T>(run: () => Promise<T>) => plan.nativeSignIn(run),
                  browserRun: plan.browserRun,
                  runObjective: `${plan.plan!.title}: ${plan.plan!.outcome}`,
                }
              : {}),
            signInFailed: async (message) => {
              needsYou = message
              if (tracked && !signal?.aborted) await plan.pause(message)
            },
            uploads,
          },
          () => runBrowser(objective, signal),
        )
        const data = result.data && typeof result.data === 'object' ? (result.data as Record<string, unknown>) : {}
        const outcome = needsYou ? 'blocked' : browserOutcome(data)
        if (result.ok && outcome === 'completed') return { ...data, success: true, outcome }
        return {
          ...data,
          success: false,
          outcome: outcome === 'completed' ? 'failed' : outcome,
          error: String(
            needsYou ??
              data.signInFailure ??
              data.report ??
              result.message ??
              result.error ??
              'Browser task did not confirm completion.',
          ),
        }
      },
    }),
  }
}
