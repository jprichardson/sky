import { useEffect, useState } from 'react'
import type { SlackSuggestion } from '#commands/all/slack/read/lib/targets.ts'
import type { CalendarContact } from '#lib/calendarScheduler/types.ts'
import type { Recipient } from './useMessageDelivery.ts'

const address = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/

function emailMatches(people: CalendarContact[]): Recipient[] {
  const matches = new Map<string, Recipient>()
  for (const { name, emails } of people)
    for (const id of emails) if (!matches.has(id)) matches.set(id, { kind: 'gmail', id, label: name, detail: id })
  return [...matches.values()]
}

function normalize(name: string) {
  return name.trim().replace(/^@/, '').replace(/\s+/g, ' ').toLowerCase()
}

function slackHint(hint: string) {
  const name = hint.trim()
  if (/^(#|@|@?(me|myself|self|yourself|self[ -]dm|notes to self))$/i.test(name)) return ''
  if (/[,;+&<>@]|\s+and\s+/i.test(name.replace(/^@/, ''))) return ''
  return name
}

function slackMatches(recent: SlackSuggestion[], members: Recipient[], value: string, hint: string, loading: boolean) {
  const raw = value || hint
  const needle = normalize(value)
  const preferred = normalize(raw)
  const exact = (row: SlackSuggestion) => row.id === raw || normalize(row.label) === preferred
  const matches = recent.filter(
    ({ kind, label, id }) =>
      !(value.startsWith('@') && kind === 'channel') && (normalize(label).includes(needle) || id === value),
  )
  matches.sort((a, b) => Number(exact(b)) - Number(exact(a)))
  // A cached DM has a conversation ID, while its live profile has a user ID. Prefer the profile with its handle.
  const results: Recipient[] = [...members]
  for (const row of matches) {
    if (results.length >= 10) break
    if (
      members.some(
        (member) => row.id === member.id || (row.kind === 'dm' && normalize(row.label) === normalize(member.label)),
      )
    )
      continue
    const duplicate = matches.some((other) => other !== row && normalize(other.label) === normalize(row.label))
    results.push(duplicate ? { ...row, detail: row.id } : row)
  }

  // Only pin a single resolved recipient. An exact local name can conflict with a similar directory match.
  if (hint) {
    const local = matches.filter(exact)
    const candidates = members.length ? members : local
    if (candidates.length === 1 && !(members[0]?.likely && local.length)) return { suggested: results.shift(), results }
    if (candidates.length) return { results }
  }

  // Links, IDs and channel names have their own resolution path. A person's name is never a destination.
  const channel = /^#.+|(?:^|\/|[?&]id=)[CG][A-Z0-9]{6,}(?:$|[/?&#])/.test(raw)
  const direct = channel || /^[DUW][A-Z0-9]{6,}$/.test(raw) || /^(?:https?:\/\/|slack:)/i.test(raw)
  if (direct && (hint || (!loading && !results.length))) {
    const lookup: Recipient = { id: raw, label: raw, kind: channel ? 'channel' : 'dm', lookup: true }
    if (hint) return { suggested: lookup, results }
    results.push(lookup)
  }
  return { results, missing: hint }
}

export function useRecipientSearch(path: string, email: boolean, query: string, hint: string, enabled: boolean) {
  const [recent, setRecent] = useState<SlackSuggestion[]>()
  const [slackError, setSlackError] = useState(false)
  const [found, setFound] = useState<{ url: string; recipient: string; rows: Recipient[]; failed?: boolean }>()
  const value = query.trim()
  const direct = value || hint.match(/[^\s<>]+@[^\s<>]+/)?.[0] || ''
  const slackPath = `${path}/slack-destinations`
  const recipient = !email && !value ? slackHint(hint) : ''
  const term = email ? value || hint.trim() : (value || recipient).replace(/^@/, '')
  let search = ''
  if (enabled && email) {
    if (term && !address.test(direct)) search = `/meetings/_api/people?q=${encodeURIComponent(term)}`
  } else if (enabled && term.length >= 2 && !/[#/:@]/.test(term) && !/^[CDGUW][A-Z0-9]{6,}$/.test(term)) {
    // The server reads the recipient from this draft. Only put explicitly typed searches in the URL.
    search = recipient ? `${slackPath}?recipient=1` : `${slackPath}?q=${encodeURIComponent(term)}`
  }

  useEffect(() => {
    if (email || !enabled) return
    const controller = new AbortController()
    const { signal } = controller
    void fetch(slackPath, { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const rows: SlackSuggestion[] = await response.json()
        if (signal.aborted) return
        setSlackError(false)
        setRecent(rows)
      })
      .catch(() => {
        if (signal.aborted) return
        setSlackError(true)
        setRecent([])
      })
    return () => controller.abort()
  }, [slackPath, email, enabled])

  useEffect(() => {
    if (!search) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(
      () => {
        void fetch(search, { signal })
          .then(async (response) => {
            if (!response.ok) throw new Error()
            const data = await response.json()
            if (!signal.aborted) setFound({ url: search, recipient, rows: email ? emailMatches(data) : data })
          })
          .catch(() => {
            if (!signal.aborted) setFound({ url: search, recipient, rows: [], failed: true })
          })
      },
      recipient ? 0 : 220,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [search, email, recipient])
  const current = found?.url === search && found.recipient === recipient ? found : undefined
  const rows = current?.rows ?? []
  let error = ''
  if (current?.failed)
    error = email
      ? 'Contact search is unavailable. Enter an email address.'
      : 'Slack member search is unavailable. Choose a recent DM or paste a Slack link.'
  else if (!email && slackError) error = 'Recent conversations are unavailable. Enter a name, #channel or link.'
  const loading = enabled && ((!email && !recent) || Boolean(search && !current))
  const { suggested, results, missing } = email
    ? {
        suggested: undefined,
        missing: undefined,
        results: address.test(direct) ? [{ kind: 'gmail' as const, id: direct, label: direct }] : rows,
      }
    : slackMatches(recent ?? [], rows, value, recipient, loading)
  // A cached conversation can arrive before the directory tells us there are two people with the same name.
  const resolving = !!recipient && loading && !rows.length
  if (missing && enabled && !loading && !error)
    error = `No Slack match for “${missing}”. Search by @handle or paste a DM link.`
  return { suggested, results: enabled ? results : [], error: enabled ? error : '', loading, resolving, recipient }
}
