import { readdirSync } from 'node:fs'
import * as path from 'node:path'
import { isAgentPath } from './roots.ts'

/**
 * Named folders first in scanner order, then custom folders by name.
 * Hidden folders and the agents/ tree of independent notebooks stay out.
 * A notebook that isn't there yet leaves just the named folders.
 */
export function notebookDirs(base: string, named: string[]): string[] {
  let found: string[]
  try {
    found = readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !isAgentPath(entry.name))
      .map((entry) => path.join(base, entry.name))
  } catch {
    return named
  }
  const known = new Set(named)
  return [...named, ...found.filter((dir) => !known.has(dir)).sort()]
}
