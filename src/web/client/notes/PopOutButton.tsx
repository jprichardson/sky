import { ActionIcon, Tooltip } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FormatIcon } from './FormatIcon.tsx'
import { Reader } from './reader/Reader.tsx'

interface DocumentPip {
  requestWindow(options: { width: number; height: number }): Promise<Window>
}

interface Props {
  source: string
  title: string
  onNotice: (message: string | null) => void
}

/** The tab owns the note and the only editor. The second document is just another view of that draft. */
export function PopOutButton({ source, title, onNotice }: Props) {
  const [popup, setPopup] = useState<Window | null>(null)
  const [opening, setOpening] = useState(false)
  const alive = useRef(false)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    if (!popup) return
    const closed = () => setPopup(null)
    popup.addEventListener('pagehide', closed)
    if (popup.closed) closed()
    return () => {
      popup.removeEventListener('pagehide', closed)
      popup.close()
    }
  }, [popup])

  useEffect(() => {
    if (popup && !popup.closed) popup.document.title = 'sky · ' + title
  }, [popup, title])

  async function toggle() {
    if (popup) {
      setPopup(null)
      return
    }
    const api = (window as Window & { documentPictureInPicture?: DocumentPip }).documentPictureInPicture
    if (!api || !window.isSecureContext) {
      onNotice(`“${title}” couldn’t pop out here. Open this note in desktop Brave or Chrome using HTTPS or localhost.`)
      return
    }
    onNotice(null)
    setOpening(true)
    let child: Window | undefined
    try {
      child = await api.requestWindow({ width: 696, height: 258 })
      if (!alive.current || child.closed) {
        child.close()
        return
      }
      // Install Sky's already-loaded styles synchronously. The very first line measurement
      // needs the real font and column width, even if the tab has gone offline.
      for (const sheet of document.styleSheets) {
        if (sheet.disabled || (sheet.href && new URL(sheet.href).origin !== location.origin)) continue
        const style = child.document.createElement('style')
        style.textContent = Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n')
        child.document.head.append(style)
      }
      setPopup(child)
    } catch {
      child?.close()
      if (alive.current) {
        onNotice(
          child
            ? `“${title}” couldn’t load in the pop-out. Reopen this note and try again.`
            : `“${title}” couldn’t pop out. Allow picture-in-picture for this site in your browser, then try again.`,
        )
      }
    } finally {
      if (alive.current) setOpening(false)
    }
  }

  const label = popup ? 'Close pop-out' : 'Pop out'
  return (
    <>
      <Tooltip label={popup ? label : 'Pop out · Keep this note above other windows'} openDelay={350}>
        <ActionIcon size="lg" aria-label={label} aria-pressed={Boolean(popup)} disabled={opening} onClick={toggle}>
          <FormatIcon name="popOut" size={21} />
        </ActionIcon>
      </Tooltip>
      {popup && !popup.closed && createPortal(<Reader source={source} popup={popup} />, popup.document.body)}
    </>
  )
}
