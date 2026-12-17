import { settingsHref } from '../settingsRoutes.ts'

export const assignmentsHref = settingsHref('models')
export const libraryHref = `${assignmentsHref}/presets`
export const tasksHref = `${assignmentsHref}/tasks`
export const taskHref = (task: string) => `${tasksHref}/${encodeURIComponent(task)}`
export const toolsHref = `${assignmentsHref}/tools`
export const toolHref = (tool: string) => `${toolsHref}/${encodeURIComponent(tool)}`
export const roleHref = (role: string) => `${assignmentsHref}/roles/${encodeURIComponent(role)}`
export const presetHref = (name: string) => `${libraryHref}/edit/${encodeURIComponent(name)}`

export const modelViews = {
  assignments: { href: assignmentsHref, prefix: `${assignmentsHref}/roles/`, kind: 'role', title: 'Models' },
  tasks: { href: tasksHref, prefix: `${tasksHref}/`, kind: 'task', title: 'Models by task' },
  tools: { href: toolsHref, prefix: `${toolsHref}/`, kind: 'tool', title: 'Models by tool' },
  library: { href: libraryHref, prefix: `${libraryHref}/edit/`, kind: 'preset', title: 'Preset library' },
} as const

type View = keyof typeof modelViews
type Detail = { kind: (typeof modelViews)[View]['kind']; name: string } | { kind: 'decisions' | 'new' }

export function modelsRoute(path: string): { view: View; detail: Detail | null } {
  const clean = path.replace(/\/$/, '')
  const view =
    (['library', 'tasks', 'tools'] as const).find((name) => {
      const { href } = modelViews[name]
      return clean === href || clean.startsWith(`${href}/`)
    }) ?? 'assignments'
  if (
    [
      '/settings/decisions',
      '/settings/ai/decisions',
      `${assignmentsHref}/decisions`,
      `${libraryHref}/decisions`,
    ].includes(clean)
  )
    return { view, detail: { kind: 'decisions' } }
  if (clean === `${libraryHref}/new`) return { view, detail: { kind: 'new' } }
  const { prefix, kind } = modelViews[view]
  if (clean.startsWith(prefix)) {
    try {
      return {
        view,
        detail: {
          kind,
          name: decodeURIComponent(clean.slice(prefix.length)),
        },
      }
    } catch {
      // A malformed bookmark can still open its assignments or library.
    }
  }
  return { view, detail: null }
}
