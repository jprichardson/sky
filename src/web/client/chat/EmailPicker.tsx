import { Button, CloseButton, Loader, UnstyledButton } from '@mantine/core'
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import {
  mailbox,
  recipientFields,
  type GmailReply,
  type GmailReplySource,
  type RecipientField,
} from '#lib/messaging/email.ts'
import { addAddresses, fieldLabels, parseAddresses, type EmailForm } from './emailRecipients.ts'
import { useRecipientSearch } from './useRecipientSearch.ts'
import './EmailPicker.css'

const empty = { to: '', cc: '', bcc: '' }

type Fields = {
  form: EmailForm
  onChange: (form: EmailForm) => void
  onSubmit: (form: EmailForm, saveDraft: boolean) => void
  sender: string
  canSend: boolean
  hint: string
}

type Thread = {
  source: GmailReplySource
  replying: boolean
  reply?: GmailReply
  problem?: string
  retry: () => void
  toggle: () => void
}

export function EmailPicker({ thread, ...fields }: Fields & { thread?: Thread }) {
  if (!thread)
    return (
      <div className="sky-email-picker">
        <EmailFields {...fields} />
      </div>
    )
  const { source, replying, reply, problem, retry, toggle } = thread
  return (
    <div className="sky-email-picker">
      <div className="sky-email-thread">
        {replying ? (
          <a href={gmailThreadUrl(source.account, source.threadId)} target="_blank" rel="noopener noreferrer">
            Reply in thread ↗
          </a>
        ) : (
          <span>New email</span>
        )}
        <UnstyledButton className="sky-email-link" onClick={toggle}>
          {replying ? 'New email' : 'Reply in thread'}
        </UnstyledButton>
      </div>
      {replying && fields.sender.toLowerCase() !== source.account.toLowerCase() ? (
        <p role="alert">Select {source.account} to reply in this thread, or choose New email.</p>
      ) : replying && problem ? (
        <p role="alert">
          {problem}{' '}
          <UnstyledButton className="sky-email-link" onClick={retry}>
            Try again
          </UnstyledButton>
        </p>
      ) : replying && !reply ? (
        <p role="status">Checking the original email…</p>
      ) : (
        <EmailFields {...fields} key={replying ? 'reply' : 'new'} replying={replying} />
      )}
    </div>
  )
}

function EmailFields({
  form,
  onChange,
  onSubmit,
  sender,
  canSend,
  hint,
  replying = false,
}: Fields & { replying?: boolean }) {
  const id = useId()
  const [open, setOpen] = useState({ cc: !!form.cc.length, bcc: !!form.bcc.length })
  const [active, setActive] = useState<RecipientField>('to')
  const [queries, setQueries] = useState(empty)
  const [problem, setProblem] = useState('')
  const fields = useRef<Partial<Record<RecipientField | 'subject', HTMLInputElement>>>({})
  const term = queries[active].trim()
  const suggestedName = active === 'to' && !form.to.length && !/[@,;]/.test(hint) ? hint : ''
  const { results, loading, error } = useRecipientSearch('', true, term, suggestedName, true)
  const chosen = new Set(recipientFields.flatMap((key) => form[key].map((email) => email.toLowerCase())))
  const options = results.filter(({ id }) => !chosen.has(id.toLowerCase()) && mailbox.safeParse(id).success)
  const focus = (field: RecipientField) => {
    setActive(field)
    requestAnimationFrame(() => fields.current[field]?.focus())
  }
  const change = (key: RecipientField, value: string) => {
    setActive(key)
    setQueries({ ...queries, [key]: value })
    setProblem('')
  }
  const add = (key: RecipientField, entries: string[]) => {
    const incoming = new Set(entries.map((email) => email.toLowerCase()))
    for (const other of recipientFields) {
      if (other === key) continue
      const conflict = form[other].find((email) => incoming.has(email.toLowerCase()))
      if (!conflict) continue
      change(key, entries.join(', '))
      setProblem(`Remove ${conflict} from ${fieldLabels[other]} before adding it to ${fieldLabels[key]}.`)
      focus(key)
      return
    }
    const added = addAddresses(form, key, entries)
    onChange(added)
    change(key, '')
    if (added[key].length === form[key].length) setProblem('That address is already on this email.')
    focus(key)
  }
  const remove = (key: RecipientField, address: string) => {
    if (replying && key === 'to' && address === form.to[0]) {
      setProblem('Choose New email to change the original recipient.')
      return
    }
    onChange({ ...form, [key]: form[key].filter((value) => value !== address) })
    setProblem('')
    focus(key)
  }
  const submit = (saveDraft: boolean) => {
    let next = form
    for (const key of recipientFields) {
      if (!queries[key].trim()) continue
      const entries = parseAddresses(queries[key])
      if (!entries) {
        setProblem(`Choose a contact or enter a full email address in ${fieldLabels[key]}.`)
        focus(key)
        return
      }
      const updated = addAddresses(next, key, entries)
      if (updated[key].length - next[key].length !== entries.length) {
        setProblem('A recipient appears twice. Keep each address in one field.')
        focus(key)
        return
      }
      next = updated
    }
    setQueries(empty)
    onChange(next)
    if (!next.to.length) {
      setProblem('Add a recipient in To.')
      focus('to')
    } else if (!saveDraft && !next.subject.trim()) {
      setProblem('Add a subject before sending.')
      fields.current.subject?.focus()
    } else onSubmit(next, saveDraft)
  }
  const navigate = (event: KeyboardEvent<HTMLDivElement>, key: RecipientField) => {
    if (event.nativeEvent.isComposing) return
    const input = fields.current[key]
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.sky-email-options button'))
    const at = rows.indexOf(event.target as HTMLButtonElement)
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (at >= 0 || event.target === input)) {
      event.preventDefault()
      const next = event.key === 'ArrowDown' ? at + 1 : at < 0 ? rows.length - 1 : at - 1
      ;(rows[next] ?? input)?.focus()
    }
    if (event.target !== input) return
    if (event.key === 'Backspace' && !queries[key] && form[key].length) {
      event.preventDefault()
      remove(key, form[key].at(-1)!)
    }
    if (!['Enter', ',', ';', 'Tab'].includes(event.key)) return
    const entries = parseAddresses(queries[key])
    if (event.key === 'Tab' && !entries) return
    event.preventDefault()
    if (entries) add(key, entries)
    else if (term && event.key === 'Enter' && options.length === 1 && !loading) add(key, [options[0]!.id])
    else if (term) setProblem('Choose a contact or enter a full email address.')
  }
  return (
    <>
      {recipientFields.map((key) => {
        if (key !== 'to' && !open[key]) return null
        const label = fieldLabels[key]
        const selecting = active === key && (term || suggestedName)
        return (
          <div className="sky-email-field" key={key} onKeyDown={(event) => navigate(event, key)}>
            <div className="sky-email-line">
              <label htmlFor={id + key}>{label}</label>
              <div className="sky-email-addresses">
                {form[key].map((email) => {
                  const domain = email.lastIndexOf('@') + 1
                  return (
                    <span className="sky-email-chip" key={email}>
                      <span>
                        {email.slice(0, domain)}
                        <wbr />
                        {email.slice(domain)}
                      </span>
                      {(!replying || key !== 'to' || email !== form.to[0]) && (
                        <CloseButton
                          size="sm"
                          aria-label={`Remove ${email} from ${label}`}
                          onClick={() => remove(key, email)}
                        />
                      )}
                    </span>
                  )
                })}
                <div className="sky-email-entry">
                  <input
                    id={id + key}
                    ref={(el) => {
                      fields.current[key] = el ?? undefined
                    }}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    inputMode="email"
                    aria-label={label}
                    placeholder={form[key].length ? 'Add another…' : 'Name or email'}
                    value={queries[key]}
                    onFocus={() => setActive(key)}
                    onChange={(event) => change(key, event.currentTarget.value)}
                    onPaste={(event) => {
                      const values = parseAddresses(event.clipboardData.getData('text'))
                      if (
                        values &&
                        (!queries[key] ||
                          event.currentTarget.selectionEnd! - event.currentTarget.selectionStart! ===
                            queries[key].length)
                      ) {
                        event.preventDefault()
                        add(key, values)
                      }
                    }}
                  />
                  {selecting && loading && <Loader size={14} />}
                  {key === 'to' && (
                    <div className="sky-email-shortcuts">
                      {!replying && !chosen.has(sender.toLowerCase()) && (
                        <UnstyledButton className="sky-email-link" title={sender} onClick={() => add(key, [sender])}>
                          Self
                        </UnstyledButton>
                      )}
                      {(['cc', 'bcc'] as const).map(
                        (field) =>
                          !open[field] && (
                            <UnstyledButton
                              key={field}
                              className="sky-email-link"
                              onClick={() => {
                                setOpen({ ...open, [field]: true })
                                focus(field)
                              }}
                            >
                              {fieldLabels[field]}
                            </UnstyledButton>
                          ),
                      )}
                    </div>
                  )}
                  {key !== 'to' && !form[key].length && !queries[key] && (
                    <CloseButton
                      size="sm"
                      aria-label={`Hide ${label}`}
                      onClick={() => {
                        setOpen({ ...open, [key]: false })
                        focus('to')
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
            {selecting && (
              <div className="sky-email-options">
                {options.map((row) => (
                  <UnstyledButton className="sky-send-row" key={row.id} onClick={() => add(key, [row.id])}>
                    <span>
                      {row.label}
                      {row.detail && <small>{row.detail}</small>}
                    </span>
                  </UnstyledButton>
                ))}
                {error && <p role="status">{error}</p>}
                {!loading && !error && term && !options.length && (
                  <p role="status">
                    {chosen.has(term.toLowerCase()) ? 'Already added.' : 'No matches. Enter a full email address.'}
                  </p>
                )}
              </div>
            )}
          </div>
        )
      })}
      <div className="sky-email-line sky-email-subject">
        <label htmlFor={id + 'subject'}>Subject</label>
        <input
          id={id + 'subject'}
          ref={(el) => {
            fields.current.subject = el ?? undefined
          }}
          value={form.subject}
          readOnly={replying}
          title={replying ? 'Choose New email to change the subject.' : undefined}
          maxLength={300}
          autoComplete="off"
          placeholder={canSend ? 'Add a subject' : 'Optional'}
          onChange={(event) => {
            setProblem('')
            onChange({ ...form, subject: event.currentTarget.value })
          }}
        />
      </div>
      {problem && <p role="alert">{problem}</p>}
      <div className="sky-email-actions">
        {!canSend && (
          <span>
            Sending is off{' '}
            <a target="_blank" rel="noopener noreferrer" href="/settings/connections/google">
              Settings ↗
            </a>
          </span>
        )}
        <Button size="sm" variant={canSend ? 'subtle' : 'delivery'} onClick={() => submit(true)}>
          Create draft
        </Button>
        {canSend && (
          <Button size="sm" variant="delivery" onClick={() => submit(false)}>
            {replying ? 'Review reply' : 'Review email'}
          </Button>
        )}
      </div>
    </>
  )
}
