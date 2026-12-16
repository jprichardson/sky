import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { assert, test } from '#test'
import { gmailReplyHint } from './gmailReply.ts'
import type { ToolRun } from './mod.ts'

test('old Ghostwriter replies recover their Gmail source from the original request and read', () => {
  const account = 'owner@example.com'
  const address = { account, threadId: 'atlas' }
  const source = { ...address, messageId: 'first' }
  const request = 'Help me draft a reply to Jane Doe on Gmail.'
  const link = '[Original conversation](' + gmailThreadUrl(account, address.threadId) + ')'
  const read = (threadId: string, at = 1): ToolRun => ({
    tool: 'google_email_read',
    at,
    status: 'success',
    started: 0,
    lines: [],
    output: {
      success: true,
      account,
      threadId,
      messages: [
        { from: 'Jane Doe', id: 'first' },
        { from: 'Owner', id: 'second' },
      ],
    },
  })
  const draft: WritingDraftView = {
    source: 'chat:main',
    id: 'message',
    created: '',
    updated: '',
    turn: 1,
    revision: 2,
    input: { medium: 'Email', recipient: 'Jane Doe', meaning: 'Thank Jane', context: '', instruction: '' },
    versions: [],
  }
  const hint = (content: string, runs: ToolRun[], card = draft) =>
    gmailReplyHint(card, [{ role: 'user', content }], runs)
  assert({
    given: 'the original link, a matching Gmail read, another thread, subsequent reads and a fresh email',
    should: 'recover a single matching inbound message without guessing or overriding a saved source',
    actual: [
      hint(request + '\n' + link, [read('other'), read('atlas')]),
      hint(request, [read('atlas'), read('other', 3)]),
      hint(request + '\n' + link, []),
      hint(request, [read('atlas'), read('other')]),
      hint(request, [read('other', 3)]),
      hint(request, [{ ...read('other'), status: 'fail' }]),
      hint('Write a new email to Jane Doe.', [read('atlas')]),
      hint(request, [read('other')], { ...draft, input: { ...draft.input, gmailReplyTo: source } }),
    ],
    expected: [source, source, address, undefined, undefined, undefined, undefined, source],
  })
})
