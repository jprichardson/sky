/** The page for a notebook file. */
export function fileHref(path: string): string {
  return `/explorer/${path.split('/').map(encodeURIComponent).join('/')}`
}

/**
 * A new chat about a file opens with its link — `About [Atlas](/explorer/projects/Atlas.md)` — and
 * room below for the question. The link reads as the document's title, else as the file's name.
 */
export function chatAboutMessage(path: string, title?: string): string {
  const name = title?.replace(/\s+/g, ' ').trim() || (path.split('/').pop() ?? path).replace(/\.md$/i, '')
  const href = fileHref(path).replaceAll('(', '%28').replaceAll(')', '%29')
  return `About [${name.replace(/[\\[\]]/g, '\\$&')}](${href})\n\n`
}

/** `../people/Jane.md` seen from `time/2026/08/24-30/08-28` — a link as a document writes it, as a notebook path. */
export function resolvePath(fromDir: string, link: string): string {
  if (/^[a-z]+:/i.test(link) || link.startsWith('/')) return link
  const parts = fromDir ? fromDir.split('/') : []
  for (const part of link.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(part)
  }
  return parts.join('/')
}

/** The notebook path a URL names: '' for the explorer itself, null when the URL is another page. */
export function explorerFileOf(pathname: string): string | null {
  if (pathname === '/explorer') return ''
  if (!pathname.startsWith('/explorer/')) return null
  try {
    return pathname.slice('/explorer/'.length).split('/').map(decodeURIComponent).join('/')
  } catch {
    return ''
  }
}
