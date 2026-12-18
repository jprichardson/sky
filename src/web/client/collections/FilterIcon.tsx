import type { Field } from '../../../service/handler/collections/types.ts'
const clock = 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2'
const shapes = {
  series: 'M4 5h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1M7 3v4m10-4v4M3 10h18',
  tag: 'M3 4v8l9 9 9-9-9-9H4a1 1 0 0 0-1 1M8 8h.1',
  kind: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
  project: 'M3 7h18v13H3zM8 7V4h8v3M3 12q9 3 18 0M12 12v3',
  date: clock,
  until: clock,
  query: 'M4 5h16v14H4zM8 9h8M8 13h5',
  text: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  close: 'M6 6l12 12M6 18 18 6',
  tune: 'M3 7h4m5 0h9M3 17h10m5 0h3M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  back: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
  plus: 'M5 12h14M12 5v14',
  enter: 'M20 6v8H4m6-6-6 6 6 6',
}
export function FilterIcon({ name, size = 18 }: { name: Field | keyof typeof shapes; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      style={{ flexShrink: 0 }}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={shapes[name]} />
    </svg>
  )
}
