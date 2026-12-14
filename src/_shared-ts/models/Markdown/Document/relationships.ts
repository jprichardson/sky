/** A notebook link. Only the reference identifies the target. */
export interface Relationship {
  ref: string
  reason?: string | null
}

/** A bare reference remains the usual spelling for links without an explanation. */
export type RelEntry = string | Relationship

export function refOf(entry: RelEntry): string {
  return typeof entry === 'string' ? entry : entry.ref
}

export function isRelEntry(value: unknown): value is RelEntry {
  if (typeof value === 'string') return true
  return (
    value !== null &&
    typeof value === 'object' &&
    'ref' in value &&
    typeof value.ref === 'string' &&
    value.ref.trim() !== '' &&
    (!('reason' in value) || typeof value.reason === 'string' || value.reason == null)
  )
}

/** Keep the first position and the first explanation for each reference. */
export function parseRelationships(raw: unknown): Relationship[] {
  const entries = typeof raw === 'string' ? raw.split(';').map((s) => s.trim()) : raw
  if (!Array.isArray(entries)) return []
  const links = new Map<string, Relationship>()
  for (const entry of entries) {
    // Ignore empty YAML list items. Keep list spellings verbatim, including stray spaces.
    if (!isRelEntry(entry)) continue
    const ref = refOf(entry)
    if (!ref.trim()) continue
    const reason = typeof entry === 'string' ? undefined : entry.reason
    const previous = links.get(ref)
    if (reason?.trim() && !previous?.reason) links.set(ref, { ref, reason })
    else if (!previous) links.set(ref, { ref })
  }
  return [...links.values()]
}

/** Write the compact spelling unless the link carries an explanation. */
export function relationshipsToYaml(links: readonly Relationship[]): RelEntry[] {
  return links.map((link) => (link.reason ? link : link.ref))
}

/** Reapply the explanations of retained links after a string-only edit, in the new reference order. */
export function relWithReasons(
  refs: readonly string[] | undefined,
  previous: readonly Relationship[] = [],
): RelEntry[] | undefined {
  if (!refs?.length) return undefined
  const annotated = new Map(previous.filter((link) => link.reason).map((link) => [link.ref, link]))
  return refs.map((ref) => annotated.get(ref) ?? ref)
}
