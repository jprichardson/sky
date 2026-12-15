export interface MeetingRoute {
  ymd: string
  /** The file's name without `.md` */
  slug: string
}

/** `/2026-09-11/meetings/12-00_Zoom_Jane` is a meeting's page; null for any other path. */
export function meetingRouteOf(pathname: string): MeetingRoute | null {
  const match = /^\/(\d{4}-\d{2}-\d{2})\/meetings\/([^/]+)$/.exec(pathname)
  if (!match) return null
  try {
    return { ymd: match[1]!, slug: decodeURIComponent(match[2]!) }
  } catch {
    return null
  }
}

/**
 * The page for a meeting file under a day, from its notebook path; null for
 * any other file, which opens in the explorer. The day folder carries its
 * own month, whichever way the weeks above it are named.
 */
export function meetingHref(path: string): string | null {
  const match = /^time\/(\d{4})\/(?:[^/]+\/){1,2}(\d{2})-(\d{2})\/actions\/meetings\/([^/]+)\.md$/.exec(path)
  return match ? `/${match[1]}-${match[2]}-${match[3]}/meetings/${encodeURIComponent(match[4]!)}` : null
}

const SECTIONS_IN_HEADER = new Set(['time/date', 'attendees', 'time', 'date'])

/**
 * The body without what the header already says: its first title line, and
 * the Time/Date and Attendees sections up to the next section heading.
 */
export function trimMeetingHtml(html: string): string {
  let out = html.replace(/^\s*<h1\b[^>]*>[\s\S]*?<\/h1>\s*/i, '')
  out = out.replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>[\s\S]*?(?=<h2\b|$)/gi, (block, heading: string) => {
    const name = heading
      .replace(/<[^>]+>/g, '')
      .trim()
      .toLowerCase()
    return SECTIONS_IN_HEADER.has(name) ? '' : block
  })
  return out.trim()
}
