import { homedir } from 'node:os'
import * as path from 'node:path'

/** Resolve an explicit home too, so upgrade rehearsals and tests stay in their own installation. */
export const skyLocalDir = (home: string): string => path.join(home, '.sky')

/** Available before config.jsonc is read. This machine owns its settings, browser sessions and runtime. */
export const DIR_SKY_LOCAL = skyLocalDir(homedir())

/** Each child is a separate Sky notebook, with matching data and local directories. */
export const AGENTS_FOLDER = 'agents'

/** Reserve only the top-level name, including alternate casing on case-insensitive filesystems. */
export function isAgentPath(relative: string): boolean {
  return relative.split('/', 1)[0].toLowerCase() === AGENTS_FOLDER
}
