import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { calendarInstant, instantNow } from '#universal/dates/nbdt/mod.ts'
import { calendarBatch } from './batch.ts'
import type {
  CalendarApproval,
  CalendarJob,
  CalendarJobBatch,
  CalendarPreparation,
  CalendarRequest,
  CalendarReview,
} from './types.ts'
import type { CalendarUpdateRequest, CalendarUpdatePreparation, CalendarUpdateReview } from './updateTypes.ts'

const DEFAULT_POLL_INTERVAL_MS = 500

/** Command transport; durable work stays with the service when the caller disconnects. */
export class CalendarSchedulerClient {
  private readonly pollIntervalMs: number

  constructor(
    private readonly origin: string,
    options?: { pollIntervalMs?: number },
  ) {
    this.pollIntervalMs = options?.pollIntervalMs ?? (process.env.NODE_ENV === 'test' ? 0 : DEFAULT_POLL_INTERVAL_MS)
  }

  private async request<T>(route: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(60_000)
    let response: Response
    try {
      response = await fetch(`${this.origin}/calendar/_api${route}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new Error(
        `Could not reach the calendar scheduler at ${this.origin}. Check that the Sky service is running.`,
        { cause: error },
      )
    }
    const result = await response.json().catch(() => {
      throw new Error('The Sky service did not return a calendar result. It may need to reload the updated code.')
    })
    if (!response.ok) throw new Error(result.message ?? `Calendar request failed (${response.status}).`)
    return result as T
  }

  prepare(request: CalendarRequest, signal?: AbortSignal): Promise<CalendarPreparation> {
    return this.request('/prepare', request, signal)
  }

  review(review: CalendarReview, signal?: AbortSignal): Promise<CalendarPreparation> {
    return this.request('/review', review, signal)
  }

  send(draftId: string, signal?: AbortSignal): Promise<CalendarJob> {
    return this.request('/send', { draftId }, signal)
  }

  sendBatch(draftIds: string[], signal?: AbortSignal): Promise<CalendarJobBatch> {
    return this.request('/send-batch', { draftIds }, signal)
  }

  async waitBatch(batch: CalendarJobBatch, signal?: AbortSignal): Promise<CalendarJobBatch> {
    return calendarBatch(await Promise.all(batch.jobs.map((job) => this.wait(job, signal))))
  }

  get(id: string, signal?: AbortSignal): Promise<CalendarJob> {
    return this.request(`/jobs/${encodeURIComponent(id)}`, undefined, signal)
  }

  approval(id: string, operation: 'schedule' | 'update', signal?: AbortSignal): Promise<CalendarApproval> {
    return this.request(`/drafts/${encodeURIComponent(id)}/approval?operation=${operation}`, undefined, signal)
  }

  prepareUpdate(request: CalendarUpdateRequest, signal?: AbortSignal): Promise<CalendarUpdatePreparation> {
    return this.request('/updates/prepare', request, signal)
  }

  reviewUpdate(review: CalendarUpdateReview, signal?: AbortSignal): Promise<CalendarUpdatePreparation> {
    return this.request('/updates/review', review, signal)
  }

  update(draftId: string, signal?: AbortSignal): Promise<CalendarJob> {
    return this.request('/update', { draftId }, signal)
  }

  async wait(job: CalendarJob, signal?: AbortSignal): Promise<CalendarJob> {
    const deadline = calendarInstant(instantNow()) + 360_000
    while ((job.state === 'creating' || job.state === 'updating') && calendarInstant(instantNow()) < deadline) {
      await delay(this.pollIntervalMs, undefined, { signal })
      job = await this.get(job.id, signal)
    }
    return job
  }
}
