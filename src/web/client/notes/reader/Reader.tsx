import './Reader.css'
import { ActionIcon, Button } from '@mantine/core'
import { type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type InlineNode, plainText } from '../../editor/wysiwyg/lexer.ts'
import { FormatIcon } from '../FormatIcon.tsx'
import { readScript } from './script.ts'
import { useReadingPosition } from './useReadingPosition.ts'

const MIN_SIZE = 16
const MAX_SIZE = 39
const OUTLINE_WIDTH = 204
const marks = { strong: 'strong', em: 'em', strike: 's', highlight: 'mark' } as const

// Links read as their labels. The reader never follows a link or loads an attachment.
function renderInline(nodes: InlineNode[]): ReactNode {
  return nodes.map((node, index) => {
    if (node.type === 'code') return <code key={index}>{node.inner}</code>
    if (node.type === 'link') return renderInline(node.children)
    if (node.type === 'underline') return <u key={index}>{renderInline(node.children)}</u>
    if (node.type === 'emphasis') {
      const Tag = marks[node.kind]
      return <Tag key={index}>{renderInline(node.children)}</Tag>
    }
    return plainText([node])
  })
}

export function Reader({ source, popup }: { source: string; popup: Window }) {
  const script = useMemo(() => readScript(source), [source])
  const { blocks, sections } = script
  const paragraphs = useMemo(
    () =>
      blocks.map(({ content, blankLines }, i) => (
        <p key={i} style={{ marginTop: blankLines + 'lh' }}>
          {renderInline(content)}
        </p>
      )),
    [blocks],
  )
  const [font, setFont] = useState(25)
  const [dark, setDark] = useState(() => document.documentElement.dataset.mantineColorScheme === 'dark')
  const compact = useMemo(() => popup.matchMedia('(max-width: 555px)'), [popup])
  const [narrow, setNarrow] = useState(compact.matches)
  const [open, setOpen] = useState(!compact.matches)
  const outline = useRef<HTMLElement>(null)
  const { track, onScroll, index, count, active, canReturn, move, jump, back } = useReadingPosition(script, font)

  useLayoutEffect(() => {
    popup.document.documentElement.dataset.mantineColorScheme = dark ? 'dark' : 'light'
  }, [popup, dark])

  useEffect(() => {
    const resized = () => setNarrow(compact.matches)
    compact.addEventListener('change', resized)
    return () => compact.removeEventListener('change', resized)
  }, [compact])

  useLayoutEffect(() => {
    if (open) outline.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [active, open, narrow])

  useLayoutEffect(() => {
    if (narrow && open) outline.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [narrow, open])

  function toggleOutline() {
    setOpen(!open)
    // Keep the text column the same width where the browser allows it. On small windows the
    // outline can cover the text temporarily, with no dependence on permission to resize.
    if (popup.innerWidth >= 352 && (!open || !narrow)) {
      try {
        popup.resizeBy(open ? -OUTLINE_WIDTH : OUTLINE_WIDTH, 0)
      } catch {
        // Window sizing is under browser control.
      }
    }
  }

  function visit(section: number) {
    if (!sections[section] || sections[section].block >= blocks.length) return
    jump(section)
    if (narrow) setOpen(false)
  }

  function resize(by: number) {
    setFont((size) => Math.min(MAX_SIZE, Math.max(MIN_SIZE, size + by)))
  }

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented) return
    const key = event.key.toLowerCase()
    if (event.repeat && (key === 'j' || key === 'o')) return
    if (open && narrow && (key === 'arrowup' || key === 'arrowdown')) {
      const items = Array.from(outline.current!.querySelectorAll<HTMLButtonElement>('button:enabled'))
      const focused = items.findIndex((item) => item === popup.document.activeElement)
      items[focused + (key === 'arrowdown' ? 1 : -1)]?.focus()
    } else if (key === 'arrowup') move(index - 1)
    else if (key === 'arrowdown') move(index + 1)
    else if (key === 'arrowleft') visit(active - 1)
    else if (key === 'arrowright') visit(active + 1)
    else if (key === 'home') move(0)
    else if (key === 'end') move(count - 1)
    else if (/^[1-9]$/.test(key)) visit(Number(key) - 1)
    else if (key === 'j') back()
    else if (key === 'o' || (key === 'escape' && open)) toggleOutline()
    else if (key === '+' || key === '=') resize(1)
    else if (key === '-') resize(-1)
    else return
    event.preventDefault()
  })

  useEffect(() => {
    popup.addEventListener('keydown', keyDown)
    return () => popup.removeEventListener('keydown', keyDown)
  }, [popup])

  return (
    <div className="sky-note-reader">
      <main className="sky-reader-copy" inert={narrow && open}>
        <div
          className="sky-reader-track"
          aria-label="Note text"
          tabIndex={0}
          ref={track}
          onScroll={onScroll}
          style={{ fontSize: font }}
        >
          {paragraphs}
        </div>
        {blocks.length ? (
          <span className="sky-reader-cue" style={{ fontSize: font }} />
        ) : (
          <div className="sky-reader-empty">
            Write a line below the title in your note. It’ll appear here as you type.
          </div>
        )}
        <div className="sky-reader-tools">
          <input
            type="range"
            aria-label="Reading position"
            aria-valuetext={count ? 'Line ' + (index + 1) + ' of ' + count : 'No lines'}
            min={0}
            max={Math.max(1, count - 1)}
            value={index}
            disabled={count < 2}
            onChange={(event) => move(event.currentTarget.valueAsNumber)}
            style={{ backgroundSize: (100 * index) / Math.max(1, count - 1) + '% 2px, 100% 2px' }}
          />
          <ActionIcon
            size="lg"
            aria-label="Previous line"
            title="Previous line (↑)"
            disabled={!index}
            onClick={() => move(index - 1)}
          >
            <span className="sky-reader-up">
              <FormatIcon name="chevron" />
            </span>
          </ActionIcon>
          <ActionIcon
            size="lg"
            aria-label="Next line"
            title="Next line (↓)"
            disabled={index >= count - 1}
            onClick={() => move(index + 1)}
          >
            <FormatIcon name="chevron" />
          </ActionIcon>
          {canReturn && (
            <Button
              size="sm"
              className="sky-reader-back"
              variant="primary-quiet"
              aria-label="Jump back"
              title="Jump back (J)"
              onClick={back}
            >
              <FormatIcon name="undo" />
              <span className="sky-reader-caption">Jump back</span>
            </Button>
          )}
          <span className="sky-reader-space" />
          <ActionIcon
            size="lg"
            aria-label="Smaller text"
            title="Smaller text (−)"
            disabled={font <= MIN_SIZE}
            onClick={() => resize(-1)}
          >
            A−
          </ActionIcon>
          <ActionIcon
            size="lg"
            aria-label="Larger text"
            title="Larger text (+)"
            disabled={font >= MAX_SIZE}
            onClick={() => resize(1)}
          >
            <span className="sky-reader-large">A</span>+
          </ActionIcon>
          <ActionIcon
            size="lg"
            aria-label={dark ? 'Light mode' : 'Dark mode'}
            title={dark ? 'Light mode' : 'Dark mode'}
            onClick={() => setDark(!dark)}
          >
            <FormatIcon name={dark ? 'sun' : 'moon'} />
          </ActionIcon>
          {!open && (
            <Button
              size="sm"
              aria-label="Show outline"
              title="Show outline (O)"
              aria-expanded={false}
              onClick={toggleOutline}
            >
              <FormatIcon name="bullets" />
              <span className="sky-reader-caption">Outline</span>
            </Button>
          )}
        </div>
      </main>
      {open && (
        <nav
          ref={outline}
          aria-label="Outline"
          className="sky-reader-outline"
          data-overlay={narrow}
          style={{ width: OUTLINE_WIDTH }}
        >
          <button
            className="sky-reader-fold"
            aria-label="Hide outline"
            aria-expanded
            title="Hide outline (O) · Previous or next section (← →)"
            onClick={toggleOutline}
          >
            <FormatIcon name="chevron" /> Outline
          </button>
          <div className="sky-reader-entries">
            {sections.map(({ label, level, block }, i) => (
              <button
                key={i}
                data-level={level}
                aria-label={label}
                aria-current={active === i ? 'location' : undefined}
                aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
                title={block >= blocks.length ? 'Add text below this heading in your note to jump here' : label}
                style={{ paddingLeft: 10 + (level - 2) * 13 }}
                disabled={block >= blocks.length}
                onClick={() => visit(i)}
              >
                <span>{label}</span>
                {i < 9 && <kbd>{i + 1}</kbd>}
              </button>
            ))}
            {!sections.length && (
              <div className="sky-reader-empty">Add a Heading 2 or type ## in Markdown to jump to a section here.</div>
            )}
          </div>
        </nav>
      )}
    </div>
  )
}
