import * as path from 'node:path'
import type { TranscriptRun } from '#commands/all/audio/transcript/lib/transcriptRun.ts'
import { CommandPlatform, CommandResult } from '#commands/mod.ts'
import type { CommandArgs } from '#commands/mod.ts'
import { typedWhen } from '#lib/journal/typedWhen.ts'
import { isMiscJournalType, journalTypeAssignments, selectedJournalTypes } from '#lib/journal/typeSelection.ts'
import { createDayFile } from '#lib/nbfs/createDayFile.ts'
import { copyToDayAttachments } from '#lib/notebook/attachments.ts'
import { autoRelMessage, mergeRel, scopeRel } from '#lib/notebook/enrich/autoRel.ts'
import { autoTagMessage } from '#lib/notebook/enrich/autoTag.ts'
import { readOptional, withLock } from '#lib/outbox/files.ts'
import openEditor from '#lib/shell/openEditor.ts'
import slugify from '#lib/string/slugify.ts'
import { AboutMeDocument } from '#shared/models/AboutMe/mod.ts'
import JournalDocument from '#shared/models/Journal/document/mod.ts'
import { JournalTypes } from '#shared/models/Journal/mod.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { Instant, instantNow, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { groupByType, groupIntoBuckets, journalTypeMenu } from './groupSections.ts'
import { polishSections } from './polishSections.ts'
import { organizeRecording, type RecordingSections } from './recordedSections.ts'
import {
  type BodySection,
  buildEntryMarkdown,
  type EntryGroup,
  mergeGroupsByType,
  validateGroups,
} from './splitSections.ts'
import { summarizeJournals } from './summaries.ts'

const ENRICH = { mediums: ['journal'], kind: 'journal entry', maxTags: 5 }

/** What the journal was recorded as; a transcript arrives with its words already written. */
export type RecordedJournalKind = 'Audio' | 'Video' | 'Transcript'

/** Kept with the transcription until all entries have been published. Never stored in journal frontmatter. */
export interface RecordedJournalState {
  kind: RecordedJournalKind
  when: string
  /** The person chose `when`, at Start or in the type review; a later Start that only proposes a time keeps it. */
  whenStated?: boolean
  stamp: string
  recording: RecordingSections
  menu?: { name: string; count: number }[]
  suggested?: EntryGroup[]
  selected?: string[]
  assignments?: Record<string, string | null>
  groups?: EntryGroup[]
  polished?: BodySection[]
  named?: boolean
  attachment?: string
  entries?: { file: string; content: string; written: boolean }[]
}

export interface RecordedJournalOptions {
  kind: RecordedJournalKind
  source: string
  cleanedText: string
  rel: string[]
  when: PlainDateTime
  /** The person gave `when`; otherwise it was worked out from the recording or the file. */
  whenStated?: boolean
  /** Where a worked-out `when` came from, in plain words for the type review: "from the video" */
  whenNote?: string
  run: TranscriptRun
  context: CommandArgs['context']
  split?: string
  types?: string[]
  reviewTypes?: boolean
  noAutoTag?: boolean
  noAutoRel?: boolean
}

const defaults = {
  now: () => Instant.from(instantNow()),
  organize: organizeRecording,
  menu: journalTypeMenu,
  suggest: groupByType,
  group: groupIntoBuckets,
  polish: polishSections,
  name: summarizeJournals,
  tags: autoTagMessage,
  rel: autoRelMessage,
  scope: scopeRel,
}

/** New notebooks have a useful menu; existing notebooks retain their custom types. */
export function recordingTypeMenu(observed: { name: string; count: number }[]) {
  const menu = observed.filter(({ name }) => !['audio', 'video', 'transcript', 'misc'].includes(name.toLowerCase()))
  const key = (name: string) => name.replaceAll(' ', '-').toLowerCase()
  const known = new Set(menu.map(({ name }) => key(name)))
  return [
    ...menu,
    ...JournalTypes.filter((name) => name !== 'Misc' && !known.has(key(name))).map((name) => ({ name, count: 0 })),
  ]
}

/** The owner's first name from About me, so entry summaries say who spoke. */
async function ownerName(file: string): Promise<string> {
  const profile = await readOptional(file).catch(() => undefined)
  return AboutMeDocument.fromMarkdown(profile ?? '').firstName
}

function validGroups(groups: EntryGroup[], count: number) {
  const error = validateGroups(groups, count)
  if (error) throw new Error(`The journal split could not be used (${error}). Retry to organize it again.`)
  return [...groups].sort((a, b) => Math.min(...a.sections) - Math.min(...b.sections))
}

const typeKey = (name: string) => name.replaceAll(' ', '-').toLowerCase()

/**
 * When re-bucketing because an extra type was added, fold any unplaced sections
 * into the checked type the user explicitly assigned their topic to instead of
 * creating an unexpected Misc journal.
 */
function remapRemainder(
  groups: EntryGroup[],
  suggested: EntryGroup[],
  assignments: Record<string, string | null>,
): EntryGroup[] {
  const sectionOwner = new Map<number, EntryGroup>()
  for (const group of suggested) {
    for (const index of group.sections) sectionOwner.set(index, group)
  }
  const output: EntryGroup[] = []
  for (const group of groups) {
    if (group.journalType) {
      output.push(group)
      continue
    }
    const buckets = new Map<string, { type: string | undefined; sections: number[]; summaries: Set<string> }>()
    for (const index of group.sections) {
      const owner = sectionOwner.get(index)
      const ownerKey = owner ? (owner.journalType ?? 'Misc') : undefined
      const assigned = ownerKey && Object.hasOwn(assignments, ownerKey) ? assignments[ownerKey] : undefined
      const targetType = assigned && !isMiscJournalType(assigned) ? assigned : undefined
      const bucketKey = targetType ? typeKey(targetType) : ''
      const entry = buckets.get(bucketKey) ?? { type: targetType, sections: [], summaries: new Set<string>() }
      entry.sections.push(index)
      if (targetType && owner?.summary) entry.summaries.add(owner.summary)
      else if (group.summary) entry.summaries.add(group.summary)
      buckets.set(bucketKey, entry)
    }
    for (const entry of buckets.values()) {
      output.push({
        title: entry.type ?? group.title,
        summary: [...entry.summaries].join(' ') || group.summary,
        sections: entry.sections,
        journalType: entry.type,
      })
    }
  }
  return output
}

/** What is saved beside the entries: the recording, or the transcript that stands in for one. */
function retained(kind: RecordedJournalKind): string {
  return kind === 'Transcript' ? 'transcript' : 'recording'
}

export function recordedJournalPlan(kind: RecordedJournalKind, split?: string) {
  return [
    ...(kind === 'Video' ? [{ id: 'extract-audio', label: 'Extracting audio' }] : []),
    ...(kind === 'Transcript' ? [] : [{ id: 'transcribe', label: 'Transcribing' }]),
    { id: 'names', label: 'Checking names' },
    { id: 'sections', label: 'Organizing the journal' },
    ...(split ? [{ id: 'journal-types', label: 'Choosing journal types' }] : []),
    { id: 'polish', label: 'Polishing the writing' },
    { id: 'journal-summary', label: 'Naming the journal entries' },
    { id: 'file', label: `Saving journals and ${retained(kind)}` },
  ]
}

/** Audio, video and transcripts share the corrected-text → types → entries → retained source pipeline. */
export async function fileRecordedJournal(
  options: RecordedJournalOptions,
  dependencies = defaults,
): Promise<CommandResult<{ files: string[] }>> {
  const { context, run } = options
  const { output, config, signal } = context
  let state: RecordedJournalState | undefined
  try {
    return await withLock(
      `${run.dir}.journal.lock`,
      async () => {
        signal?.throwIfAborted()
        state = (await run.get('journal'))?.data
        if (state && state.kind !== options.kind)
          throw new Error('This recording has an unfinished journal import of another kind. Finish it or Start over.')
        if (!state) {
          output.stage('sections', 'Organizing the journal')
          const recording = await dependencies.organize(options.cleanedText, signal)
          // Allocate the attachment's timestamp once, independently of the filing date.
          const created = dependencies
            .now()
            .toZonedDateTimeISO(context.notebookNow.timezone)
            .toPlainDateTime()
            .toString({ smallestUnit: 'second' })
          state = {
            kind: options.kind,
            when: options.when.toString(),
            ...(options.whenStated ? { whenStated: true } : {}),
            stamp: created.replace('T', '_').replaceAll(':', ''),
            recording,
          }
          await run.put('journal', state)
        } else if (!state.attachment && !state.entries?.length) {
          // Nothing is saved yet, so a retry files at its own time: one the
          // person states always, a proposed one unless they chose the saved time.
          const when = options.when.toString()
          if (
            (options.whenStated || !state.whenStated) &&
            (when !== state.when || Boolean(options.whenStated) !== Boolean(state.whenStated))
          ) {
            state.when = when
            state.whenStated = options.whenStated ? true : undefined
            await run.put('journal', state)
          }
        } else if (options.whenStated && options.when.toString() !== state.when) {
          output.log(`Kept ${state.when}: journals from this recording are already saved for that day.`)
        }
        const capture = state
        const persist = () => run.put('journal', capture)
        const { sections } = capture.recording
        const allSections = sections.map((_, index) => index)
        const whole = (type?: string): EntryGroup[] => [
          {
            title: capture.recording.title,
            summary: capture.recording.summary,
            sections: allSections,
            journalType: type,
          },
        ]
        if (!capture.groups) {
          if (options.split) {
            output.stage('journal-types', 'Choosing journal types')
            capture.menu ??= recordingTypeMenu(await dependencies.menu())
            if (!capture.suggested) {
              const suggestion = await dependencies.suggest(
                sections,
                capture.menu,
                sections.reduce((sum, section) => sum + section.words, 0),
                await ownerName(config.FILE_ABOUT_ME),
              )
              if (suggestion.error) throw new Error(suggestion.error)
              capture.suggested = mergeGroupsByType(validGroups(suggestion.groups, sections.length))
              await persist()
            }
            if (!capture.selected) {
              const hasTyped = capture.suggested.some((group) => Boolean(group.journalType))
              const hasUntyped = capture.suggested.some((group) => !group.journalType)
              const initial =
                options.split === 'auto'
                  ? hasTyped
                    ? [...new Set(capture.suggested.map((group) => group.journalType ?? 'Misc'))]
                    : []
                  : options.split
                      .split(',')
                      .map((type) => type.trim())
                      .filter(Boolean)
              if (options.reviewTypes && context.prompt.interactive) {
                const menu =
                  hasTyped && hasUntyped && !capture.menu.some((entry) => typeKey(entry.name) === 'misc')
                    ? [...capture.menu, { name: 'Misc', count: 0 }]
                    : capture.menu
                const order = new Map(initial.map((name, index) => [name, index]))
                const choices = [...menu].sort(
                  (a, b) =>
                    (order.get(a.name) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.name) ?? Number.MAX_SAFE_INTEGER),
                )
                const choiceNames = choices.map(({ name }) => name)
                const answer = await context.prompt.multiselectAt({
                  message: 'Choose journal types',
                  initial,
                  options: choices.map(({ name }) => ({
                    value: name,
                    label: name.replaceAll('-', ' '),
                    hint: capture.suggested!.find((group) => (group.journalType ?? 'Misc') === name)?.summary,
                  })),
                  when: capture.when,
                  whenNote: capture.whenStated ? 'yours' : (options.whenNote ?? 'suggested'),
                })
                signal?.throwIfAborted()
                if (answer === null) throw new Error('Journal type selection was cancelled. Start again to continue.')
                const selected = selectedJournalTypes(answer.values, choiceNames)
                const assignments = journalTypeAssignments(answer.assignments, choiceNames)
                const when = typedWhen(answer.when)
                if (when === null)
                  throw new Error(
                    `“${String(answer.when)}” is not a date and time like ${capture.when}. Start again to continue.`,
                  )
                if (when !== capture.when) {
                  capture.when = when
                  capture.whenStated = true
                }
                capture.selected = selected
                capture.assignments = assignments
              } else capture.selected = initial
              await persist()
            }
            const detected = [
              ...new Set(capture.suggested.flatMap((group) => (group.journalType ? [group.journalType] : []))),
            ]
            if (!capture.selected.length) {
              capture.groups = whole('Misc')
            } else if (capture.assignments) {
              const assignedKeys = new Set<string>()
              let coveredAllSuggested = capture.suggested.length > 0
              for (const group of capture.suggested) {
                const ownerKey = group.journalType ?? 'Misc'
                if (!Object.hasOwn(capture.assignments, ownerKey)) {
                  coveredAllSuggested = false
                  continue
                }
                const destination = capture.assignments[ownerKey]
                if (!isMiscJournalType(destination)) assignedKeys.add(typeKey(destination!))
              }
              const buckets = capture.selected.filter((type) => !isMiscJournalType(type))
              const extraSelected = buckets.filter((type) => !assignedKeys.has(typeKey(type)))
              if (coveredAllSuggested && extraSelected.length === 0) {
                const mapped = capture.suggested.map((group) => {
                  const ownerKey = group.journalType ?? 'Misc'
                  const destination = capture.assignments![ownerKey]
                  const journalType = isMiscJournalType(destination) ? undefined : destination!
                  return {
                    ...group,
                    journalType,
                    title:
                      group.journalType && journalType === group.journalType
                        ? group.title
                        : (journalType ?? group.title),
                  }
                })
                capture.groups = mergeGroupsByType(validGroups(mapped, sections.length))
                if (capture.groups.length === 1 && capture.groups[0].sections.length === sections.length) {
                  capture.groups[0].title = capture.recording.title || capture.groups[0].title
                }
              } else if (!buckets.length) {
                capture.groups = whole('Misc')
              } else {
                const grouped = await dependencies.group(
                  sections,
                  buckets,
                  sections.reduce((sum, section) => sum + section.words, 0),
                  await ownerName(config.FILE_ABOUT_ME),
                )
                if (grouped.error) throw new Error(grouped.error)
                const typed = validGroups(grouped.groups, sections.length).map((group) => ({
                  ...group,
                  journalType: buckets.find((type) => type.toLowerCase() === group.title.toLowerCase()),
                }))
                capture.groups = mergeGroupsByType(remapRemainder(typed, capture.suggested, capture.assignments))
              }
            } else if (
              capture.selected.length === detected.length &&
              detected.every((type) => capture.selected!.includes(type))
            ) {
              capture.groups = capture.suggested
            } else {
              const grouped = await dependencies.group(
                sections,
                capture.selected,
                sections.reduce((sum, section) => sum + section.words, 0),
                await ownerName(config.FILE_ABOUT_ME),
              )
              if (grouped.error) throw new Error(grouped.error)
              capture.groups = mergeGroupsByType(
                validGroups(grouped.groups, sections.length).map((group) => ({
                  ...group,
                  journalType: capture.selected!.find((type) => type.toLowerCase() === group.title.toLowerCase()),
                })),
              )
            }
          } else capture.groups = whole(options.types?.[0] ?? (options.kind === 'Video' ? 'Video' : 'Misc'))
          await persist()
        }
        signal?.throwIfAborted()
        output.stage('polish', 'Polishing the writing')
        if (!capture.polished) {
          const polished = await dependencies.polish(sections, signal)
          signal?.throwIfAborted()
          if (polished.fallbackCount > 0) {
            output.log(
              `Kept the original transcript text for ${polished.fallbackCount} of ${sections.length} section${sections.length === 1 ? '' : 's'}.`,
            )
          }
          capture.polished = polished.sections
          await persist()
        }
        const bodySections = capture.polished
        signal?.throwIfAborted()
        output.stage('journal-summary', 'Naming the journal entries')
        if (!capture.named) {
          const entries = capture.groups.map((group, index) => ({
            fileName: String(index),
            content: group.sections.map((i) => bodySections[i].body).join('\n\n'),
          }))
          try {
            const summaries = await dependencies.name(entries, signal)
            for (const [index, group] of capture.groups.entries()) {
              const title = summaries.find((summary) => summary.fileName === String(index))?.summary.trim()
              if (title) group.title = title.replace(/[\r\n]+/g, ' ')
            }
          } catch (error) {
            signal?.throwIfAborted()
            output.log(`Using the section titles for naming: ${error instanceof Error ? error.message : String(error)}`)
          }
          for (const group of capture.groups) {
            if (!group.title || group.title === group.journalType)
              group.title = bodySections[group.sections[0]].heading || 'Recorded Journal'
          }
          capture.named = true
          await persist()
        }
        const when = new PlainDateTime(capture.when)
        output.stage('file', `Saving journals and ${retained(options.kind)}`)
        signal?.throwIfAborted()
        if (!capture.attachment) {
          const slug =
            slugify(capture.recording.title || 'Recorded Journal', { preserveCase: true, suggestedLength: 70 }) ||
            'Recorded-Journal'
          const kept = await copyToDayAttachments({
            sourcePath: options.source,
            attachmentsRoot: config.DIR_DAY_ATTACHMENTS,
            day: when.plainDate,
            fileName: `${capture.stamp}_${slug}${path.extname(options.source).toLowerCase()}`,
          })
          if (!kept)
            throw new Error(
              `The ${retained(options.kind)} could not be retained. The journal import is kept for retry.`,
            )
          capture.attachment = kept.attachment.file
          await persist()
        }
        capture.entries ??= []
        for (const [index, group] of capture.groups.entries()) {
          signal?.throwIfAborted()
          let entry = capture.entries[index]
          if (!entry) {
            const type = group.journalType ?? 'Misc'
            const h1 = `# **${type}: ${when.date} - ${when.plainDate.dayShort} - ${when.time}**`
            const markdown = buildEntryMarkdown(h1, group, bodySections)
            const enrichment = {
              summary: group.title,
              body: group.sections.map((i) => bodySections[i].body).join('\n\n'),
            }
            const [tags, rel, scoped] = await Promise.all([
              options.noAutoTag ? undefined : dependencies.tags(enrichment, ENRICH),
              options.noAutoRel ? undefined : dependencies.rel(enrichment, ENRICH),
              options.noAutoRel || capture.groups.length === 1 || !options.rel.length
                ? undefined
                : dependencies.scope(options.rel, enrichment, {
                    kind: ENRICH.kind,
                    elsewhere: bodySections
                      .filter((_, i) => !group.sections.includes(i))
                      .map((section) => section.heading),
                  }),
            ])
            signal?.throwIfAborted()
            const doc = JournalDocument.fromMarkdown(markdown)
            doc.yaml['summary'] = group.title
            doc.yaml['rel'] = mergeRel(scoped ?? options.rel, rel)
            doc.yaml['tags'] = String(
              TagSet.fromString(
                [`Journal/${options.kind}`, `Journal/${type.replaceAll(' ', '-')}`, tags].filter(Boolean).join('; '),
              ),
            )
            doc.yaml['attachments'] = [{ file: capture.attachment }]
            const slug = slugify(group.title, { preserveCase: true, suggestedLength: 70 }) || 'Recorded-Journal'
            const typeSlug = slugify(type, { preserveCase: true }) || 'Misc'
            entry = {
              // The day directory already dates the journal; its name identifies the type and subject.
              file: path.join(config.DIR_TIME, dayDir(when.plainDate), 'journal', `${typeSlug}_${slug}.md`),
              content: doc.toMarkdown(),
              written: false,
            }
            // Allocate before publishing so a crash between file creation and checkpointing can recover it.
            const base = entry.file.replace(/\.md$/, '')
            for (let n = 2; (await readOptional(entry.file)) !== undefined; n++) entry.file = `${base}-${n}.md`
            capture.entries.push(entry)
            await persist()
          }
          if (!entry.written) {
            const base = entry.file.replace(/\.md$/, '')
            let suffix = 2
            while (!(await createDayFile(entry.file, entry.content))) {
              if ((await readOptional(entry.file)) === entry.content) break
              entry.file = `${base}-${suffix++}.md`
              await persist()
            }
            entry.written = true
            await persist()
          }
          output.tick(index + 1, capture.groups.length, 'journals')
        }
        const files = capture.entries.map((entry) => entry.file)
        signal?.throwIfAborted()
        await run.clear()
        for (const file of files) output.log(`Created ${path.relative(config.DIR_BASE, file)}`)
        if (context.platform === CommandPlatform.Console)
          openEditor(files.map((file) => ({ file, line: 1, column: 0 })))
        return CommandResult.success({ files })
      },
      false,
    )
  } catch (error) {
    return CommandResult.fail(error instanceof Error ? error.message : String(error), {
      files: state?.entries?.filter((entry) => entry.written).map((entry) => entry.file) ?? [],
    })
  }
}
