import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { BuildCheck } from '../../../service/handler/settings/build.ts'
import { AutomaticUpdates } from './AutomaticUpdates.tsx'
import type { SettingsData } from './settings.tsx'
import { Block, mono, plural, Row } from './settingsBlocks.tsx'

function distance({ behind, ahead }: NonNullable<BuildCheck['counts']>, cached: boolean) {
  const target = cached ? 'the last fetched origin/main' : 'origin/main'
  if (behind) return `${plural(behind, 'commit')} behind ${target}${ahead ? ` · ${plural(ahead, 'commit')} ahead` : ''}`
  if (ahead) return `${plural(ahead, 'commit')} ahead of ${target}`
  return cached ? 'Matches the last fetched origin/main' : 'Up to date with origin/main'
}

function commit({ version, date }: SettingsData['about']) {
  return (
    <>
      {date && `${date} · `}
      {version && mono(version)}
    </>
  )
}

type Result = BuildCheck | 'unavailable' | 'offline'

function comparison(result?: Result) {
  if (!result) return { label: 'Checking origin/main…' }
  if (result === 'offline') return { label: 'Couldn’t reach Sky', sub: 'Reconnect to the service and try again.' }
  if (result === 'unavailable')
    return { label: 'Check unavailable', sub: 'The Sky service couldn’t check for updates. Try again.' }
  const { head, origin, counts, cached } = result
  if (!head) return { label: 'No Git commit found', sub: 'Check that Sky is installed from a Git checkout.' }
  if (!origin)
    return {
      label: 'Couldn’t read origin/main',
      sub: 'Check your connection and that the origin remote has a main branch.',
    }
  if (!counts)
    return {
      label: 'Couldn’t compare commit histories',
      sub: 'Check that this checkout has the full history of both branches.',
    }
  return {
    label: distance(counts, cached),
    sub: cached ? 'Sky couldn’t refresh origin/main. Check your connection and try again.' : commit(origin),
  }
}

export function AboutPane({ about }: { about?: SettingsData['about'] }) {
  const [result, setResult] = useState<Result>()
  const [checking, setChecking] = useState(true)
  useEffect(() => {
    if (!checking) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    fetch('/settings/_api/build', { method: 'POST', signal })
      .then<Result>((response) => (response.ok ? response.json() : 'unavailable'))
      .catch(() => 'offline' as const)
      .then((check) => {
        if (controller.signal.aborted) return
        setResult(check)
        setChecking(false)
      })
    return () => controller.abort()
  }, [checking])

  const head = typeof result === 'object' ? result.head : about
  const { label, sub } = comparison(checking ? undefined : result)
  return (
    <>
      <Block>
        <Row
          label={result === 'offline' ? 'Last known HEAD' : 'Current HEAD'}
          sub={head?.version ? commit(head) : checking ? 'Reading commit…' : 'Commit unavailable'}
        >
          <Button size="sm" component="a" href="https://github.com/skywrite/sky/blob/main/docs/upgrade.md">
            How to update
          </Button>
        </Row>
        <Row label={<span role="status">{label}</span>} sub={sub}>
          <Button size="sm" loading={checking} onClick={() => setChecking(true)}>
            Check again
          </Button>
        </Row>
        <Row label="Service" sub="Keeps your notebook in sync." last>
          {result === 'offline' ? 'Out of reach' : result && <span className="sky-set-status">Running</span>}
        </Row>
      </Block>
      <AutomaticUpdates />
    </>
  )
}
