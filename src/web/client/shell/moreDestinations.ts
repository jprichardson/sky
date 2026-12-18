import { extensionNavItems } from '../extensions/extensions.tsx'
import type { SidebarExperiments } from '../settings/settings.tsx'
import type { SidebarIconName } from './sidebarIcon.tsx'

export interface MoreLink {
  href: string
  label: string
  icon: SidebarIconName
}

const records: MoreLink[] = [
  { href: '/projects', label: 'Projects', icon: 'projects' },
  { href: '/agents', label: 'Agents', icon: 'agents' },
  { href: '/collections', label: 'Collections', icon: 'collections' },
  { href: '/people', label: 'People', icon: 'people' },
  { href: '/orgs', label: 'Organizations', icon: 'orgs' },
  { href: '/places', label: 'Places', icon: 'places' },
]

const tools: MoreLink[] = [
  { href: '/whiteboard', label: 'Whiteboard', icon: 'whiteboard' },
  { href: '/automations', label: 'Automations', icon: 'automations' },
  { href: '/explorer', label: 'Explorer', icon: 'explorer' },
  { href: '/recurring', label: 'Recurring', icon: 'recurring' },
]

const settings: MoreLink = { href: '/settings', label: 'Settings', icon: 'settings' }

export function moreDestinations(experiments: SidebarExperiments) {
  const available = [...tools]
  if (experiments.outbox) available.push({ href: '/outbox', label: 'Outbox', icon: 'outbox' })
  for (const entry of extensionNavItems) available.push({ ...entry, icon: 'extension' })
  return [
    { label: 'Notebook', links: records },
    { label: 'Tools', links: available },
    { label: 'Settings', links: [settings] },
  ]
}
