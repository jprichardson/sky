import { useState } from 'react'
import {
  organizationMatches,
  type OrganizationChoice,
  type ProfileSummary,
} from '../../../service/handler/people/types.ts'
import { assignOrganization, type Destination, type Organizations } from './organizations.ts'

export function useOrganizationEditor(
  { current, past }: Organizations,
  orgs: ProfileSummary[],
  onChange: (next: Organizations) => void,
) {
  const [picker, setPicker] = useState<Destination | null>(null)
  const [history, setHistory] = useState<Organizations[]>([])
  const [announcement, setAnnouncement] = useState('')
  const previous = history.at(-1)
  const ambiguous = [...current, ...past].some((choice) => organizationMatches(choice, orgs).length > 1)

  function change(next: Organizations, message: string) {
    setHistory([...history, { current, past }])
    onChange(next)
    setAnnouncement(message)
    setPicker(null)
  }
  function assign(destination: Destination, choice: OrganizationChoice) {
    const moved = destination.replacing ? ` ${destination.replacing.name} moved to Past.` : ''
    change(
      assignOrganization({ current, past }, destination, choice),
      destination.status === 'current' ? `${choice.name} is current.${moved}` : `${choice.name} moved to Past.`,
    )
  }
  function remove(status: keyof Organizations, choice: OrganizationChoice) {
    const lists = { current, past }
    lists[status] = lists[status].filter((item) => item !== choice)
    change(lists, `${choice.name} removed from this profile.`)
  }
  function undo() {
    if (!previous) return
    setHistory(history.slice(0, -1))
    onChange(previous)
    setAnnouncement('Organization change undone.')
  }
  return {
    current,
    past,
    orgs,
    picker,
    setPicker,
    announcement,
    assign,
    remove,
    undo: previous && !picker ? undo : null,
    blocked: !!picker || ambiguous,
  }
}

export type OrganizationEditor = ReturnType<typeof useOrganizationEditor>
