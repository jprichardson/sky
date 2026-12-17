import { useLayoutEffect, useRef, useState } from 'react'
import type { readScript } from './script.ts'

interface Place {
  block: number
  offset: number
  section?: number
}

interface Line extends Place {
  top: number
}

// A line can span several inline marks, and one paragraph can wrap differently after a resize.
// Keep a text offset for reflow and a scroll position for stepping through the current layout.
function measure(track: HTMLElement): Line[] {
  const doc = track.ownerDocument
  const style = doc.defaultView!.getComputedStyle(track)
  const height = parseFloat(style.lineHeight)
  const inset = parseFloat(style.paddingTop)
  const origin = track.getBoundingClientRect().top + inset - track.scrollTop
  const range = doc.createRange()
  const lines: Line[] = []
  for (const [block, p] of Array.from(track.querySelectorAll('p')).entries()) {
    const start = p.getBoundingClientRect().top
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    let offset = 0
    let last = -1
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? ''
      for (const word of text.matchAll(/\S+/gu)) {
        range.setStart(node, word.index)
        range.setEnd(node, word.index + word[0].length)
        const boxes = range.getClientRects()
        for (const [i, box] of Array.from(boxes).entries()) {
          const row = Math.round((box.top + box.height / 2 - start) / height - 0.5)
          if (!box.width || row <= last) continue
          last = row
          lines.push({
            block,
            offset: offset + word.index + Math.floor((i * word[0].length) / boxes.length),
            top: start - origin + row * height,
          })
        }
      }
      offset += text.length
    }
  }
  // Even the last line should be able to reach the cue.
  track.style.paddingBottom = Math.max(0, track.clientHeight - height - inset) + 'px'
  return lines
}

function locate(lines: Line[], place: Place) {
  return Math.max(
    0,
    lines.findLastIndex(
      (line) => line.block < place.block || (line.block === place.block && line.offset <= place.offset),
    ),
  )
}

export function useReadingPosition({ blocks, sections }: ReturnType<typeof readScript>, font: number) {
  const track = useRef<HTMLDivElement>(null)
  const lines = useRef<Line[]>([])
  const place = useRef<Place>({ block: 0, offset: 0 })
  const history = useRef<Place[]>([])
  const [position, setPosition] = useState({ index: 0, count: 0, active: -1, canReturn: false })

  function show(index: number, anchor?: Place, scroll = true) {
    const line = lines.current[index]
    place.current = anchor ?? line ?? { block: 0, offset: 0 }
    if (line && scroll && track.current) track.current.scrollTop = line.top
    const selected = anchor?.section
    const active = !line
      ? -1
      : selected !== undefined && sections[selected]?.block === line.block
        ? selected
        : sections.findLastIndex((section) => section.block <= line.block)
    setPosition({ index, count: lines.current.length, active, canReturn: history.current.length > 0 })
  }

  useLayoutEffect(() => {
    const element = track.current!
    let width = 0
    let height = 0
    function layout() {
      if (width === element.clientWidth && height === element.clientHeight) return
      width = element.clientWidth
      height = element.clientHeight
      lines.current = measure(element)
      const anchor = place.current
      const index = locate(lines.current, anchor)
      if (!lines.current.length) history.current = []
      show(index, lines.current[index]?.block === anchor.block ? anchor : undefined)
    }
    layout()
    const observer = new element.ownerDocument.defaultView!.ResizeObserver(layout)
    observer.observe(element, { box: 'border-box' })
    return () => observer.disconnect()
  }, [blocks, sections, font])

  function onScroll() {
    const y = track.current!.scrollTop
    const rows = lines.current
    const index = rows.findIndex((line, i) => {
      const next = rows[i + 1]
      return !next || y < (line.top + next.top) / 2
    })
    if (index >= 0 && index !== position.index) show(index, undefined, false)
  }

  function jump(section: number) {
    const target = sections[section]
    if (!target) return
    const index = lines.current.findIndex((line) => line.block === target.block)
    if (index < 0) return
    if (index !== position.index || section !== position.active) {
      history.current.push({ ...place.current, section: position.active })
      if (history.current.length > 40) history.current.shift()
    }
    show(index, { ...lines.current[index]!, section })
  }

  function back() {
    const previous = history.current.pop()
    if (previous) show(locate(lines.current, previous), previous)
  }

  function move(index: number) {
    if (lines.current[index]) show(index)
  }

  return { track, onScroll, ...position, move, jump, back }
}
