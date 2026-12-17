import { useMemo } from 'react'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { fileHref, resolvePath } from '../explorer/explorer.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'

export function itemNotes(raw: string): string {
  // The Markdown list parser has already removed the task bullet's indentation.
  return raw.split(/\r?\n/).slice(1).join('\n').replace(/^\n+/, '').trimEnd()
}

/** The day record resolves attached notes and sources relative to the current day file. */
export function DayItemNotes({ source, at }: { source: string; at: string }) {
  const html = useMemo(() => {
    const template = document.createElement('template')
    template.innerHTML = renderStatic(source)
    for (const anchor of template.content.querySelectorAll('a[href]')) {
      const href = anchor.getAttribute('href') ?? ''
      if (/^[a-z][a-z\d+.-]*:/i.test(href)) {
        if (!/^(?:https?:|mailto:|tel:)/i.test(href)) anchor.removeAttribute('href')
        continue
      }
      // App routes (including Source chat) already resolve from the origin.
      if (href.startsWith('/') || href.startsWith('#')) continue
      const [, encoded, suffix] = /^([^?#]*)(.*)$/.exec(href)!
      let file = encoded
      try {
        file = decodeURIComponent(file)
      } catch {
        /* A literal percent sign is still a valid filename. */
      }
      anchor.setAttribute('href', fileHref(resolvePath(at, file).replace(/^\/+/, '')) + suffix)
    }
    return template.innerHTML
  }, [source, at])
  return <RenderedHtml className="sky-item-notes sky-rendered" html={html} />
}
