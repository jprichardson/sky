import { CheckIcon, CloseButton, Transition } from '@mantine/core'
import { useEffect, useState } from 'react'
import { SETTINGS_PAGES } from '../settings/settingsRoutes.ts'
import { inPlace } from './inPlace.ts'
import './UpdateToast.css'

const seenKey = 'sky-last-update-toast'
let lastShown: string | undefined

/** The service keeps the notice for About Sky. Only show it once here, starting
 * when a tab is visible, even if the upgrade finished overnight. */
export function UpdateToast({ id, navigate }: { id: string; navigate: (to: string) => void }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    function show() {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', show)
      if (lastShown === id) return
      try {
        if (localStorage.getItem(seenKey) === id) return
        localStorage.setItem(seenKey, id)
      } catch {
        // With storage disabled, remember it for this session in memory.
      }
      lastShown = id
      setOpen(true)
    }
    if (document.hidden) document.addEventListener('visibilitychange', show)
    else show()
    return () => document.removeEventListener('visibilitychange', show)
  }, [id])

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => setOpen(false), 10_000)
    return () => window.clearTimeout(timer)
  }, [open])

  const about = SETTINGS_PAGES.about.href
  return (
    <Transition mounted={open} transition="fade-down" duration={180}>
      {(style) => (
        <div className="sky-update-toast" style={style} role="status">
          <span className="sky-update-check" aria-hidden="true">
            <CheckIcon size={16} />
          </span>
          <div>
            <strong>Sky updated</strong>
            <a
              href={about}
              onClick={(event) =>
                inPlace(event, () => {
                  setOpen(false)
                  navigate(about)
                })
              }
            >
              View update <span aria-hidden="true">→</span>
            </a>
          </div>
          <CloseButton aria-label="Dismiss update notification" size="lg" radius="xl" onClick={() => setOpen(false)} />
        </div>
      )}
    </Transition>
  )
}
