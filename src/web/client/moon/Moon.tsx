import { useId } from 'react'
import { moonLook } from './moons.ts'
import { MoonSeas } from './MoonSeas.tsx'
import './Moon.css'

/** Bright young craters: Tycho, Copernicus, Kepler, Aristarchus. x, y, radius. */
const CRATERS = [
  [-14, 69, 4.4],
  [-34, -17, 3.6],
  [-61, -14, 2.6],
  [-67, -40, 2.8],
]

/** The streaks thrown out from Tycho: angle in degrees, and how far each one reaches. */
const STREAKS = [
  [4, 62],
  [24, 44],
  [47, 34],
  [68, 30],
  [91, 31],
  [113, 34],
  [136, 48],
  [158, 70],
  [181, 58],
  [203, 84],
  [222, 52],
  [246, 78],
  [263, 60],
  [281, 92],
  [303, 66],
  [324, 86],
  [343, 56],
]

const [TYCHO_X, TYCHO_Y] = CRATERS[0]
const streaks = STREAKS.map(([degrees, reach]) => {
  const turn = (degrees * Math.PI) / 180
  const at = (radius: number, angle: number) =>
    `${(TYCHO_X + Math.cos(angle) * radius).toFixed(1)} ${(TYCHO_Y + Math.sin(angle) * radius).toFixed(1)}`
  return `M${at(5, turn - 0.16)}L${at(reach, turn - 0.04)}L${at(reach, turn + 0.04)}L${at(5, turn + 0.16)}Z`
}).join('')

/**
 * A full moon in the color of its month. `plain` leaves out the fine grain, for a moon the size of a button.
 */
export function Moon({ date, plain = false }: { date: string; plain?: boolean }) {
  const id = useId().replace(/[^\w-]/g, '')
  const { light, body, edge, sea } = moonLook(date)
  const url = (name: string) => `url(#${id}${name})`
  return (
    <svg className="sky-moon" viewBox="-100 -100 200 200" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}body`} cx=".4" cy=".34" r=".74">
          <stop offset="0" stopColor={light} />
          <stop offset=".5" stopColor={body} />
          <stop offset="1" stopColor={edge} />
        </radialGradient>
        <radialGradient id={`${id}rim`}>
          <stop offset=".72" stopColor={edge} stopOpacity="0" />
          <stop offset="1" stopColor={edge} stopOpacity=".75" />
        </radialGradient>
        <clipPath id={`${id}disc`}>
          <circle r="100" />
        </clipPath>
        {!plain && (
          <>
            {/* Ragged shores for the seas */}
            <filter id={`${id}shore`} x="-30%" y="-30%" width="160%" height="160%">
              <feTurbulence type="fractalNoise" baseFrequency=".03" numOctaves="4" seed="8" />
              <feDisplacementMap in="SourceGraphic" scale="26" xChannelSelector="R" yChannelSelector="G" />
              <feGaussianBlur stdDeviation="1.3" />
            </filter>
            <filter id={`${id}soft`} x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="1.7" />
            </filter>
            {/* Fine dust over the whole face, in the color of the seas */}
            <filter id={`${id}dust`} x="0" y="0" width="100%" height="100%">
              <feTurbulence type="fractalNoise" baseFrequency=".075" numOctaves="4" seed="3" />
              <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.5 .95" result="grain" />
              <feFlood floodColor={sea} />
              <feComposite in2="grain" operator="in" />
            </filter>
          </>
        )}
      </defs>
      <circle r="100" fill={url('body')} />
      <g clipPath={url('disc')}>
        <g fill={sea} opacity={plain ? 0.6 : 0.74} filter={plain ? undefined : url('shore')}>
          <MoonSeas />
        </g>
        {!plain && (
          <>
            <rect x="-100" y="-100" width="200" height="200" filter={url('dust')} opacity=".3" />
            <path d={streaks} fill={light} opacity=".2" filter={url('soft')} />
            <g fill={light} filter={url('soft')}>
              {CRATERS.map(([x, y, r], index) => (
                <g key={x}>
                  <circle cx={x} cy={y} r={r * 2} opacity={index ? 0.26 : 0.46} />
                  <circle cx={x} cy={y} r={r * 0.8} opacity={index ? 0.5 : 0.95} />
                </g>
              ))}
            </g>
          </>
        )}
        <circle r="100" fill={url('rim')} />
      </g>
    </svg>
  )
}
