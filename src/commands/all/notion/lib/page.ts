import { notionId } from '#lib/notion/client.ts'

const PAGE_ID = /^[0-9a-f]{32}$/i

/** Only canonical page links and IDs can carry an approval. Never use the ID of a query or fragment. */
export function editPageId(target: string): string | undefined {
  const text = target.trim()
  if (PAGE_ID.test(text.replaceAll('-', ''))) return notionId(text)
  if (!URL.canParse(text)) return
  const url = new URL(text)
  if (url.protocol !== 'https:' || !/(^|\.)notion\.(com|so|site)$/.test(url.hostname)) return
  return notionId(url.pathname)
}

export function notionFile(title: string, url: string, action: 'created' | 'updated') {
  const id = editPageId(url)
  return { title, url, action, kind: 'page', ...(id ? { id: `notion:${id}` } : {}) }
}

/**
 * A link the person can open, for the chat's sources when Notion's answer
 * names none: a link as given, a bare page id as Notion's own link, and
 * nothing for other references.
 */
export function notionLink(target: string): string | undefined {
  const trimmed = target.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  const id = trimmed.replace(/-/g, '')
  return PAGE_ID.test(id) ? `https://www.notion.so/${id.toLowerCase()}` : undefined
}
