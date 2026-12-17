import { createHash } from 'node:crypto'
import type { ResearchProgress } from '#universal/ai/researchProgress.ts'
import { REPEAT_NOTE } from './repetitionGuard.ts'

// Only a sustained run of lookups can earn additional rounds. A successful write, a
// plan update or a tool we know nothing about is never evidence for continuing.
const searches = new Set([
  'web_search',
  'find_chats',
  'find_downloads',
  'google_email_search',
  'google_find',
  'notion_find',
  'notebook_query',
  'people_by_org',
  'list_directory',
])
const reads = new Set([
  'web_fetch',
  'read_chat',
  'read_file',
  'read_image',
  'google_email_read',
  'google_read',
  'google_calendar_events',
  'notion_read',
  'notebook_read',
  'slack_read_channel',
  'slack_read_dm',
  'slack_read_thread',
  'ai_research',
  'legal_review',
])
const lookup = (name: string) => searches.has(name) || reads.has(name)
const WINDOW = 10

/** Compare results across rephrased queries, including overlapping or reordered search pages. */
function findings(name: string, output: unknown): unknown[] {
  if (!output) return []
  if (typeof output === 'string') {
    const text = output.replace(`\n\n(${REPEAT_NOTE})`, '').trim()
    return !text || /^(error:|no (results|matches|records)\b)/i.test(text) ? [] : [text]
  }
  if (Array.isArray(output)) return output.flatMap((item) => findings(name, item))
  if (typeof output !== 'object') return []
  const row = output as Record<string, unknown>
  if (
    row.error ||
    row.ok === false ||
    row.success === false ||
    row.repeated ||
    row.status === 'error' ||
    row.status === 'fail'
  )
    return []
  for (const key of ['results', 'threads', 'chats', 'messages', 'entries', 'matches', 'events']) {
    if (Array.isArray(row[key])) return findings(name, row[key])
  }
  if (searches.has(name)) {
    if (name === 'people_by_org' && Array.isArray(row.people) && row.people.length) return findings(name, row.people)
    if (Array.isArray(row.files)) return findings(name, row.files)
    const id = row.url || row.threadId || row.id || row.path
    if (id) return [id]
  }
  if (name === 'ai_research' && Array.isArray(row.sources)) return findings(name, row.sources)
  for (const key of ['text', 'markdown', 'content', 'body', 'snippet', 'digest']) {
    if (typeof row[key] === 'string') return findings(name, row[key])
  }
  const data = Object.entries(row).filter(
    ([key, value]) =>
      !['query', 'timing', 'success', 'ok', 'timestamp', 'next', 'offset'].includes(key) && Boolean(value),
  )
  return data.length ? [data.sort(([a], [b]) => a.localeCompare(b))] : []
}

interface Round {
  research: boolean
  fresh: boolean
  leads: boolean
}

/** One tracker per chat turn, including all its approval continuations. Only counts leave the engine. */
export class ResearchTracker {
  private readonly seen = new Set<string>()
  private readonly calls = new Set<string>()
  private readonly recent: Round[] = []
  private rounds = 0
  private researchRounds = 0
  private lookups = 0
  private inFlight = false
  private requested = false
  snapshot?: ResearchProgress

  constructor(private readonly publish?: (progress: ResearchProgress) => void) {}

  get wrapping() {
    return this.requested
  }

  wrapUp(id: string): boolean {
    if (!this.snapshot || id !== this.snapshot.id || this.snapshot.phase === 'done') return false
    if (this.snapshot.phase === 'researching') {
      this.requested = true
      this.update('wrapping')
    }
    return true
  }

  start(name: string, callId: string) {
    if (this.calls.has(callId)) return
    this.calls.add(callId)
    this.inFlight = true
    if (lookup(name)) this.lookups++
    if (
      this.snapshot ||
      (lookup(name) &&
        (this.researchRounds >= 2 || this.lookups >= 5 || name === 'ai_research' || name === 'legal_review'))
    )
      this.update(this.snapshot?.phase ?? 'researching')
  }

  endStep(calls: { toolName: string }[], results: { toolName: string; output: unknown }[]) {
    if (!calls.length || (this.wrapping && !this.inFlight)) return
    this.inFlight = false
    this.rounds++
    const research = calls.every((call) => lookup(call.toolName))
    if (research) this.researchRounds++
    let fresh = false
    let leads = false
    for (const { toolName, output } of results) {
      if (!lookup(toolName)) continue
      for (const item of findings(toolName, output)) {
        const key = createHash('sha256').update(JSON.stringify(item)).digest('hex')
        if (this.seen.has(key)) continue
        this.seen.add(key)
        fresh = true
        if (searches.has(toolName)) leads = true
      }
    }
    this.recent.push({ research, fresh, leads })
    if (this.recent.length > WINDOW) this.recent.shift()
    if (this.snapshot) this.update(this.snapshot.phase)
  }

  get sustained() {
    // An occasional supporting step (such as a plan update) doesn't erase
    // nine rounds of research. Other kinds of work retain the normal budget.
    return this.recent.length === WINDOW && this.recent.filter((round) => round.research).length >= 8
  }

  get stalled() {
    return this.sustained && !this.recent.some((round) => round.fresh)
  }

  get checkpoint() {
    return this.sustained && this.rounds % WINDOW === 0
  }

  writing() {
    if (this.snapshot) this.update('writing')
  }

  finish(success: boolean) {
    if (success && this.snapshot) this.update('done')
    else this.snapshot = undefined
    this.requested = false
    this.seen.clear()
    this.calls.clear()
  }

  private update(phase: ResearchProgress['phase']) {
    // Allow a reading pass for each recent batch of new leads, a cross-check and
    // the answer. Revise as searches give way to reads. Never use this to stop.
    const leads = this.recent.filter((round) => round.leads).length
    const remainingBatches = phase === 'researching' ? 1 + leads : Number(phase === 'wrapping' && this.inFlight)
    const estimated = this.rounds + remainingBatches + 1
    this.snapshot = {
      id: this.snapshot?.id ?? crypto.randomUUID(),
      phase,
      completed: phase === 'done' ? estimated : this.rounds,
      estimated,
      calls: this.calls.size,
    }
    this.publish?.(this.snapshot)
  }
}
