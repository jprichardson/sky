import { Button, Group, NumberInput, Switch } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { InferenceSettings } from '#lib/agents/inference/manager.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { request } from './request.ts'

export function SharedModels({ agent }: { agent: AgentSummary }) {
  const path = '/' + agent.key + '/inference'
  const [status, setStatus] = useState<InferenceSettings>()
  const [error, setError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const [requests, setRequests] = useState<string | number>()
  const [images, setImages] = useState<string | number>()
  const [revision, reload] = useState(0)
  useEffect(() => {
    if (saving) return
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      try {
        const data = await request<InferenceSettings>(path, { signal: controller.signal })
        if (controller.signal.aborted) return
        setStatus(data)
        setError('')
        timer = window.setTimeout(refresh, data.enabled && !data.connected ? 4000 : 15000)
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load model access.')
      }
    }
    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, revision, saving])
  async function save(enabled: boolean) {
    if (!status || saving) return
    setSaving(true)
    setSaveError('')
    try {
      const next = await request<InferenceSettings>(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled,
          dailyRequests: enabled ? (requests ?? status.dailyRequests) : status.dailyRequests,
          dailyImages: enabled ? (images ?? status.dailyImages) : status.dailyImages,
        }),
      })
      setStatus(next)
      setRequests(undefined)
      setImages(undefined)
      setError('')
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not update access. Check your Sky connection and retry.')
    } finally {
      setSaving(false)
    }
  }

  const valid = (value: number | string | undefined, max: number, min: number) =>
    value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max)
  const invalid = !valid(requests, 10000, 1) || !valid(images, 100, 0)
  return (
    <section className="sky-agent-info" aria-label="Shared models">
      <Group justify="space-between">
        <h2>Shared models</h2>
        {status && (
          <Switch
            label="Use my connections"
            labelPosition="left"
            checked={status.enabled}
            disabled={saving || (!status.enabled && invalid)}
            onChange={(event) => void save(event.currentTarget.checked)}
          />
        )}
      </Group>
      <p>
        Let {agent.name} use your AI providers for reasoning, images and transcription. Your Sky keeps the keys.
        Provider charges apply.
      </p>
      {status && (
        <>
          <Group mt="md" align="end">
            <NumberInput
              label="Requests per day"
              min={1}
              max={10000}
              allowDecimal={false}
              value={requests ?? status.dailyRequests}
              onChange={setRequests}
              disabled={saving}
              w={175}
            />
            <NumberInput
              label="Images per day"
              min={0}
              max={100}
              allowDecimal={false}
              value={images ?? status.dailyImages}
              onChange={setImages}
              disabled={saving}
              w={165}
            />
            {status.enabled && (requests !== undefined || images !== undefined) && (
              <Button onClick={() => void save(true)} disabled={invalid} loading={saving}>
                Save limits
              </Button>
            )}
          </Group>
          <p aria-live="polite">
            {status.enabled
              ? status.connected
                ? 'Connected'
                : 'Waiting for the agent and your Sky to connect'
              : 'Sharing off'}{' '}
            · {status.usage.requests} requests today, including {status.usage.images}{' '}
            {status.usage.images === 1 ? 'image' : 'images'}. Token counts and retries count toward the limit.
          </p>
        </>
      )}
      {agent.hasCredentialBindings && (
        <p>
          This VM also has separate credentials. Turning off sharing or changing these limits won’t restrict requests
          made with them.
        </p>
      )}
      {saveError && <p role="alert">{saveError}</p>}
      {error && (
        <p role="alert">
          {error} <Button onClick={() => reload((n) => n + 1)}>Retry</Button>
        </p>
      )}
    </section>
  )
}
