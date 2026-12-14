/**
 * Write core for decision creation — shared by the decisions:new interview
 * and the ai:chat creation tools, so every transport produces identical
 * files, day items, and collision behavior.
 */

import * as path from 'node:path'
import { DIR_DECISIONS } from '#config'
import { withDayWrite, writeDayItems } from '#lib/nbfs/mod.ts'
import { mergeRel } from '#lib/notebook/enrich/autoRel.ts'
import type { WorkstreamStorageConfig } from '#lib/workstreams/storagePaths.ts'
import { exists, outputFile, readTextFile } from '#shared/fs/mod.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { relWithReasons } from '#shared/models/Markdown/Document/relationships.ts'
import type TagSet from '#shared/models/TagSet/mod.ts'
import { PlainDate, PlainDateTime, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { firstStepTodo } from './firstStep.ts'
import { fileDecision } from './settle.ts'

export class SlugCollisionError extends Error {}

/**
 * Mirror of DecisionDocument's target parsing ("YYYY-MM-DD" or
 * "YYYY-MM-DD HH:MM") — a value that fails here would be written to YAML
 * only to silently read back as undefined ever after.
 */
export function isParseableTarget(value: string): boolean {
  try {
    if (value.includes(' ')) new PlainDateTime(value)
    else new PlainDate(value)
    return true
  } catch {
    return false
  }
}

/**
 * Parse when a decision was made or first came up: "YYYY-MM-DD HH:MM", or a
 * date alone when no time is known. A bare date reads as noon, so the record
 * never sits at the edge of its day.
 */
export function parseDecisionMoment(value: string): PlainDateTime | undefined {
  const text = value.trim()
  try {
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return new PlainDateTime(`${new PlainDate(text).ymd} 12:00`)
    if (/^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$/.test(text)) return new PlainDateTime(text)
  } catch {
    // Not a real date or time
  }
  return undefined
}

export interface WriteDecisionInput {
  /** Slugified file/entity name — the caller owns slug derivation */
  name: string
  title: string
  /** Markdown narrative for the document body */
  context: string
  desiredOutcomes: string
  /** Pre-validated "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" */
  target?: string
  /**
   * The decision as made. Presence means the decision was already settled:
   * it lands in decided/ with the Decision section filled and decided
   * stamped, instead of joining the pending queue.
   */
  decision?: string
  /**
   * The made decision still binds what the person does (a rule, a freeze, a
   * quit): it lands in in-force/ with the flag set instead of decided/.
   * Means nothing without `decision`.
   */
  inForce?: boolean
  /**
   * The one action that puts the made call in motion. It is kept on the decision and goes on the day's to-dos as a
   * link to the decision; checking it off there marks the decision actioned. Means nothing without `decision`.
   */
  firstStep?: string
  /**
   * More of the record, as Markdown sections starting at `## `: options
   * weighed, what is expected, rules set ahead of time. Written between
   * Desired Outcomes and Decision.
   */
  record?: string
  /**
   * The open decision this call settles. Its file is replaced by the new one,
   * and the decision keeps the day it first came up: `now` is when it was made.
   */
  settles?: { file: string; identified: ZonedDateTime; expected: string }
  tags?: TagSet
  /** Entity references (rel: vocabulary), pre-validated by the caller */
  rel?: string[]
  /**
   * The moment the decision belongs to — identified, created, path, and day
   * item all key off it. Notebook now, unless the decision was made earlier.
   */
  now: ZonedDateTime
  /**
   * The day the document is written, when that is later than `now`: a
   * decision recorded after the fact keeps its own day in `created`, and
   * `updated` says when the file was written.
   */
  recorded?: PlainDate
  /** Day-item collection, e.g. "Professional Complete" */
  category: string
}

export interface WriteDecisionResult {
  file: string
  markdown: string
  dayItem: string
  /** Set when the day item could not be written (the document itself succeeded) */
  dayItemWarning?: string
}

/**
 * Create the decision document — under pending/ for an open decision, under
 * decided/ when the call was already made, or under in-force/ when that made
 * call still binds what the person does — refuse slug collisions,
 * and record the day item. With `settles`, the made call takes the place of
 * the open decision's file. Directory overrides exist for tests only.
 */
export async function writeDecision(
  input: WriteDecisionInput,
  dirs: { decisionsDir?: string; timeDir?: string; trashDir?: string } = {},
): Promise<WriteDecisionResult> {
  const decisionsDir = dirs.decisionsDir ?? DIR_DECISIONS
  const { now } = input

  // A made call is filed as decided — it never passes through pending
  const madeCall = input.decision?.trim() || undefined
  const inForce = Boolean(madeCall && input.inForce)
  const status = inForce ? DecisionDocument.IN_FORCE_DIR : madeCall ? 'decided' : 'pending'

  const year = now.plainDateTime.plainDate.year
  const month = String(now.plainDateTime.plainDate.month).padStart(2, '0')
  const file = path.join(decisionsDir, String(year), status, month, `${input.name}.md`)

  if (await exists(file)) {
    throw new SlugCollisionError(`A decision named "${input.name}" already exists this month: ${file}`)
  }

  let doc = DecisionDocument.create({
    name: input.name,
    identified: input.settles?.identified ?? now,
    target: input.target,
    title: input.title,
    context: input.context,
    desiredOutcomes: input.desiredOutcomes,
    record: input.record,
    decision: madeCall,
    decided: madeCall ? now : undefined,
    inForce,
    firstStep: madeCall ? input.firstStep?.trim() || undefined : undefined,
    tags: input.tags,
    rel: input.settles
      ? relWithReasons(input.rel, DecisionDocument.fromMarkdown(input.settles.expected).relationships)
      : input.rel,
  })
  if (input.recorded && input.recorded.ymd !== now.plainDateTime.plainDate.ymd) {
    doc = doc.updateYaml({ updated: input.recorded.ymd })
  }
  // A settled decision keeps the day it came up as `created`; `updated` is the day it was made.
  if (input.settles) doc = doc.updateYaml({ updated: now.plainDateTime.plainDate.ymd })

  const markdown = doc.toMarkdown()
  if (input.settles) await fileDecision(input.settles.file, input.settles.expected, file, markdown, dirs.trashDir)
  else await outputFile(file, markdown)

  return { file, markdown, ...(await logDecision(input, dirs.timeDir)) }
}

/** The call belongs to its own day. A first step still to take belongs to the day it is recorded. */
export async function logDecision(
  input: Pick<WriteDecisionInput, 'now' | 'recorded' | 'decision' | 'name' | 'title' | 'category' | 'firstStep'>,
  timeDir?: string,
  locks?: WorkstreamStorageConfig,
): Promise<{ dayItem: string; dayItemWarning?: string }> {
  const { now } = input
  const add = (day: PlainDate, list: string, text: string) => {
    const write = () => writeDayItems(day, list, text, { timeDir })
    return locks ? withDayWrite(locks, day.ymd, write) : write()
  }
  const madeCall = input.decision?.trim()
  const verb = madeCall ? 'Decided' : 'Identified'
  const dayItem = `${now.plainDateTime.time} > decisions/${input.name} -> ${verb} | ${input.title}`
  let dayItemWarning: string | undefined
  try {
    await add(now.plainDateTime.plainDate, input.category, dayItem)
  } catch (err) {
    dayItemWarning = `Could not log “${input.title}” on ${now.plainDateTime.plainDate.ymd}: ${(err as Error).message}`
  }
  // The first step goes on the day the decision is written, as a link back to it.
  const step = madeCall ? input.firstStep?.trim() : undefined
  if (step) {
    const todos = input.category.endsWith(' Complete')
      ? input.category.replace(/ Complete$/, ' Todos')
      : `${input.category} Todos`
    try {
      await add(input.recorded ?? now.plainDateTime.plainDate, todos, firstStepTodo(step, input.name))
    } catch (err) {
      dayItemWarning = [dayItemWarning, `Could not add “${step}” to today’s to-dos: ${(err as Error).message}`]
        .filter(Boolean)
        .join(' ')
    }
  }

  return { dayItem, dayItemWarning }
}

export interface UpdateOpenDecisionInput {
  /** The open decision's file */
  file: string
  title: string
  context: string
  desiredOutcomes: string
  /** More of the record, as Markdown sections starting at `## ` */
  record?: string
  /** The day to decide by, "YYYY-MM-DD"; null clears it, and left out it stays as it is */
  target?: string | null
  /** References to add; the ones the file has stay, first */
  rel?: string[]
  /** The day of this write, for `updated` */
  today: PlainDate
  /**
   * The file's text as the caller last wrote it. A file that reads differently was changed by hand since,
   * and is left alone.
   */
  expected?: string
}

/**
 * Rewrite an open decision in place with its record as it stands, for a decision being worked through over
 * several sittings. Its name, the day it came up, its tags and its references are kept. A decision already
 * made is refused: its record is history.
 */
export async function updateOpenDecision(
  input: UpdateOpenDecisionInput,
): Promise<{ markdown: string; changed: boolean; edited: boolean }> {
  const current = await readTextFile(input.file)
  if (input.expected !== undefined && current !== input.expected)
    return { markdown: current, changed: false, edited: true }
  const open = DecisionDocument.fromMarkdown(current)
  if (!open.isPending) throw new Error(`The decision "${open.name}" is already made.`)
  const target = input.target === undefined ? open.target : (input.target ?? undefined)
  const markdown = DecisionDocument.create({
    name: open.name,
    identified: open.identified,
    target,
    title: input.title,
    context: input.context,
    desiredOutcomes: input.desiredOutcomes,
    record: input.record,
    tags: open.tags.size ? open.tags : undefined,
    rel: relWithReasons(mergeRel([...open.rel], input.rel), open.relationships),
  })
    .updateYaml({ updated: input.today.ymd })
    .toMarkdown()
  if (markdown === current) return { markdown, changed: false, edited: false }
  await outputFile(input.file, markdown)
  return { markdown, changed: true, edited: false }
}
