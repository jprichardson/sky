import Document from '#shared/models/Markdown/Document/mod.ts'
import type { RelEntry } from '#shared/models/Markdown/Document/relationships.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import PlainDate from '#universal/dates/nbdt/PlainDate/mod.ts'
import PlainDateTime from '#universal/dates/nbdt/PlainDateTime/mod.ts'
import ZonedDateTime from '#universal/dates/nbdt/ZonedDateTime/mod.ts'

/**
 * DecisionDocument model - represents a decision with minimal queryable metadata in YAML
 * and free-form narrative in markdown.
 *
 * Stored at: $SKY_DIR/decisions/{year}/{pending|in-force|decided|archived}/{month}/{name}.md
 *
 * A decision is pending until it is made. A made decision that still binds what
 * the person does (a rule, a freeze, a quit) is in force, until something ends
 * it or the person retires it. Any other made decision is decided: history.
 * See ../docs/README.md.
 */
export default class DecisionDocument extends Document {
  /** The frontmatter flag that says a made decision is still in force */
  static readonly IN_FORCE_FLAG = 'inForce'
  /** The folder Sky files such a decision under */
  static readonly IN_FORCE_DIR = 'in-force'
  /**
   * How many days a made call stays in front of the AI (chats, the day's Most Important, the decision wizard)
   * beside the open decisions and those in force, so what it calls for is not dropped.
   */
  static readonly RECENTLY_DECIDED_DAYS = 30

  constructor(yaml: Record<string, unknown> = {}, markdown = '', yamlError?: string) {
    // Normalize tags to string format if they're an array or other format
    const normalizedYaml = { ...yaml }
    if (normalizedYaml['tags']) {
      const tags = TagSet.fromUnknown(normalizedYaml['tags'])
      normalizedYaml['tags'] = String(tags)
    }

    super(normalizedYaml, markdown, yamlError)
  }

  // Typed accessors for YAML fields

  /**
   * Slug/identifier for easy reference
   */
  get name(): string {
    return (this.yaml['name'] as string) ?? ''
  }

  /**
   * Human-readable summary (matches the H1 title)
   */
  get summary(): string {
    return (this.yaml['summary'] as string) ?? ''
  }

  /**
   * Target date/time for when the decision should be made.
   * Returns PlainDateTime if time is specified, PlainDate if date only.
   * Format in YAML: "2026-01-26" (date) or "2026-01-26 15:00" (datetime)
   */
  get target(): PlainDate | PlainDateTime | undefined {
    const value = this.yaml['target']
    if (!value || typeof value !== 'string') return undefined

    // Check if time is included (YYYY-MM-DD HH:MM format)
    if (value.includes(' ')) {
      try {
        return new PlainDateTime(value)
      } catch {
        return undefined
      }
    }

    // Date only (YYYY-MM-DD format)
    try {
      return new PlainDate(value)
    } catch {
      return undefined
    }
  }

  /**
   * When the decision was identified as needed
   */
  get identified(): ZonedDateTime | undefined {
    const value = this.yaml['identified']
    if (!value) return undefined
    return DecisionDocument.parseZonedDateTime(value)
  }

  /**
   * When the decision was made (null if pending)
   */
  get decided(): ZonedDateTime | undefined {
    const value = this.yaml['decided']
    if (!value) return undefined
    return DecisionDocument.parseZonedDateTime(value)
  }

  /**
   * Whether this decision is in force: made, and still binding what the person
   * does. The `inForce: true` flag decides it; the in-force/ folder is where
   * Sky files such a decision, and never overrules the flag.
   */
  get inForce(): boolean {
    return this.yaml[DecisionDocument.IN_FORCE_FLAG] === true
  }

  /**
   * Whether this decision is still pending: not made yet (no decided date, not in force)
   */
  get isPending(): boolean {
    return !this.decided && !this.inForce
  }

  /** The one action that puts a made call in motion, in the person's words; absent when deciding it was the action */
  get firstStep(): string | undefined {
    const value = this.yaml['firstStep']
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
  }

  /** When the first step was done: the decision is in motion */
  get actioned(): ZonedDateTime | undefined {
    const value = this.yaml['actioned']
    if (!value) return undefined
    return DecisionDocument.parseZonedDateTime(value)
  }

  /** A made call whose first step is not done yet */
  get awaitingFirstStep(): boolean {
    return !this.isPending && this.firstStep !== undefined && !this.actioned
  }

  /**
   * Parse a ZonedDateTime from YAML value
   * Supports formats like:
   * - "2026-01-15T10:30:00-06:00[America/Chicago]" (T separator)
   * - "2026-01-15 10:30-06:00[America/Chicago]" (space separator)
   */
  private static parseZonedDateTime(value: unknown): ZonedDateTime | undefined {
    if (value instanceof ZonedDateTime) return value
    if (typeof value !== 'string') return undefined

    // Parse format with timezone in brackets: "2026-01-15T10:30:00-06:00[America/Chicago]"
    const match = value.match(/^(.+)\[([^\]]+)\]$/)
    if (match) {
      const [, isoWithOffset, timezone] = match
      // Extract date and time from ISO string (ignore offset, use timezone)
      // Supports both T and space separator: "2026-01-15T10:30" or "2026-01-15 10:30"
      const dateTimeMatch = isoWithOffset.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/)
      if (dateTimeMatch) {
        const [, date, time] = dateTimeMatch
        return new ZonedDateTime({ date, time, timezone })
      }
    }

    // Fallback: try parsing as simple datetime string
    try {
      return new ZonedDateTime(value)
    } catch {
      return undefined
    }
  }

  /**
   * Format a ZonedDateTime for YAML storage
   * Returns format: "2026-01-15T10:30:00-06:00[America/Chicago]"
   */
  static formatZonedDateTime(zdt: ZonedDateTime): string {
    return `${zdt.toISOString()}[${zdt.timezone}]`
  }

  /**
   * Create a new DecisionDocument from input data
   */
  /**
   * Format a target date for YAML storage
   * Returns "YYYY-MM-DD" for PlainDate or "YYYY-MM-DD HH:MM" for PlainDateTime
   */
  static formatTargetDate(target: PlainDate | PlainDateTime | string): string {
    if (typeof target === 'string') return target
    if (target instanceof PlainDateTime) {
      return `${target.date} ${target.time}`
    }
    return target.ymd
  }

  static create(input: {
    name: string
    summary?: string
    identified?: ZonedDateTime
    target?: PlainDate | PlainDateTime | string
    title?: string
    context?: string
    desiredOutcomes?: string
    /** The decision as made — fills the Decision section */
    decision?: string
    /**
     * More of the record, as Markdown sections starting at `## `: options
     * weighed, what is expected, rules set ahead of time. They sit between
     * Desired Outcomes and Decision.
     */
    record?: string
    /** When the decision was made; a decision captured after the fact is born decided */
    decided?: ZonedDateTime
    /** The made decision still binds what the person does */
    inForce?: boolean
    /** The one action that puts the made call in motion */
    firstStep?: string
    tags?: string | TagSet
    rel?: RelEntry[]
  }): DecisionDocument {
    const now = new ZonedDateTime()
    const identified = input.identified ?? now

    // Build yaml with explicit field order
    const yaml: Record<string, unknown> = {
      name: input.name,
      summary: input.summary ?? input.title ?? input.name,
      identified: DecisionDocument.formatZonedDateTime(identified),
      target: input.target ? DecisionDocument.formatTargetDate(input.target) : null,
      decided: input.decided ? DecisionDocument.formatZonedDateTime(input.decided) : null,
      // Written only when set, so an ordinary decision carries no flag to misread
      ...(input.inForce ? { [DecisionDocument.IN_FORCE_FLAG]: true } : {}),
      ...(input.firstStep?.trim() ? { firstStep: input.firstStep.trim() } : {}),
      created: null, // placeholder, filled by ensureCreatedUpdated
      updated: null, // placeholder, filled by ensureCreatedUpdated
      rel: input.rel && input.rel.length > 0 ? input.rel : null,
      tags: input.tags ? String(input.tags) : null,
    }

    const markdown = DecisionDocument.createTemplate({
      title: input.title ?? input.name,
      context: input.context,
      desiredOutcomes: input.desiredOutcomes,
      record: input.record,
      decision: input.decision,
    })

    let decision = new DecisionDocument(yaml, markdown)

    // created/updated follow the identified date so the stamps stay on
    // notebook time rather than whatever the system clock says right now
    decision = decision.ensureCreatedUpdated(identified.date) as DecisionDocument

    return decision
  }

  /**
   * Generate a default markdown template for a new decision
   */
  static createTemplate(input: {
    title?: string
    context?: string
    desiredOutcomes?: string
    record?: string
    decision?: string
    outcome?: string
  }): string {
    const title = input.title ?? 'Decision'
    const context = input.context ?? ''
    const desiredOutcomes = input.desiredOutcomes ?? ''
    const record = input.record?.trim() ?? ''
    const decision = input.decision ?? ''
    const outcome = input.outcome ?? ''

    let markdown = `
# ${title}

${context}
`

    if (desiredOutcomes) {
      markdown += `
## Desired Outcomes

${desiredOutcomes}
`
    }

    if (record) {
      markdown += `
${record}
`
    }

    markdown += `
## Decision

${decision}

## Outcome

${outcome}
`
    return markdown.trim()
  }

  /**
   * Mark this decision as decided with current time
   */
  decide(decidedAt?: ZonedDateTime): DecisionDocument {
    const decided = decidedAt ?? new ZonedDateTime()
    const doc = this.clone()
    doc._yaml['decided'] = DecisionDocument.formatZonedDateTime(decided)
    return doc.ensureUpdated() as DecisionDocument
  }

  /** The first step was done at `at`: the decision is actioned. The date sits after the step it belongs to. */
  markActioned(at: ZonedDateTime): DecisionDocument {
    const doc = this.clone()
    const after = 'firstStep' in doc._yaml ? 'firstStep' : 'decided'
    const ordered: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(doc._yaml)) {
      if (key === 'actioned') continue
      ordered[key] = value
      if (key === after) ordered['actioned'] = DecisionDocument.formatZonedDateTime(at)
    }
    if (!('actioned' in ordered)) ordered['actioned'] = DecisionDocument.formatZonedDateTime(at)
    for (const key of Object.keys(doc._yaml)) delete doc._yaml[key]
    Object.assign(doc._yaml, ordered)
    return doc.updateYaml({ updated: at.plainDateTime.plainDate.ymd }) as DecisionDocument
  }

  /** The first step was opened again: the decision is no longer actioned. */
  reopenFirstStep(): DecisionDocument {
    const doc = this.clone()
    delete doc._yaml['actioned']
    return doc
  }

  /**
   * Load a DecisionDocument from a markdown file
   */
  static override fromMarkdown(contentsWithYamlHeader: string): DecisionDocument {
    const doc = super.fromMarkdown(contentsWithYamlHeader)
    return new DecisionDocument(doc.yaml, doc.markdown, doc.yamlError)
  }
}
