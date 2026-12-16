const paths = {
  attach: 'M21 11 12 20a6 6 0 0 1-8.5-8.5L13 2a4 4 0 1 1 5.7 5.7l-9.4 9.4a2 2 0 1 1-2.8-2.8L15 5.8',
  draft: 'M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8 M18 2l4 4-11 11-5 1 1-5Z',
  right: 'm9 6 6 6-6 6',
  back: 'M19 12H5m6-6-6 6 6 6',
  self: 'M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2 M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  dm: 'M21 11a9 9 0 0 1-9 9 10 10 0 0 1-4-.8L3 21l1.6-5a9 9 0 1 1 16.4-5Z',
  group:
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  reply: 'M9 5 3 11l6 6M4 11h9a7 7 0 0 1 7 7v1',
  channel: 'M5 9h16M3 15h16M10 3 6 21M18 3l-4 18',
  gmail: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M3 6l9 7 9-7',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3 M5 10h14v11H5Z',
}

export function RecipientIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      className="sky-send-icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
}
