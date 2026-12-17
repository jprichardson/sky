import { Button } from '@mantine/core'

export function OrganizationUndo({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <Button
      size="compact-sm"
      variant="primary-quiet"
      className="sky-people-org-undo"
      title="Undo the last organization change"
      disabled={disabled}
      onClick={onClick}
      leftSection={
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8 4 3 9l5 5M3 9h11a6 6 0 0 1 0 12h-3" />
        </svg>
      }
    >
      Undo
    </Button>
  )
}
