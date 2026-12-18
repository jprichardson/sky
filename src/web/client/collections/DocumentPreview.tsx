import { Modal } from '@mantine/core'
import { useEffect, useState, useRef } from 'react'
import type { Detail, Item } from '../../../service/handler/collections/types.ts'
import { findMatches, findPattern, paintMatches, clearMatches } from '../editor/find.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { request, errorText, meta } from './api.ts'
export function DocumentPreview({ item, close, term = '' }: { item: Item; close: () => void; term?: string }) {
  const content = useRef<HTMLDivElement>(null)
  const [detail, set] = useState<Detail>()
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const title = document.title
    document.title = 'sky · ' + item.title
    void request<Detail>('document', { id: item.id }, controller.signal)
      .then(set)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => {
      controller.abort()
      document.title = title
    }
  }, [item])
  useEffect(() => {
    const root = content.current
    const pattern = findPattern(term, { wholeWord: false, matchCase: false })
    if (!root || !pattern || !detail) return
    const matches = findMatches(root, pattern)
    const first = matches[0]?.range
    if (!first) return
    paintMatches(matches, 0)
    const frame = requestAnimationFrame(() => {
      const scroller = root.closest<HTMLElement>('[role="dialog"]')
      if (!scroller) return
      const target = first.getBoundingClientRect()
      const viewport = scroller.getBoundingClientRect()
      if (target.top < viewport.top || target.bottom > viewport.bottom)
        scroller.scrollTop += target.top - viewport.top - viewport.height / 2
    })
    return () => {
      cancelAnimationFrame(frame)
      clearMatches()
    }
  }, [detail, term])
  return (
    <Modal
      centered
      opened
      onClose={close}
      title={item.title}
      size={680}
      closeButtonProps={{ 'aria-label': 'Close document' }}
    >
      <div className="skc-dialog">
        <div className="skc-pair">
          <small>{meta(item)}</small>
          <a href={item.href} target="_blank" rel="noreferrer">
            Open original ↗
          </a>
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : detail ? (
          <div ref={content}>
            <RenderedHtml className="skc-body" html={renderStatic(detail.body)} />
            {detail.files.map((file) => {
              const index = term ? file.text.toLowerCase().indexOf(term.toLowerCase()) : -1
              return (
                <details key={file.name} open={index >= 0}>
                  <summary>Transcript · {file.name}</summary>
                  <pre>{file.text}</pre>
                </details>
              )
            })}
            {item.missing.map((name) => (
              <p role="alert" key={name}>
                {name} is unavailable. Check the attachment in the original document.
              </p>
            ))}
          </div>
        ) : (
          <p>Opening document…</p>
        )}
      </div>
    </Modal>
  )
}
