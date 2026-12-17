import * as marked from 'marked'
import ItemList from '#shared/models/Markdown/ItemList/mod.ts'
import ListDocument, { type ModificationOptions } from '#shared/models/Markdown/ListDocument/mod.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import { actionKindRel } from '#shared/nbfs/mod.ts'
import { parse as parseYAML } from '#shared/yaml/mod.ts'
import durationStringToHours from '#universal/dates/durationStringToHours.ts'
import { hoursToDurationString } from '#universal/dates/mod.ts'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { extractMeetings } from './meetings.ts'

export interface DayConstructorOptions {
  yaml?: string | Record<string, unknown>
  day?: PlainDate
  markdown?: string
}

export interface AddDayItemOptions extends ModificationOptions {
  category?: string // default 'Professional'
}

export interface AddCompleteItemOptions extends AddDayItemOptions {
  time: string // prepends "HH:MM > " to the item
  length?: string // how long it took, attached to the time: "HH:MM(4h) > "
}

/** A reference to a document linked from a Complete item */
export interface DocumentRef {
  time: string // HH:MM format
  path: string // relative path from day directory
  title: string // link text
}

/** A reference to a Complete item with its parsed components */
export interface CompleteItemRef {
  key: string // "17:08 > Sam to #mna-atlas-closing-integration Slack"
  link: string // "[summary](actions/messages/slack_Kevin....md)"
  path: string // "actions/messages/slack_Kevin....md"
  title: string // "summary text"
  raw: string // full item string
}

export default class DayDocument extends ListDocument {
  private readonly _day: PlainDate | undefined
  private _ymd = ''

  /** Preferred key order for day document YAML frontmatter */
  static override yamlKeyOrder = ['started', 'ended', 'location', 'tz']

  constructor({ yaml, day, markdown }: DayConstructorOptions) {
    if (markdown === undefined) {
      day ??= PlainDate.today()
      const ymd = day.ymd
      const dayWordShort = day.dayShort
      markdown = `\n# **${ymd} - ${dayWordShort}**\n`
    } else {
      // Existing content, including an empty file, must never acquire today's
      // identity: writeDay uses this date to choose the file it overwrites.
      day ??= extractDayFromMarkdown(markdown)
    }

    let yamlObj: Record<string, unknown> = {}
    if (typeof yaml === 'string') {
      yamlObj = (parseYAML(yaml) || {}) as Record<string, unknown>
    } else if (typeof yaml === 'object') {
      yamlObj = yaml || {}
    } else {
      yamlObj = {}
    }

    super(yamlObj, markdown)

    this._day = day
  }

  get day(): PlainDate {
    if (!this._day) throw new Error('Day document has no valid date heading')
    return this._day
  }

  get dayWordShort(): string {
    return this.day.dayShort
  }

  get ended(): ZonedDateTime | undefined {
    const ended = this.yaml['ended'] as undefined | string
    if (!ended) return undefined

    if (!this.started) return undefined

    const hours = durationStringToHours(ended)
    // Add hours to started time, then normalize for display
    return this.started.addHours(hours).normalize()
  }

  get started(): ZonedDateTime | undefined {
    const started = this.yaml['started'] as undefined | string
    if (!started) return undefined

    return new ZonedDateTime(new PlainDateTime(started, this.YMD), this.timezone)
  }

  get timezone(): string {
    const tzIANA = this.yaml['tz'] as string | undefined
    return tzIANA || 'America/Chicago'
  }

  get location(): string | undefined {
    return this.yaml['location'] as string | undefined
  }

  setLocation(placePath: string): DayDocument {
    return this.updateYaml({ location: placePath })
  }

  get YMD(): string {
    return this.day.ymd
  }

  /**
   * Extract meeting references from Complete sections.
   * Matches items like: `12:00 > ... -> [Title](actions/meetings/file.md)`
   */
  /** Meetings logged in the day, including notes without a separate file. */
  get meetings() {
    return extractMeetings(this.lists)
  }

  get meetingRefs(): DocumentRef[] {
    return this.extractDocumentRefs(`${actionKindRel('meeting')}/`)
  }

  /**
   * Extract message references from Complete sections.
   * Matches items like: `10:20 > ... -> [Title](actions/messages/file.md)`
   */
  get messageRefs(): DocumentRef[] {
    return this.extractDocumentRefs(`${actionKindRel('message')}/`)
  }

  /**
   * Extract note references from Complete sections.
   * Matches items like: `09:00 > ... -> [Title](actions/notes/file.md)`
   */
  get noteRefs(): DocumentRef[] {
    return this.extractDocumentRefs(`${actionKindRel('note')}/`)
  }

  /**
   * Extract project references from Complete sections.
   * Matches items like: `09:52 > projects/Notebook-V1 -> description`
   * Note: Projects use inline text format, not markdown links.
   */
  get projectRefs(): DocumentRef[] {
    const refs: DocumentRef[] = []

    // Pattern: HH:MM > projects/ProjectName -> description
    const pattern = /^(\d{2}:\d{2}) > (projects\/[^\s]+) -> (.+)$/

    for (const list of this.lists) {
      if (!list.title.endsWith('Complete')) continue

      for (const item of list.items) {
        const match = item.match(pattern)
        if (match) {
          refs.push({
            time: match[1],
            path: match[2],
            title: match[3],
          })
        }
      }
    }

    return refs
  }

  /**
   * Extract decision references from Complete sections.
   * Matches items like: `05:25 > decisions/Decision-Name -> Status | Description`
   * Note: Decisions use inline text format, not markdown links.
   */
  get decisionRefs(): DocumentRef[] {
    const refs: DocumentRef[] = []

    // Pattern: HH:MM > decisions/DecisionName -> description
    const pattern = /^(\d{2}:\d{2}) > (decisions\/[^\s]+) -> (.+)$/

    for (const list of this.lists) {
      if (!list.title.endsWith('Complete')) continue

      for (const item of list.items) {
        const match = item.match(pattern)
        if (match) {
          refs.push({
            time: match[1],
            path: match[2],
            title: match[3],
          })
        }
      }
    }

    return refs
  }

  /**
   * Extract all document references from Complete sections (meetings, messages, notes, projects, decisions).
   *
   * TODO: Consider adding more ref types: videos, goals, journal entries, etc.
   */
  get allDocumentRefs(): DocumentRef[] {
    return [...this.meetingRefs, ...this.messageRefs, ...this.noteRefs, ...this.projectRefs, ...this.decisionRefs]
  }

  private extractDocumentRefs(pathPattern: string): DocumentRef[] {
    const refs: DocumentRef[] = []

    // Pattern to match: HH:MM > ... [title](path)
    const timePattern = /^(\d{2}:\d{2}) >/
    const linkPattern = /\[([^\]]+)\]\(([^)]+)\)/g

    for (const list of this.lists) {
      if (!list.title.endsWith('Complete')) continue

      for (const item of list.items) {
        const timeMatch = item.match(timePattern)
        if (!timeMatch) continue

        const time = timeMatch[1]

        // Find all markdown links in the item
        let match: RegExpExecArray | null
        while ((match = linkPattern.exec(item)) !== null) {
          const title = match[1]
          const path = match[2]

          if (path.includes(pathPattern)) {
            refs.push({ time, path, title })
          }
        }
      }
    }

    return refs
  }

  public override addItem(listTitle: string, item: string, opts?: ModificationOptions): this {
    let sort = false
    if (listTitle.endsWith('Complete') || listTitle.endsWith('Commitments')) {
      sort = true
    }

    const newOpts = { ...opts, sort }

    return super.addItem(listTitle, item, newOpts) as this
  }

  /**
   * Add an item to the Most Important list, creating the list at the top if it doesn't exist.
   * Order: Most Important → Commitments → Todos → Reminders → Complete
   */
  public addMostImportantItem(item: string, opts?: ModificationOptions): this {
    const listName = 'Most Important'
    if (this.lists.find((l) => l.title === listName)) {
      return this.addItem(listName, item, opts)
    }

    // List doesn't exist, create it at the top
    return this.insertList(0, new ItemList(listName)).addItem(listName, item, opts)
  }

  /**
   * Add an item to a Commitments list, creating the list if it doesn't exist.
   * Order: Most Important → Commitments → Todos → Reminders → Complete
   */
  public addCommitmentItem(item: string, opts?: AddDayItemOptions): this {
    const category = opts?.category ?? 'Professional'
    const listName = `${category} Commitments`
    if (this.lists.find((l) => l.title === listName)) {
      return this.addItem(listName, item, opts)
    }

    // List doesn't exist, create it after Most Important or at beginning
    const mostImportantIndex = this.findListIndex((l) => l.title === 'Most Important')
    const insertIndex = mostImportantIndex !== -1 ? mostImportantIndex + 1 : 0

    return this.insertList(insertIndex, new ItemList(listName)).addItem(listName, item, opts)
  }

  /**
   * Add an item to a Todos list, creating the list if it doesn't exist.
   * Order: Most Important → Commitments → Todos → Reminders → Complete
   */
  public addTodoItem(item: string, opts?: AddDayItemOptions): this {
    const category = opts?.category ?? 'Professional'
    const listName = `${category} Todos`
    if (this.lists.find((l) => l.title === listName)) {
      return this.addItem(listName, item, opts)
    }

    // List doesn't exist, create it after last Commitments, or after Most Important, or at beginning
    const lastCommitmentsIndex = this.findLastListIndex((l) => l.title.endsWith('Commitments'))
    const mostImportantIndex = this.findListIndex((l) => l.title === 'Most Important')

    let insertIndex: number
    if (lastCommitmentsIndex !== -1) {
      insertIndex = lastCommitmentsIndex + 1
    } else if (mostImportantIndex !== -1) {
      insertIndex = mostImportantIndex + 1
    } else {
      insertIndex = 0
    }

    return this.insertList(insertIndex, new ItemList(listName)).addItem(listName, item, opts)
  }

  /**
   * Add an item to the Reminders list, creating the list if it doesn't exist.
   * Order: Most Important → Commitments → Todos → Reminders → Complete
   */
  public addReminderItem(item: string, opts?: AddDayItemOptions): this {
    const listName = 'Reminders'
    if (this.lists.find((l) => l.title === listName)) {
      return this.addItem(listName, item, opts)
    }

    // List doesn't exist, create it after last Todos, or after last Commitments, or before first Complete, or at end
    const lastTodosIndex = this.findLastListIndex((l) => l.title.endsWith('Todos'))
    const lastCommitmentsIndex = this.findLastListIndex((l) => l.title.endsWith('Commitments'))
    const firstCompleteIndex = this.findListIndex((l) => l.title.endsWith('Complete'))

    let insertIndex: number
    if (lastTodosIndex !== -1) {
      insertIndex = lastTodosIndex + 1
    } else if (lastCommitmentsIndex !== -1) {
      insertIndex = lastCommitmentsIndex + 1
    } else if (firstCompleteIndex !== -1) {
      insertIndex = firstCompleteIndex
    } else {
      insertIndex = this.lists.length
    }

    return this.insertList(insertIndex, new ItemList(listName)).addItem(listName, item, opts)
  }

  /**
   * Add an item to a Complete list, creating the list if it doesn't exist.
   * Order: Most Important → Commitments → Todos → Reminders → Complete
   */
  public addCompleteItem(item: string, opts: AddCompleteItemOptions): this {
    const category = opts.category ?? 'Professional'
    const listName = `${category} Complete`
    const finalItem = `${opts.time}${opts.length ? `(${opts.length})` : ''} > ${item}`

    if (this.lists.find((l) => l.title === listName)) {
      return this.addItem(listName, finalItem, opts)
    }

    // List doesn't exist, create it after Reminders, or after last Todos, or at end
    const remindersIndex = this.findListIndex((l) => l.title === 'Reminders')
    const lastTodosIndex = this.findLastListIndex((l) => l.title.endsWith('Todos'))

    let insertIndex: number
    if (remindersIndex !== -1) {
      insertIndex = remindersIndex + 1
    } else if (lastTodosIndex !== -1) {
      insertIndex = lastTodosIndex + 1
    } else {
      insertIndex = this.lists.length
    }

    return this.insertList(insertIndex, new ItemList(listName)).addItem(listName, finalItem, opts)
  }

  /**
   * Get an existing Complete item by key prefix.
   * Returns structured object with parsed path, or undefined if not found.
   *
   * @param keyPrefix - The key to match (everything before " -> "), e.g., "17:08 > Sam Slack"
   * @param category - Optional category to limit search (e.g., "Professional"). If not provided, searches all Complete lists.
   */
  public getCompleteItem(keyPrefix: string, category?: string): CompleteItemRef | undefined {
    // Pattern to match: key -> [title](path)
    const linkPattern = /\[([^\]]+)\]\(([^)]+)\)/

    for (const list of this.lists) {
      if (!list.title.endsWith('Complete')) continue
      if (category && list.title !== `${category} Complete`) continue

      for (const item of list.items) {
        // Check if item starts with the key prefix followed by " -> "
        if (!item.startsWith(keyPrefix + ' -> ')) continue

        const match = item.match(linkPattern)
        if (match) {
          const title = match[1]
          const path = match[2]
          const link = match[0]

          return {
            key: keyPrefix,
            link,
            path,
            title,
            raw: item,
          }
        }
      }
    }

    return undefined
  }

  /**
   * Set a Complete item by key prefix.
   * Replaces if exists, adds if not.
   *
   * @param keyPrefix - The key to match (everything before " -> "), e.g., "17:08 > Sam Slack"
   * @param value - The value part (after " -> "), e.g., "[summary](path)"
   * @param opts - Options including time and category
   */
  public setCompleteItem(keyPrefix: string, value: string, opts: AddCompleteItemOptions): this {
    const category = opts.category ?? 'Professional'
    const listName = `${category} Complete`
    const newItem = `${keyPrefix} -> ${value}`

    // Find existing item
    const existing = this.getCompleteItem(keyPrefix, category)

    if (existing) {
      // Find the list and item index to replace
      const listIndex = this.findListIndex((l) => l.title === listName)
      if (listIndex === -1) {
        // Shouldn't happen if getCompleteItem found something, but handle it
        return this.addCompleteItem(`${keyPrefix.substring(opts.time.length + 3)} -> ${value}`, opts)
      }

      const list = this.lists[listIndex]
      const itemIndex = list.items.findIndex((item) => item === existing.raw)

      if (itemIndex === -1) {
        // Item not found in list (shouldn't happen), just add it
        return this.addItem(listName, newItem, { sort: true })
      }

      // Remove old item and add new one (will be sorted into correct position)
      return this.removeItem(listName, itemIndex).addItem(listName, newItem, { sort: true })
    }

    // No existing item, add new one
    // Extract the item content (without the key prefix part that includes time)
    // keyPrefix is like "17:08 > Sam Slack", we need "Sam Slack -> [summary](path)"
    const itemContent = `${keyPrefix.substring(opts.time.length + 3)} -> ${value}`
    return this.addCompleteItem(itemContent, opts)
  }

  public removeEmptyLists(): DayDocument {
    // deno-lint-ignore no-this-alias
    let doc: DayDocument = this
    let emptyIndex: number
    while ((emptyIndex = doc.findListIndex((l) => l.size === 0)) !== -1) {
      doc = doc.removeList(emptyIndex) as DayDocument
    }
    return doc
  }

  public setEnded(when?: PlainDateTime | ZonedDateTime): DayDocument {
    // can't actually set the end without the start
    if (!this.started) return this.clone()

    // Convert to ZonedDateTime for proper timezone-aware calculation
    let endZoned: ZonedDateTime
    if (when instanceof ZonedDateTime) {
      endZoned = when
    } else if (when instanceof PlainDateTime) {
      // Wrap PlainDateTime with the day's timezone
      endZoned = new ZonedDateTime(when, this.timezone)
    } else {
      // Default to now in the day's timezone
      endZoned = ZonedDateTime.now(this.timezone)
    }

    // Use the new timezone-aware duration calculation
    const diffHours = this.started.hoursBetween(endZoned)

    return this.updateYaml({ ended: hoursToDurationString(diffHours) })
  }

  public setStarted(when?: PlainDateTime | ZonedDateTime): DayDocument {
    // Accept either PlainDateTime or ZonedDateTime
    let startedDt: PlainDateTime
    if (when instanceof ZonedDateTime) {
      startedDt = when.plainDateTime
    } else {
      startedDt = when || new PlainDateTime()
    }
    return this.updateYaml({ started: startedDt.time })
  }

  public setTimezone(tzIANA: string): DayDocument {
    return this.updateYaml({ tz: tzIANA })
  }

  public override toString(): string {
    return `DayDocument<${this.YMD}>`
  }

  static override fromMarkdown(contentsWithOptionalYamlHeader: string, expectedDay?: PlainDate): DayDocument {
    const { yaml, markdown } = splitYamlMarkdown(contentsWithOptionalYamlHeader)
    const doc = new DayDocument({ yaml, markdown })
    if (expectedDay && doc.day.ymd !== expectedDay.ymd) {
      throw new Error(`Day heading date ${doc.day.ymd} does not match requested date ${expectedDay.ymd}`)
    }
    return doc
  }

  static createPastDay(day: PlainDate, yaml?: string): DayDocument {
    return new DayDocument({ yaml, day }).addList('Professional Complete').addList('Personal Complete')
  }

  static createFutureDay(day: PlainDate, yaml?: string): DayDocument {
    return new DayDocument({ yaml, day })
      .addList('Professional Commitments')
      .addList('Personal Commitments')
      .addList('Professional Todos')
      .addList('Personal Todos')
      .addList('Reminders')
      .addList('Professional Complete')
      .addList('Personal Complete')
  }

  static isItemDone(task: string): boolean {
    // simple strikethrough tasks: ~~task~~
    const simplePattern = /^~~[^~]+~~$/

    // tasks with time: HH:MM > ~~path -> task~~
    const timePattern = /^\d{2}:\d{2} > ~~[^~]+~~$/

    const title = task.split(/\r?\n/, 1)[0]
    return simplePattern.test(title) || timePattern.test(title)
  }

  static isItemNotDone(task: string): boolean {
    return !DayDocument.isItemDone(task)
  }

  /**
   * Mark one list item done or not done, as a line edit on the day file's
   * text — the writer to `isItemDone`'s reader, producing exactly the forms
   * it recognizes: `~~task~~`, and for a timed item `HH:MM > ~~task~~`, the
   * time staying outside the marks and readable.
   *
   * The item is addressed by its list heading and its text (strike marks
   * ignored), so a stale caller misses instead of striking a neighbour —
   * and every other byte of the file stays untouched, reference-link
   * definitions included. A line edit rather than remove/insert on the
   * parsed document on purpose: the item never leaves the document, so
   * nothing has to carry its links back in, and the file's own spelling
   * survives whatever shape it was written in.
   */
  static toggleItem(content: string, listTitle: string, raw: string, done: boolean): ToggleItemResult {
    const lines = content.split('\n')
    const wantTitle = listTitle.trim()
    const wantText = plainItemText(raw)

    let inList = false
    for (let i = 0; i < lines.length; i++) {
      const heading = lines[i].match(TOGGLE_HEADING)
      if (heading) {
        inList = heading[1].trim() === wantTitle
        continue
      }
      if (!inList) continue
      const bullet = lines[i].match(TOGGLE_BULLET)
      if (!bullet || plainItemText(bullet[2]) !== wantText) continue
      if (DayDocument.isItemDone(bullet[2]) === done) return { kind: 'unchanged' }
      const text = done ? strikeItemText(plainItemText(bullet[2])) : plainItemText(bullet[2])
      lines[i] = bullet[1] + text + bullet[3]
      return { kind: 'written', content: lines.join('\n') }
    }
    return { kind: 'missing' }
  }

  /**
   * Take one item out of the day file, as a line edit — addressed the way
   * `toggleItem` addresses it, by list heading and text with strike marks
   * ignored, every other byte left alone. The answer carries the item's
   * place among the list's items so `restoreItem` can put it back where
   * it was. A list whose last item leaves keeps a bare `-`, the spelling
   * the day template gives an empty list: the heading stays a list, and
   * the next write into it lands there and not in a neighbour.
   */
  static deleteItem(content: string, listTitle: string, raw: string): DeleteItemResult {
    const lines = content.split('\n')
    const list = listLines(lines, listTitle)
    if (!list) return { kind: 'missing' }
    const wantText = plainItemText(raw)
    const at = list.items.findIndex((line) => plainItemText(bulletText(lines[line])) === wantText)
    if (at < 0) return { kind: 'missing' }
    if (list.items.length === 1 && list.slots.length === 0) lines[list.items[0]] = '-'
    else lines.splice(list.items[at], 1)
    return { kind: 'written', content: lines.join('\n'), at }
  }

  /**
   * Put a deleted item back at the place `deleteItem` reported — the undo
   * of a delete, byte for byte when the list has not moved since. Past the
   * end of a list that has, the item lands last; a bare `-` slot gives way
   * to it. An item already in the list is left as it is.
   */
  static restoreItem(content: string, listTitle: string, raw: string, at: number): RestoreItemResult {
    const lines = content.split('\n')
    const list = listLines(lines, listTitle)
    if (!list) return { kind: 'missing' }
    const wantText = plainItemText(raw)
    if (list.items.some((line) => plainItemText(bulletText(lines[line])) === wantText)) return { kind: 'unchanged' }
    const marker = list.items.length > 0 ? (lines[list.items[0]].match(TOGGLE_BULLET)?.[1] ?? '- ') : '- '
    const line = marker + raw.trim()
    if (list.items.length === 0 && list.slots.length > 0) lines[list.slots[0]] = line
    else if (at < list.items.length) lines.splice(list.items[at], 0, line)
    else if (list.items.length > 0) lines.splice(list.items[list.items.length - 1] + 1, 0, line)
    else lines.splice(list.heading + 1, 0, line)
    return { kind: 'written', content: lines.join('\n') }
  }

  static itemStartsWithTime(task: string): boolean {
    const timePattern = /^\d{2}:\d{2} >/
    return timePattern.test(task)
  }

  static itemDoesNotStartWithTime(task: string): boolean {
    return !DayDocument.itemStartsWithTime(task)
  }
}

export type ToggleItemResult =
  | { kind: 'written'; content: string }
  /** Already in the asked-for state — nothing to write */
  | { kind: 'unchanged' }
  /** No such list, or no item with that text — the caller's view is stale */
  | { kind: 'missing' }

export type DeleteItemResult =
  /** `at` is the item's place among the list's items, for `restoreItem` */
  | { kind: 'written'; content: string; at: number }
  /** No such list, or no item with that text — the caller's view is stale */
  | { kind: 'missing' }

export type RestoreItemResult =
  | { kind: 'written'; content: string }
  /** The list already holds an item with that text — nothing to write */
  | { kind: 'unchanged' }
  /** No such list — the caller's view is stale */
  | { kind: 'missing' }

const TOGGLE_HEADING = /^##\s+(.+?)\s*$/
const TOGGLE_BULLET = /^(\s*[-*+]\s+)(.*?)(\s*)$/
const TOGGLE_TIMED = /^(\d{1,2}:\d{2}\s*>\s*)(.+)$/
/** A bare `-`: the slot an empty list keeps, not an item */
const EMPTY_SLOT = /^\s*[-*+]\s*$/

/** The `##` list named `title` by line: its heading, its items, and any empty slots — or null without the heading. */
function listLines(lines: string[], title: string): { heading: number; items: number[]; slots: number[] } | null {
  const wantTitle = title.trim()
  let found: { heading: number; items: number[]; slots: number[] } | null = null
  for (let i = 0; i < lines.length; i++) {
    const heading = lines[i].match(TOGGLE_HEADING)
    if (heading) {
      if (found) break
      if (heading[1].trim() === wantTitle) found = { heading: i, items: [], slots: [] }
      continue
    }
    if (!found) continue
    if (EMPTY_SLOT.test(lines[i])) found.slots.push(i)
    else if (TOGGLE_BULLET.test(lines[i])) found.items.push(i)
  }
  return found
}

/** The text of a bullet line, marker off. */
function bulletText(line: string): string {
  return line.match(TOGGLE_BULLET)?.[2] ?? ''
}

/** The item's text with strike marks off — what names it across states. */
function plainItemText(text: string): string {
  return text.replace(/~~/g, '').trim()
}

/** `09:30 > task` strikes as `09:30 > ~~task~~`; anything else wraps whole. */
function strikeItemText(stored: string): string {
  const timed = stored.match(TOGGLE_TIMED)
  return timed ? `${timed[1]}~~${timed[2]}~~` : `~~${stored}~~`
}

/** Extract PlainDate from markdown heading like "# **2026-01-23 - Thu**" */
function extractDayFromMarkdown(markdown: string): PlainDate | undefined {
  const tokens = marked.lexer(markdown, {})

  for (const token of tokens) {
    if (token.type === 'heading' && token.depth === 1) {
      // Extract YMD pattern from heading text
      const ymdMatch = token.text.match(/(\d{4}-\d{2}-\d{2})/)
      if (ymdMatch) {
        return PlainDate.from(ymdMatch[1])
      }
    }
  }

  return undefined
}
