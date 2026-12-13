const key = (name: string) => name.replaceAll(' ', '-').toLowerCase()

/** Whether a journal type name refers to the catch-all Misc journal. */
export function isMiscJournalType(name: string | null | undefined): boolean {
  return !name || key(name.trim()) === 'misc'
}

/** Validate one journal type and reuse an established spelling when one matches. */
export function normalizeJournalType(value: unknown, known: string[]): string {
  if (typeof value !== 'string' || !value.trim())
    throw new Error('Enter a type for each selected journal, or uncheck it.')
  if (/[;\r\n/\\]/.test(value))
    throw new Error(`Journal type “${value}” cannot include slashes, semicolons, or line breaks.`)
  const name = value.trim().replace(/[\t ]+/g, ' ')
  if (key(name) === 'misc') return 'Misc'
  const established = new Map(known.map((entry) => [key(entry), entry]))
  return established.get(key(name)) ?? name
}

/** A recorded journal may introduce a type; keep it one tag and reuse established spellings. */
export function selectedJournalTypes(values: unknown, known: string[]): string[] {
  if (!Array.isArray(values)) throw new Error('Choose the journal types to create.')
  const selected = new Map<string, string>()
  for (const value of values) {
    const canonical = normalizeJournalType(value, known)
    if (!selected.has(key(canonical))) selected.set(key(canonical), canonical)
  }
  return [...selected.values()]
}

/** Normalize per-topic destinations from the review UI (`null` means separate Misc journal). */
export function journalTypeAssignments(
  assignments: unknown,
  known: string[],
): Record<string, string | null> | undefined {
  if (assignments === undefined) return undefined
  if (typeof assignments !== 'object' || assignments === null || Array.isArray(assignments))
    throw new Error('Choose where each journal topic should go.')
  const result: Record<string, string | null> = {}
  for (const [topic, destination] of Object.entries(assignments)) {
    if (destination === null) {
      result[topic] = null
      continue
    }
    const canonical = normalizeJournalType(destination, known)
    result[topic] = isMiscJournalType(canonical) ? null : canonical
  }
  return result
}
