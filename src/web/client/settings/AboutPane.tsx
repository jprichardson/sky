import { Button } from '@mantine/core'
import type { AboutBuild, BuildCheck } from '../../../service/handler/settings/build.ts'
import { AboutTime } from './AboutTime.tsx'
import { AutomaticUpdates } from './AutomaticUpdates.tsx'
import { Block, mono, plural, Row } from './settingsBlocks.tsx'
import { useAbout } from './useAbout.ts'

function distance({ behind, ahead }: NonNullable<BuildCheck['counts']>, cached: boolean) {
  const target = cached ? 'the last fetched origin/main' : 'origin/main'
  if (behind) return `${plural(behind, 'commit')} behind ${target}${ahead ? ` · ${plural(ahead, 'commit')} ahead` : ''}`
  if (ahead) return `${plural(ahead, 'commit')} ahead of ${target}`
  return cached ? 'Matches the last fetched origin/main' : 'Up to date with origin/main'
}

function commit({ version, date, committedAt }: AboutBuild) {
  return (
    <>
      {committedAt !== undefined ? <AboutTime at={committedAt} format="commit" /> : date}
      {date && ' · '}
      {version && mono(version)}
    </>
  )
}

function comparison(result?: BuildCheck) {
  if (!result) return { label: 'Checking origin/main…' }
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
      sub: (
        <>
          {commit(origin)}
          <span className="sky-set-line">Check that this checkout has the full history of both branches.</span>
        </>
      ),
    }
  return {
    label: distance(counts, cached),
    sub: (
      <>
        {commit(origin)}
        {cached && (
          <span className="sky-set-line">Sky couldn’t refresh origin/main. Check your connection and try again.</span>
        )}
      </>
    ),
  }
}

const serviceLabels = {
  connecting: 'Connecting…',
  running: 'Running',
  restarting: 'Restarting…',
  offline: 'Out of reach',
  unavailable: 'Status unavailable',
}

export function AboutPane({ about }: { about?: AboutBuild }) {
  const { service, build, checking, failed, checkAgain, updates } = useAbout()
  const head = build ? build.head : about
  const disconnected = service === 'restarting' || service === 'offline'
  const changed = updates.settings?.buildHead && head?.version && !updates.settings.buildHead.startsWith(head.version)
  const { label, sub } = disconnected
    ? { label: 'Waiting to reconnect', sub: build?.origin && commit(build.origin) }
    : failed
      ? { label: 'Check unavailable', sub: 'Sky couldn’t check for updates. Try again.' }
      : comparison(checking ? undefined : build)
  return (
    <>
      <Block>
        <Row
          label={disconnected || failed || (checking && changed) ? 'Last known HEAD' : 'Current HEAD'}
          sub={
            head?.version
              ? commit(head)
              : checking || service === 'connecting'
                ? 'Reading commit…'
                : 'Commit unavailable'
          }
        >
          <Button size="sm" component="a" href="https://github.com/skywrite/sky/blob/main/docs/upgrade.md">
            How to update
          </Button>
        </Row>
        <Row
          label={<span role="status">{label}</span>}
          sub={
            <>
              {sub}
              {build && (
                <span className="sky-set-line">
                  {build.cached ? 'Last attempt' : 'Last checked'} <AboutTime at={build.checkedAt} />
                </span>
              )}
            </>
          }
        >
          <Button size="sm" loading={checking} disabled={!checkAgain} onClick={checkAgain}>
            Check again
          </Button>
        </Row>
        <Row
          label="Service"
          sub={
            disconnected
              ? 'Sky will reconnect automatically. Showing the last known update status.'
              : service === 'unavailable'
                ? 'Sky couldn’t read update activity. Retrying automatically.'
                : 'Update activity refreshes every 5 seconds.'
          }
          last
        >
          <span role="status" className={service === 'running' ? 'sky-set-status' : undefined}>
            {serviceLabels[service]}
          </span>
        </Row>
      </Block>
      <AutomaticUpdates {...updates} />
    </>
  )
}
