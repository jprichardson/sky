export interface FilesRoute {
  ymd: string
  /** '' for the day's files, else the folder open */
  folder: string
}

const encodePath = (rel: string) => rel.split('/').map(encodeURIComponent).join('/')

/** The page for a day's files, or a folder inside them (dayFiles.tsx). */
export function filesHref(ymd: string, folder = ''): string {
  return folder ? `/${ymd}/files/${encodePath(folder)}` : `/${ymd}/files`
}

/** The file itself, as the day serves it: inline where the browser shows the kind, a download otherwise. */
export function dayFileHref(ymd: string, rel: string): string {
  return `/day/${ymd}/files/${encodePath(rel)}`
}

/** `/2026-09-03/files` is a day's files, `/2026-09-03/files/photos/raw` a folder inside; null for any other path. */
export function filesRouteOf(pathname: string): FilesRoute | null {
  const match = /^\/(\d{4}-\d{2}-\d{2})\/files(?:\/(.*))?$/.exec(pathname)
  if (!match) return null
  try {
    const folder = (match[2] ?? '')
      .split('/')
      .filter((segment) => segment.length > 0)
      .map(decodeURIComponent)
      .join('/')
    return { ymd: match[1]!, folder }
  } catch {
    return null
  }
}
