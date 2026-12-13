import { Button } from '@mantine/core'
import { useState, useSyncExternalStore } from 'react'
import { waiting } from '../offline/waiting.ts'

export function SavedChangesProblem() {
  const issue = useSyncExternalStore(waiting.subscribe, waiting.issue)
  const [error, setError] = useState(false)
  if (!issue) return null
  async function save() {
    try {
      const text = await waiting.saved()
      if (text === null) throw new Error()
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'Sky-pending-changes.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      setError(false)
    } catch {
      setError(true)
    }
  }
  return (
    <div className="sky-col sky-waiting-problems-col">
      <div className="sky-waiting-problems" role="status">
        <div className="sky-waiting-problem">
          <span className="sky-waiting-problem-words">
            {issue}
            {error && (
              <span className="sky-waiting-problem-why">
                Cannot read the saved file. Check this browser’s storage access.
              </span>
            )}
          </span>
          <Button variant="secondary" size="compact-sm" onClick={() => void save()}>
            Save a copy
          </Button>
        </div>
      </div>
    </div>
  )
}
