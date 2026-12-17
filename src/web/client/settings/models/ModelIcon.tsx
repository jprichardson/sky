const shapes = {
  tools: (
    <path d="M20.8 7.2a6 6 0 0 1-7.7 7.6L6.7 21.2a2.8 2.8 0 0 1-4-4l6.4-6.4A6 6 0 0 1 16.8 3L13 6.8l.6 3.5 3.5.6Z" />
  ),
  tasks: <path d="m3 6 1.5 1.5L7 4.5M10 6h10M3 12l1.5 1.5L7 10.5m3 1.5h10M3 18l1.5 1.5L7 16.5m3 1.5h10" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
    </>
  ),
  notes: <path d="M13 5H5v16h14v-8m-9-1 9-9 3 3-9 9-4 1 1-4Z" />,
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="3" />
      <path d="M7 3v5m10-5v5M3 11h18m-14 4h2m3 0h2" />
    </>
  ),
  audioFile: (
    <>
      <path d="M13 3H5v18h14V9l-6-6v6h6M8 15h1m2-2v4m3-5v6m2-3h1" />
    </>
  ),
  headphones: (
    <path d="M4 15v-3a8 8 0 0 1 16 0v3M4 13h3v7H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 1-2Zm16 0h-3v7h2a2 2 0 0 0 2-2v-3a2 2 0 0 0-1-2Z" />
  ),
  mic: (
    <>
      <rect x="9" y="2" width="6" height="13" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v4m-4 0h8" />
    </>
  ),
  podcast: (
    <>
      <circle cx="12" cy="11" r="1.8" />
      <path d="M8.5 14.5a5 5 0 0 1 0-7m7 0a5 5 0 0 1 0 7M5.5 17.2a9 9 0 0 1 0-12.4m13 0a9 9 0 0 1 0 12.4M12 13v7m-3 0h6" />
    </>
  ),
  cloud: <path d="M6 18h11a4.5 4.5 0 0 0 .4-9 6 6 0 0 0-11.5 1.4A3.8 3.8 0 0 0 6 18Z" />,
  laptop: (
    <>
      <rect x="4" y="4" width="16" height="12" rx="2" />
      <path d="M4 16 2 20h20l-2-4" />
    </>
  ),
  play: <path d="m7 4 13 8-13 8V4Z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  swap: <path d="m7 4-4 4 4 4M3 8h18m-4 4 4 4-4 4m4-4H3" />,
  chat: (
    <>
      <path d="M7 4h10a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4H9l-5 3v-5a4 4 0 0 1-1-2V8a4 4 0 0 1 4-4Z" />
      <path d="M7 9h10M7 13h6" />
    </>
  ),
  assignments: (
    <>
      <circle cx="6" cy="5" r="2.5" />
      <circle cx="18" cy="5" r="2.5" />
      <circle cx="18" cy="18" r="2.5" />
      <path d="M8.5 5h7M6 7.5V15a3 3 0 0 0 3 3h6.5" />
    </>
  ),
  decision: <path d="M4 12h5a4 4 0 0 0 4-4V6h7M9 12a4 4 0 0 1 4 4v2h7m-3-15 3 3-3 3m0 6 3 3-3 3" />,
  layers: <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5" />,
  frontier: <path d="m2 19 7-12 4 7 3-5 6 10H2Zm5-8 2 1.5 1.8-1" />,
  thinking: <path d="M9 18h6m-5 3h4M8.5 15.5a6.5 6.5 0 1 1 7 0c-.7.5-1 1.2-1.1 2.5H9.6c-.1-1.3-.4-2-1.1-2.5Z" />,
  quick: <path d="m13.3 2-9 11h6.8L10.7 22l9-12h-6.8L13.3 2Z" />,
  balanced: <path d="M12 4v16m-5 0h10M4 7l16-2M6 7l-3 7h6L6 7Zm12-1-3 7h6l-3-7Z" />,
  vision: (
    <>
      <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  right: <path d="m9 5 7 7-7 7" />,
  pin: (
    <>
      <rect x="5.5" y="10" width="13" height="10.5" rx="2.5" />
      <path d="M8.5 10V7a3.5 3.5 0 1 1 7 0v3" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5m0-9v.15" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  external: <path d="M13 5h6v6m0-6-9 9M11 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" />,
}
export type ModelIconName = keyof typeof shapes

export function ModelIcon({ name }: { name: ModelIconName }) {
  return (
    <svg
      className="sky-model-icon"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shapes[name]}
    </svg>
  )
}
