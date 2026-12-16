import {
  emailDraftParts,
  mailbox,
  recipientFields,
  type EmailLists,
  type RecipientField,
} from '#lib/messaging/email.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import type { Turn } from './chat.tsx'

export type EmailForm = EmailLists & { subject: string }
export const fieldLabels = { to: 'To', cc: 'Cc', bcc: 'Bcc' } as const

const address = /[\w.!#$%&'*+/=?^_`{|}~-]+@[\w-]+(?:\.[\w-]+)+/g

/** Typed or pasted recipients must all be accounted for, including display-name <mailbox> pairs. */
export function parseAddresses(value: string): string[] | undefined {
  const parts = value
    .replace(/(^|[,;\r\n])[ \t]*(?:"[^"\r\n]*"[ \t]*|[^,;\r\n<>@]*)<([^<>\r\n]+)>/g, '$1 $2 ')
    .trim()
    .split(/[\s,;]+/)
    .filter(Boolean)
  return parts.length && parts.every((part) => mailbox.safeParse(part).success) ? parts : undefined
}

export function addAddresses(form: EmailForm, field: RecipientField, entries: string[]) {
  const unique = new Set(recipientFields.flatMap((key) => form[key].map((email) => email.toLowerCase())))
  const added: string[] = []
  for (const entry of entries) {
    const key = entry.toLowerCase()
    if (unique.has(key)) continue
    added.push(entry)
    unique.add(key)
  }
  return { ...form, [field]: [...form[field], ...added] }
}

function addressedTo(source: string, explicit = false): EmailLists {
  const lists: EmailLists = { to: [], cc: [], bcc: [] }
  const lines = source
    .replace(/\[[^\]\n]*\]\(mailto:([^)]+)\)/gi, '<$1>')
    .replace(/[`*]/g, '')
    .replace(/(\band\b|[,;:])\s*\r?\n[ \t]*(?=[\w<.+-]+@)/gi, '$1 ')
    .split(/\r?\n/)
  for (const line of lines) {
    // Pasted correspondence may have its own To and Cc headers below the sender.
    if (/^\s*(?:from\s*:|[- ]*forwarded message|on .+ wrote:\s*$)/i.test(line)) break
    if (
      !line.includes('@') ||
      /^\s*>/.test(line) ||
      /\b(?:not|never|exclude|except|instead of|don['’]t|remove)\b/i.test(line)
    )
      continue
    const labels = [
      ...line.matchAll(/\b(bcc|cc|blind copy|to|recipients?|email addresses|email|e-mail)\b(?:\s*:\s*|\s+)/gi),
    ]
    if (explicit) lists.to.push(...(line.slice(0, labels[0]?.index).match(address) ?? []))
    for (const [i, label] of labels.entries()) {
      const key = label[1]!.toLowerCase()
      const field = key === 'bcc' || key === 'blind copy' ? 'bcc' : key === 'cc' ? 'cc' : 'to'
      const before = line.slice(0, label.index).trim()
      if (
        !explicit &&
        key === 'to' &&
        before &&
        !label[0].includes(':') &&
        !/\b(?:draft|mail|email|send|sending|sent|deliver|address|addressed|forward|message|write|reply|intro|introduction)\b/i.test(
          before,
        )
      )
        continue
      const after = line.slice(label.index + label[0].length, labels[i + 1]?.index)
      let end = 0
      for (const found of after.matchAll(address)) {
        const gap = after.slice(end, found.index)
        if (
          /\b(from|sender|signature|via|reply-to|using|at the bottom|contact|example|about|account|mailbox|inbox)\b|[.!?]\s/i.test(
            gap,
          )
        )
          break
        const name = (end ? gap.replace(/^[\s>),;&]*(?:and\s+)?/i, '') : gap).trim()
        if (name && !/^(?:[\p{L}'’-]+(?:[ \t]+[\p{L}'’-]+){0,4})?[ \t]*[<(]?$/u.test(name)) break
        if (end && name && !/[<(]$/.test(name)) break
        if (mailbox.safeParse(found[0]).success) lists[field].push(found[0])
        end = found.index + found[0].length
      }
    }
  }
  return lists
}

/** Restrict inference to this draft's own requests and replies. Never mine the letter or the rest of the transcript. */
export function initialEmail(
  draft: WritingDraftView,
  turns: readonly Pick<Turn, 'role' | 'content'>[],
  positions: ReadonlyMap<string, number>,
  drafts: readonly WritingDraftView[],
): EmailForm {
  const version = currentDraftVersion(draft)
  const { subject } = emailDraftParts(version.text)
  // Never substitute addresses mentioned in commentary for a Gmail reply's verified sender.
  if (draft.input.gmailReplyTo) return { to: [], cc: [], bcc: [], subject }
  const { recipient, context, instruction } = draft.input
  const sources = [addressedTo(recipient, true)]
  const first = draft.turn * 2 - 1
  for (const index of new Set([positions.get(draft.id) ?? first, first])) {
    if (
      index < 1 ||
      drafts.some(
        (other) => other.id !== draft.id && (other.turn * 2 - 1 === index || positions.get(other.id) === index),
      )
    )
      continue
    const reply = turns[index]
    const request = turns[index - 1]
    if (request?.role === 'user') sources.push(addressedTo(request.content))
    if (reply?.role === 'assistant') {
      let outside = reply.content
      for (const { text } of draft.versions) outside = outside.replaceAll(text, '')
      sources.push(addressedTo(outside))
    }
  }
  for (const source of [version.direction, instruction]) {
    if (source && source !== version.text) sources.push(addressedTo(source))
  }
  // Context may describe an older conversation. Never supplement explicit recipients with its copy list.
  if (
    context &&
    context !== version.text &&
    !sources.some((source) => recipientFields.some((key) => source[key].length))
  )
    sources.push(addressedTo(context))
  let form: EmailForm = { to: [], cc: [], bcc: [], subject }
  // Never promote a blind copy into a visible field when two descriptions overlap.
  for (const field of ['bcc', 'cc', 'to'] as const) {
    const values = sources.find((source) => source[field].length)?.[field] ?? []
    form = addAddresses(
      form,
      field,
      values.filter((item) => mailbox.safeParse(item).success),
    )
  }
  return form
}
