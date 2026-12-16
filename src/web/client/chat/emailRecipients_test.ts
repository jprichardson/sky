import { emailDraftParts, sameRecipients } from '#lib/messaging/email.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { assert, test } from '#test'
import { initialEmail, parseAddresses } from './emailRecipients.ts'

const text = 'Subject: Jane <> Alex\n\nPlease forward updates to team@example.com.'
const draft: WritingDraftView = {
  id: 'atlas',
  source: 'chat:main',
  created: '',
  updated: '',
  turn: 1,
  revision: 1,
  input: { medium: 'Email', recipient: 'Jane Doe, Alex Doe', meaning: text, context: '', instruction: '' },
  versions: [{ version: 1, text, author: 'sky', created: '', direction: '', accepted: false }],
}
const jane = 'jane@atlas.example'
const alex = 'alex@example.com'

test('email suggestions belong to the addressed card', () => {
  const turns = [
    { role: 'user', content: 'Write an introduction from owner@example.com.' },
    {
      role: 'assistant',
      content:
        '> Subject: Jane <> Alex\n>\n> Please forward updates to team@example.com.\n\nSave a Gmail draft to `jane@atlas.example` and\n[Alex](mailto:alex@example.com).\nCc: Sam Doe <sam@example.com>\nBcc: private@example.com',
    },
    { role: 'user', content: 'Write a separate letter to other@example.com.' },
    { role: 'assistant', content: 'Send to other@example.com?' },
  ] as const
  const first = initialEmail(draft, turns, new Map(), [draft])
  const other = initialEmail(draft, turns, new Map(), [draft, { ...draft, id: 'second' }])
  const edited = initialEmail(
    {
      ...draft,
      input: { ...draft.input, recipient: 'Jane <jane@atlas.example>, Pat <pat@example.com>; Bcc: pat@example.com' },
    },
    [],
    new Map(),
    [draft],
  )
  assert({
    given: 'two named recipients, visible and blind copies, a quoted address and an unrelated later letter',
    should: 'use only the associated explicit fields, abstain on a shared reply and keep blind addresses private',
    actual: [first, other, edited],
    expected: [
      { subject: 'Jane <> Alex', to: [jane, alex], cc: ['sam@example.com'], bcc: ['private@example.com'] },
      { subject: 'Jane <> Alex', to: [], cc: [], bcc: [] },
      { subject: 'Jane <> Alex', to: [jane], cc: [], bcc: ['pat@example.com'] },
    ],
  })
})

test('email edits keep the subject and recipient fields distinct', () => {
  assert({
    given: 'a pasted list, an invalid paste, Markdown labels, regular body text and an attempted field swap',
    should: 'accept only complete addresses and split only a leading subject header',
    actual: [
      parseAddresses('"Doe, Jane" <jane@atlas.example>; Alex Doe <alex@example.com>'),
      parseAddresses('jane@atlas.example, invalid'),
      emailDraftParts('**Subject:** Atlas\r\n\r\nHi'),
      emailDraftParts('**Subject: Atlas**\n\nHi'),
      emailDraftParts('Hi\n\nSubject: Atlas'),
      sameRecipients({ to: jane, bcc: [alex] }, { to: [jane], cc: [alex] }),
    ],
    expected: [
      [jane, alex],
      undefined,
      { subject: 'Atlas', body: 'Hi' },
      { subject: 'Atlas', body: 'Hi' },
      { subject: '', body: 'Hi\n\nSubject: Atlas' },
      false,
    ],
  })
})

test('email suggestions ignore copies in source correspondence', () => {
  const form = initialEmail(
    {
      ...draft,
      input: { ...draft.input, context: 'Cc: old@example.com', meaning: 'Forward an email to prior@example.com' },
    },
    [
      { role: 'user', content: 'Write to jane@atlas.example\n\nFrom: owner@example.com\nCc: other@example.com' },
      { role: 'assistant', content: '> ' + text.replaceAll('\n', '\n> ') },
    ],
    new Map(),
    [draft],
  )
  assert({
    given: 'an explicit request above a forwarded email and older context',
    should: 'keep only the intended recipient',
    actual: form,
    expected: { subject: 'Jane <> Alex', to: [jane], cc: [], bcc: [] },
  })
})

test('mentioning the mailbox that received a message does not address a reply to its owner', () => {
  const turns = [
    { role: 'user', content: 'Help me draft a reply to Jane Doe on Gmail.' },
    { role: 'assistant', content: "I read Jane Doe's email in your work account (`owner@example.com`)." },
  ] as const
  const input = { ...draft.input, recipient: 'Jane Doe', context: 'Jane emailed the owner at owner@example.com.' }
  const gmailReplyTo = { account: 'owner@example.com', threadId: 't1', messageId: 'm1' }
  assert({
    given: 'an account in the introduction or an address in the commentary on a known reply',
    should: 'leave the envelope to Gmail while still allowing a deliberate self email',
    actual: [
      initialEmail({ ...draft, input }, turns, new Map(), []).to,
      initialEmail(
        { ...draft, input: { ...input, gmailReplyTo, context: 'To: owner@example.com' } },
        turns,
        new Map(),
        [],
      ).to,
      initialEmail({ ...draft, input: { ...input, recipient: 'owner@example.com' } }, turns, new Map(), []).to,
    ],
    expected: [[], [], ['owner@example.com']],
  })
})
