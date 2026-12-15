import type { WorkspaceKind } from './drive.ts'

export interface ParsedGoogleUrl {
  fileId: string
  /** Generic Drive links and bare ids need a metadata lookup to determine their kind. */
  kind?: WorkspaceKind | 'folder'
  /** Some link-shared items require this key even for the first metadata request. */
  resourceKey?: string
  /** Present when a Docs URL names a tab (?tab=t.…) — a link copied from a specific tab. */
  tabId?: string
}

const WORKSPACE_PATHS: Array<{ prefix: string; kind: WorkspaceKind }> = [
  { prefix: '/document/d/', kind: 'doc' },
  { prefix: '/spreadsheets/d/', kind: 'sheet' },
  { prefix: '/presentation/d/', kind: 'slides' },
]

const FILE_ID_RE = /^[A-Za-z0-9_-]{20,}$/

/** Does a bare string look like a Drive file id (no URL around it)? */
export function isLikelyFileId(value: string): boolean {
  return FILE_ID_RE.test(value)
}

/** Resolve a user-supplied file reference — a Google URL or a bare file id. */
export function resolveFileRef(ref: string): ParsedGoogleUrl | null {
  return parseGoogleUrl(ref) ?? (isLikelyFileId(ref) ? { fileId: ref } : null)
}

/**
 * Extract the file id (and kind, when the URL names it) from a Google
 * Docs/Sheets/Slides/Drive link. Returns null for anything else.
 */
export function parseGoogleUrl(input: string): ParsedGoogleUrl | null {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  if (url.hostname === 'docs.google.com') {
    for (const { prefix, kind } of WORKSPACE_PATHS) {
      if (url.pathname.startsWith(prefix)) {
        const fileId = url.pathname.slice(prefix.length).split('/')[0]
        const tabId = url.searchParams.get('tab')
        if (fileId) return tabId ? { fileId, kind, tabId } : { fileId, kind }
      }
    }
    return null
  }
  if (url.hostname === 'drive.google.com') {
    const resourceKey = url.searchParams.get('resourcekey')
    const key = resourceKey && /^[\w-]+$/.test(resourceKey) ? { resourceKey } : {}
    const folder = /^\/(?:drive\/(?:u\/\d+\/)?)?folders\/([\w-]+)\/?$/.exec(url.pathname)
    if (folder) return { fileId: folder[1]!, kind: 'folder', ...key }
    if (url.pathname.startsWith('/file/d/')) {
      const fileId = url.pathname.slice('/file/d/'.length).split('/')[0]
      if (fileId) return { fileId, ...key }
    }
    const idParam = url.searchParams.get('id')
    if (idParam) return { fileId: idParam, ...key }
    return null
  }
  return null
}
