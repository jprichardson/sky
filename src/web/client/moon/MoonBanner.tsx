import { type CSSProperties, type Ref, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { Tonight } from '#lib/needsResponse/store.ts'
import { useElementWidth } from '../responseScore/useElementWidth.ts'
import { Moon } from './Moon.tsx'
import type { MoonPlace } from './Moonrise.tsx'
import { reducedMotion } from './reducedMotion.ts'
import { StarField } from './StarField.tsx'
import { placeStars, type Star } from './stars.ts'
import { bannerWords } from './words.ts'
import './MoonBanner.css'

export interface MoonBannerHandle {
  /** A spark leaves the tick just pressed and becomes its message's star. */
  send: (from: DOMRect) => void
  /** For the whole-screen moment, which grows out of the banner. */
  place: MoonPlace
}

/** Below this width the banner is laid out for a phone. MoonBanner.css shares the line. */
const NARROW = 480
/** How much of a risen moon the ground hides before it clears it. */
const HORIZON = 16

/** Where each star goes: clear of the words, of the moon's path, and of the ground. */
function starsFor(count: number, width: number): Star[] {
  if (!width) return []
  const narrow = width <= NARROW
  const height = narrow ? 138 : 148
  const moon = narrow ? { size: 92, right: 26 } : { size: 104, right: 92 }
  const words = narrow ? 196 : Math.min(408, width - 224)
  const moonX = width - moon.right - moon.size / 2
  return placeStars(count, {
    width,
    height: height - 44,
    gap: narrow ? 15 : 24,
    seed: 5,
    scale: 0.62,
    taken: (x, y) =>
      x < 10 ||
      x > width - 10 ||
      y < 9 ||
      (x < words && (y > 15 || (narrow && x < 120))) ||
      Math.hypot(x - moonX, y - height + 40) < moon.size * 0.66,
  })
}

/**
 * Tonight's moon over the messages it waits on. It climbs as today's messages are answered, with a star for each,
 * and stands clear of the ground once nobody from today is waiting.
 */
export function MoonBanner({
  tonight,
  left,
  onOpen,
  ref,
}: {
  tonight: Tonight
  left: number
  /** The moon of a clear night opens the whole sky again. */
  onOpen: () => void
  ref?: Ref<MoonBannerHandle>
}) {
  const { answered } = tonight
  const box = useRef<HTMLDivElement>(null)
  const moon = useRef<HTMLSpanElement>(null)
  const width = useElementWidth(box)
  // Stars and the count that were here when the page opened don't make an entrance.
  const [arrived] = useState({ answered, left })
  // A spark in the air holds back the star it is about to become.
  const [flight, setFlight] = useState<{ base: number; sent: number; landed: number } | null>(null)
  const shown = flight ? Math.min(answered, flight.base + flight.landed) : answered
  const stars = useMemo(() => starsFor(shown, width), [shown, width])
  const words = bannerWords(tonight, left)
  const size = width <= NARROW ? 92 : 104
  const sunk = left ? size * Math.sqrt(left / (answered + left)) - HORIZON : -HORIZON - 12

  useImperativeHandle(
    ref,
    () => ({
      place: () =>
        box.current && moon.current
          ? { banner: box.current.getBoundingClientRect(), moon: moon.current.getBoundingClientRect() }
          : null,
      send: (from) => {
        const strip = box.current?.getBoundingClientRect()
        const star = starsFor((flight ? flight.base + flight.sent : answered) + 1, width).at(-1)
        if (!strip || !star || reducedMotion()) return
        setFlight((now) => (now ? { ...now, sent: now.sent + 1 } : { base: answered, sent: 1, landed: 0 }))
        const start = { x: from.left + from.width / 2, y: from.top + from.height / 2 }
        const end = { x: strip.left + star.x, y: strip.top + star.y }
        const spark = document.createElement('span')
        spark.className = 'sky-moon-spark'
        spark.style.offsetPath = `path('M${start.x} ${start.y} Q${start.x + (end.x - start.x) * 0.2} ${Math.min(start.y, end.y) - 90} ${end.x} ${end.y}')`
        document.body.append(spark)
        void spark
          .animate(
            [
              { offsetDistance: '0%', transform: 'scale(.4)' },
              { offsetDistance: '14%', transform: 'scale(1.25)', offset: 0.2 },
              { offsetDistance: '100%', transform: 'scale(.6)' },
            ],
            { duration: 620, easing: 'cubic-bezier(.45,.05,.3,1)' },
          )
          .finished.catch(() => {})
          .then(() => {
            spark.remove()
            setFlight((now) => (now && now.landed + 1 < now.sent ? { ...now, landed: now.landed + 1 } : null))
          })
      },
    }),
    [answered, flight, width],
  )

  return (
    <div
      ref={box}
      className="sky-moon-banner"
      data-clear={left === 0 || undefined}
      data-last={left === 1 || undefined}
      style={{ '--sky-moon-sunk': `${sunk.toFixed(1)}px` } as CSSProperties}
    >
      <div className="sky-moon-banner-sky">
        <svg className="sky-moon-banner-stars" aria-hidden="true">
          <StarField stars={stars} from={arrived.answered} />
        </svg>
        <span className="sky-moon-banner-moon" ref={moon}>
          <span className="sky-moon-banner-light" />
          <Moon date={tonight.day} />
        </span>
        <span className="sky-moon-banner-haze" />
        <span className="sky-moon-banner-ground" />
        <p className="sky-moon-banner-words" role="status">
          <strong>
            {left > 0 && (
              <>
                <span key={left} className="sky-moon-banner-count" data-changed={left !== arrived.left || undefined}>
                  {left}
                </span>{' '}
              </>
            )}
            {words.title}
          </strong>
          <span>{words.line}</span>
        </p>
        {left === 0 && (
          <button
            type="button"
            className="sky-moon-banner-open"
            aria-label="See the whole night sky"
            onClick={onOpen}
          />
        )}
      </div>
    </div>
  )
}
