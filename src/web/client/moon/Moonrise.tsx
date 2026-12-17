import { Modal } from '@mantine/core'
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Tonight } from '#lib/needsResponse/store.ts'
import { Moon } from './Moon.tsx'
import { moonLook } from './moons.ts'
import { MoonYear } from './MoonYear.tsx'
import { reducedMotion } from './reducedMotion.ts'
import { StarField } from './StarField.tsx'
import { inBox, placeStars, type Star } from './stars.ts'
import { moonriseLine } from './words.ts'
import './Moonrise.css'

/** Where the banner and its moon are now. */
export type MoonPlace = () => { banner: DOMRect; moon: DOMRect } | null

/** Moonrise.css opens the sky in this time. */
const UNFOLD_MS = 820

const middle = (rect: DOMRect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })

/** The whole screen cut down to the banner's own shape. */
const bannerShape = (banner: DOMRect) =>
  `inset(${banner.top}px ${innerWidth - banner.right}px ${innerHeight - banner.bottom}px ${banner.left}px round 16px)`

/** The sky itself, which measures its own words and moon before it is first painted. */
function Sky({ tonight, place, onClose }: { tonight: Tonight; place: MoonPlace; onClose: () => void }) {
  const moon = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLDivElement>(null)
  const ground = useRef<HTMLDivElement>(null)
  const [sky, setSky] = useState<{ stars: Star[]; x: number; y: number }>({ stars: [], x: 0, y: 0 })
  const { answered } = tonight
  // Thrown one after another, all within about a second.
  const step = Math.min(24, 1000 / answered)

  useLayoutEffect(() => {
    const screen = moon.current?.closest<HTMLElement>('.sky-moonrise-sky')
    if (!screen) return
    // It opens out of the banner, and its moon is the banner's moon.
    const from = place()
    if (from) {
      const to = moon.current!.getBoundingClientRect()
      screen.style.setProperty('--sky-moonrise-from', bannerShape(from.banner))
      screen.style.setProperty('--sky-moonrise-x', `${middle(from.moon).x - middle(to).x}px`)
      screen.style.setProperty('--sky-moonrise-y', `${middle(from.moon).y - middle(to).y}px`)
      screen.style.setProperty('--sky-moonrise-scale', String(from.moon.width / to.width))
    }
    const lay = () => {
      if (!moon.current || !words.current || !ground.current) return
      const { width } = screen.getBoundingClientRect()
      const disc = moon.current.getBoundingClientRect()
      const text = words.current.getBoundingClientRect()
      const { x, y } = middle(disc)
      setSky({
        x,
        y,
        stars: placeStars(answered, {
          width,
          height: ground.current.getBoundingClientRect().top - 40,
          gap: width < 700 ? 34 : 74,
          seed: 21,
          scale: width < 700 ? 0.85 : 1.25,
          taken: (starX, starY) =>
            starX < 14 ||
            starX > width - 14 ||
            starY < 14 ||
            Math.hypot(starX - x, starY - y) < disc.width * 0.62 ||
            inBox(text, starX, starY, 18),
        }),
      })
    }
    lay()
    const observer = new ResizeObserver(lay)
    observer.observe(screen)
    return () => observer.disconnect()
  }, [answered, place])

  return (
    <>
      <svg className="sky-moonrise-stars" aria-hidden="true">
        {sky.stars.map(({ x, y }, index) => {
          const near = Math.max(0.3, 1 - 150 / Math.hypot(x - sky.x, y - sky.y))
          return (
            <line
              key={index}
              className="sky-moonrise-trail"
              style={{ '--sky-star-wait': `${820 + index * step}ms` } as CSSProperties}
              x1={x}
              y1={y}
              x2={sky.x + (x - sky.x) * near}
              y2={sky.y + (y - sky.y) * near}
            />
          )
        })}
        {sky.stars.map((star, index) => (
          <g
            key={index}
            className="sky-moonrise-star"
            style={
              {
                '--sky-star-wait': `${560 + index * step}ms`,
                '--sky-star-x': `${(sky.x - star.x).toFixed(1)}px`,
                '--sky-star-y': `${(sky.y - star.y).toFixed(1)}px`,
              } as CSSProperties
            }
          >
            <StarField stars={[star]} />
          </g>
        ))}
      </svg>
      <div className="sky-moonrise-ground" ref={ground} />
      <div className="sky-moonrise-moon" ref={moon}>
        <div className="sky-moonrise-moon-rise">
          <span className="sky-moon-glow" />
          {moonLook(tonight.day).ring && <span className="sky-moon-ring" />}
          <Moon date={tonight.day} />
        </div>
        <span className="sky-moonrise-flash" />
      </div>
      <div className="sky-moonrise-words" ref={words}>
        <Modal.Title component="h1">Everyone got an answer</Modal.Title>
        <p>{moonriseLine(tonight)}</p>
        <button type="button" data-autofocus onClick={onClose}>
          Back to Today
        </button>
      </div>
      <div className="sky-moonrise-year">
        <MoonYear tonight={tonight} />
      </div>
    </>
  )
}

/**
 * Everyone from today has an answer: the banner's sky takes over the whole screen, and every star is thrown out
 * from the moon to a place of its own. Closing folds it back into the banner.
 */
export function Moonrise({ tonight, place, onClose }: { tonight: Tonight; place: MoonPlace; onClose: () => void }) {
  const content = useRef<HTMLDivElement>(null)
  const closing = useRef(false)
  // From the time it covers the page until it starts to close: then the strips round a phone's page can be night too.
  const [covering, setCovering] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setCovering(true), UNFOLD_MS)
    return () => clearTimeout(timer)
  }, [])

  const close = useCallback(() => {
    if (closing.current) return
    const banner = place()?.banner
    if (!banner || !content.current || reducedMotion()) return onClose()
    closing.current = true
    setCovering(false)
    const shape = bannerShape(banner)
    void content.current
      .animate(
        [
          { clipPath: 'inset(0px round 0px)', opacity: 1 },
          { clipPath: shape, opacity: 1, offset: 0.86 },
          { clipPath: shape, opacity: 0 },
        ],
        { duration: 620, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
      )
      .finished.catch(() => {})
      .then(onClose)
  }, [onClose, place])

  return (
    <Modal.Root opened fullScreen onClose={close} transitionProps={{ duration: 0 }}>
      <Modal.Content className="sky-moonrise" ref={content}>
        <Modal.Body className="sky-moonrise-sky" data-covering={covering || undefined}>
          <Sky tonight={tonight} place={place} onClose={close} />
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  )
}
