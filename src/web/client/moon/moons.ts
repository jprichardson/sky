/** The year's twelve moons: the names North American almanacs give them, and a color for each. */

import type { Moon } from '#lib/needsResponse/moons.ts'
import { shiftStreakMonth } from '../streaks/streaksDates.ts'

export interface MoonLook {
  name: string
  /** Lit side, middle, rim, and the dark seas */
  light: string
  body: string
  edge: string
  sea: string
  /** In the cold months ice in the air draws a ring round a full moon. */
  ring?: boolean
}

/** January first. */
const LOOKS: readonly MoonLook[] = [
  { name: 'Wolf', light: '#f8fbff', body: '#ccd7e4', edge: '#74879f', sea: '#5b6f89', ring: true },
  { name: 'Snow', light: '#ffffff', body: '#f1f2fb', edge: '#bbbedb', sea: '#a2a6ca', ring: true },
  { name: 'Worm', light: '#fbeee6', body: '#dab9a8', edge: '#8f6452', sea: '#7f5646' },
  { name: 'Pink', light: '#fff3f8', body: '#fac2d7', edge: '#cf6f97', sea: '#bd6690' },
  { name: 'Flower', light: '#fcf7ff', body: '#dac7f5', edge: '#9170c2', sea: '#8063b2' },
  { name: 'Strawberry', light: '#fff0ea', body: '#f5a899', edge: '#bd5250', sea: '#a94849' },
  { name: 'Buck', light: '#fff7e2', body: '#e6cd95', edge: '#9f7a3c', sea: '#8c6c37' },
  { name: 'Sturgeon', light: '#f3fbf6', body: '#b8d5c9', edge: '#5f8c7c', sea: '#50796b' },
  { name: 'Harvest', light: '#fff4d4', body: '#fac65c', edge: '#c77c12', sea: '#b26f16' },
  { name: 'Hunter’s', light: '#ffe8d4', body: '#ee8c52', edge: '#a23f18', sea: '#8f3a1a' },
  { name: 'Beaver', light: '#fff2df', body: '#e5bd8d', edge: '#9c6a3d', sea: '#8d5c34' },
  { name: 'Cold', light: '#ffffff', body: '#e2edfa', edge: '#a3bddd', sea: '#7893bb', ring: true },
]

/** The moon of a month or a day, from `YYYY-MM` or `YYYY-MM-DD`. */
export function moonLook(date: string): MoonLook {
  return LOOKS[Number(date.slice(5, 7)) - 1]
}

export interface MoonSlot {
  /** `YYYY-MM` */
  month: string
  /** The month's best full day, once it has one */
  moon: Moon | null
  tonight: boolean
}

/** Twelve months that begin with the first one Sky counted, or with a later anniversary of it. */
export function moonYear(since: string, today: string, moons: readonly Moon[]): MoonSlot[] {
  const month = today.slice(0, 7)
  const index = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7))
  const years = Math.max(0, Math.floor((index(month) - index(since)) / 12))
  return Array.from({ length: 12 }, (_, offset) => {
    const at = shiftStreakMonth(since, years * 12 + offset)
    return { month: at, moon: moons.find((moon) => moon.month === at) ?? null, tonight: at === month }
  })
}
