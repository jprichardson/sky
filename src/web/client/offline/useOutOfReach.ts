import { useSyncExternalStore } from 'react'
import { reach } from './reach.ts'

/** True while the Mac is out of reach and the screen shows what this device saved (reach.ts). */
export function useOutOfReach(): boolean {
  return useSyncExternalStore(reach.subscribe, reach.away)
}
