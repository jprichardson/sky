import type { MouseEvent } from 'react'

/** App routes that own their leading-slash paths, even when the path ends in `.md`. */
const APP_ROUTE =
  /^\/(?:_assets|automations|calendar|chat|clock|day|docs|explorer|extensions|future|import|made|markdown|meetings|outbox|recurring|responses|schedule|search|service|settings|thread|voice|week|whiteboard|\d{4}-\d{2}-\d{2})(?:\/|$)/i

/** API sub-routes under any section (`/people/_api/…`, `/projects/_api/…`). */
const API_ROUTE = /^\/[^/]+\/_api(?:\/|$)/i

/** Absolute filesystem prefixes where a full disk path on this machine can start. */
const DISK_PREFIX = /^\/(?:(?:Users|home|Volumes)\/[^/]+|private|var|tmp|opt|etc|root)(?=\/|$)/

/** Standard notebook top-level directories, for recovering a notebook path from a full disk path. */
const NOTEBOOK_ROOT =
  /\/((?:ai|decisions|goals|groups|ideas|library|me|orgs|people|people-old|places|projects|streaks|time|tracking|workstreams)\/.+)$/

/** A date-structured `time/YYYY/…` path inside a full disk path wins over any parent folder name. */
const DISK_TIME_DOC = /\/(time\/\d{4}\/.+)$/

/** Notebook paths in messages are relative to the notebook root, not the thread's browser URL. */
export function chatLinkHref(href: string): string {
  if (/^\/(?!\/)/.test(href)) return rootedLinkHref(href)
  if (/^(?:[a-z][a-z\d+.-]*:|\/|[?#])/i.test(href)) return href
  const url = new URL(href, 'https://notebook.invalid/')
  if (!/\.md$/i.test(url.pathname)) return href
  return `/explorer${url.pathname}${url.search}${url.hash}`
}

/**
 * Leading-slash paths in chat can be real app routes (`/explorer/…`, `/chat/…`), day attachments
 * named by their path on disk (`…/attachments/2030/04/01/Brief.pdf`), or notebook Markdown paths
 * written with a leading slash (`/time/…/Note.md`) or full disk path (`/Users/…/time/…/Note.md`).
 */
function rootedLinkHref(href: string): string {
  const url = new URL(href, 'https://notebook.invalid/')
  if (APP_ROUTE.test(url.pathname) || API_ROUTE.test(url.pathname)) return href
  const dayFile = dayFileOf(url)
  if (dayFile) return dayFile
  if (!/\.md$/i.test(url.pathname)) return href
  const notebookPath = notebookPathOf(url.pathname)
  return notebookPath ? `/explorer${notebookPath}${url.search}${url.hash}` : href
}

/**
 * A day's file named by its full path on this Mac, such as `…/attachments/2030/04/01/Brief.pdf`. The browser
 * cannot open a path on the Mac, so the link opens the file as the day's files page serves it. Null for any other path.
 */
function dayFileOf(url: URL): string | null {
  const file = /\/attachments\/(\d{4})\/(\d{2})\/(\d{2})\/(.+)$/.exec(url.pathname)
  return file ? `/day/${file[1]}-${file[2]}-${file[3]}/files/${file[4]}${url.search}${url.hash}` : null
}

/**
 * A leading-slash Markdown path as its notebook-rooted pathname (`/time/…`), or null when a full
 * filesystem path does not point into a recognized notebook directory.
 */
function notebookPathOf(pathname: string): string | null {
  const disk = DISK_PREFIX.exec(pathname)
  if (!disk) return pathname
  const rest = pathname.slice(disk[0].length)
  const match = DISK_TIME_DOC.exec(rest) ?? NOTEBOOK_ROOT.exec(rest)
  return match ? `/${match[1]}` : null
}

/**
 * A link in a chat opens in a new tab, so the conversation stays where it is. The browser keeps the
 * rest: a click with a key held, a link that names where it opens, a download, a jump within the
 * page, and an address that is not a web page (an email, a phone number, an app).
 */
export function onChatLinkClick(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const anchor = (event.target as Element).closest('a[href]')
  if (!(anchor instanceof HTMLAnchorElement) || anchor.target || anchor.hasAttribute('download')) return
  // In text being written the click places the caret, and the page stays.
  if (anchor.isContentEditable) {
    event.preventDefault()
    return
  }
  const url = new URL(anchor.href)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return
  const here = url.origin === location.origin && url.pathname === location.pathname && url.search === location.search
  if (url.hash && here) return
  event.preventDefault()
  window.open(url.href, '_blank', 'noopener,noreferrer')
}
