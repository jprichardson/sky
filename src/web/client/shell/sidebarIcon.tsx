const icons = {
  collections: <path d="m2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5" />,
  agents: (
    <>
      <rect x="3" y="6.5" width="16" height="14" rx="2.5" />
      <path d="M6 6.5v-1A2.5 2.5 0 0 1 8.5 3H19a2 2 0 0 1 2 2v12M6.5 17c.6-3.4 6.4-3.4 7 0M15 11h1.5M15 14h1.5" />
      <circle cx="10" cy="11" r="2" />
    </>
  ),
  projects: (
    <>
      <rect x="2.5" y="7" width="19" height="14" rx="2.5" />
      <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12.5a29 29 0 0 0 18 0M12 12v3" />
    </>
  ),
  people: (
    <>
      <circle cx="10" cy="7" r="3.5" />
      <path d="M3 20v-1a7 7 0 0 1 14 0v1M16.5 4.5a3.3 3.3 0 0 1 0 6M18 14a5 5 0 0 1 3 4.5V20" />
    </>
  ),
  orgs: <path d="M3 21h18M5 21V4h10v17m0-12h4v12M8 8h1m2 0h1m-4 4h1m2 0h1m-4 4h1m2 0h1" />,
  places: (
    <>
      <path d="M19.5 9.5c0 5-7.5 12-7.5 12s-7.5-7-7.5-12a7.5 7.5 0 1 1 15 0Z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </>
  ),
  whiteboard: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M2 17h20m-9 0v-2.5h4V17M8 21l2-4m6 4-2-4" />
    </>
  ),
  automations: <path d="m13.3 2-9 11h6.8L10.7 22l9-12h-6.8L13.3 2Z" />,
  explorer: <path d="M3 7V5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  recurring: <path d="m16 3 4 4-4 4M4 12V10a3 3 0 0 1 3-3h13M8 21l-4-4 4-4m12-1v2a3 3 0 0 1-3 3H4" />,
  extension: <path d="M4 4h6a2.5 2.5 0 1 1 5 0h5v6a2.5 2.5 0 1 0 0 5v5h-6a2.5 2.5 0 1 0-5 0H4Z" />,
  settings: (
    <>
      <path d="m9.5 3-.5 2a7.5 7.5 0 0 0-1.4.8l-2-.5-2.5 4.3 1.5 1.4a7.5 7.5 0 0 0 0 1.6L3.1 14l2.5 4.3 2-.5a7.5 7.5 0 0 0 1.4.8l.5 2h5l.5-2a7.5 7.5 0 0 0 1.4-.8l2 .5 2.5-4.3-1.5-1.4a7.5 7.5 0 0 0 0-1.6l1.5-1.4-2.5-4.3-2 .5A7.5 7.5 0 0 0 15 5l-.5-2h-5Z" />
      <circle cx="12" cy="11.8" r="3" />
    </>
  ),
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  // The sun coming up over the horizon, beside Today's full sun.
  future: <path d="M2 18h20M6 18a6 6 0 0 1 12 0M12 5v3M4.2 10.2l2.1 2.1M19.8 10.2l-2.1 2.1" />,
  chat: (
    <>
      <path d="M7 4h10a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4H9l-5 3v-5a4 4 0 0 1-1-2V8a4 4 0 0 1 4-4Z" />
      <path d="M7 9h10M7 13h6" />
    </>
  ),
  outbox: <path d="M4 11 3 19a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2l-1-8M3.5 15H8l1.5 3h5l1.5-3h4.5M12 12V2m-4 4 4-4 4 4" />,
  // The phone's bar: More holds everything else, and search sits beside it.
  more: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.8" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
}

export type SidebarIconName = keyof typeof icons

export function SidebarIcon({ name }: { name: SidebarIconName }) {
  return (
    <svg
      className="sky-side-icon"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {icons[name]}
    </svg>
  )
}
