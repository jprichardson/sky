import { Button } from '@mantine/core'
import { Row } from '../settings/settingsBlocks.tsx'
import { extensionSettingsHref } from './extensions.tsx'
import { extensionModules } from './extensionsGenerated.ts'

export function ExtensionConnectionRows({ navigate }: { navigate: (to: string) => void }) {
  return extensionModules.map(({ id, name, ui }) =>
    ui.connection && ui.Settings ? (
      <Row key={id} label={name} sub={ui.connection.summary}>
        <Button
          size="compact-sm"
          aria-label={`Manage ${name} connection`}
          onClick={() => navigate(extensionSettingsHref(id))}
        >
          Manage
        </Button>
      </Row>
    ) : null,
  )
}
