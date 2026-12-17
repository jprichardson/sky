import { spyOn } from 'bun:test'
import { Buffer } from 'node:buffer'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { addGmailAccount, withGmail } from '#commands/all/google/email/lib/testGmail.ts'
import { slackConnection } from '#commands/all/slack/lib/agentSlack.ts'
import { createSendMessageTool } from '#commands/lib/chat/sendMessage.ts'
import { saveBeeperGrant } from '#lib/beeper/secrets.ts'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import { saveAccountTokens } from '#lib/google/tokens.ts'
import { SendPermissions } from '#lib/messaging/permissions.ts'
import { reviewMessage, type MessageHost } from '#lib/messaging/send.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { assert, test } from '#test'
import { EDITED_DRAFT, ORIGINAL_DRAFT, writingDraftTestHost } from './draftsTestHelpers.ts'
import { createChatRoutes } from './mod.ts'

const gmail = { provider: 'gmail', email: 'jane@example.com' } as const
const email = { kind: 'gmail', account: gmail.email, to: 'alex@example.com', subject: 'Atlas' }
const slack = { provider: 'slack', workspace: 'https://atlas.slack.com', userId: 'U0SELF0001' } as const

async function withDraft(root: string, sending: MessageHost, slackReplyTo?: string, request?: string, text?: string) {
  const host = writingDraftTestHost(root, {
    ...(slackReplyTo && { medium: 'Slack DM', slackReplyTo }),
    ...(text && { draft: () => text }),
  })
  const app = createChatRoutes({ ...host, sending })
  const post = (url: string, body: unknown, headers = {}) =>
    app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  const response = await post('/main/messages', {
    message: request ?? (slackReplyTo ? 'Reply to Jane on Slack.' : 'Draft an email to Jane.'),
    profile: 'test-thread-model',
    contextTokens: 0,
    saves: true,
  })
  const log = await response.text()
  if (!response.ok || log.includes('event: error')) throw new Error(log)
  const current = async () =>
    ((await (await app.request('/main/drafts')).json()) as { drafts: WritingDraftView[] }).drafts[0]!
  const route = (draft: WritingDraftView) => `/main/drafts/${draft.id}/send`
  const review = (draft: WritingDraftView, destination: unknown) =>
    post(route(draft), { action: 'review', revision: draft.revision, destination })
  const prepare = async (draft: WritingDraftView, destination: unknown) => {
    const res = await review(draft, destination)
    if (!res.ok) throw new Error(await res.text())
    const { approvalId, review: preview } = (await res.json()) as { approvalId: string; review: unknown }
    const confirm = { action: 'send', approvalId }
    return { preview, confirm, send: () => post(route(draft), confirm) }
  }
  return { app, host, post, current, route, review, prepare }
}

test('the email account suggestion is read-only, draft-specific and independent of send permission', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-account-choice-'))
  const permissions = new SendPermissions(root)
  const requests: string[] = []
  try {
    await withGmail(
      (url) => requests.push(url.pathname),
      async (context) => {
        const { secrets } = context
        await saveAccountTokens(secrets, 'calendar@example.com', { refreshToken: 'test', scopes: ['calendar'] })
        const { current, post } = await withDraft(root, { permissions, secrets })
        const draft = await current()
        const url = `/main/drafts/${draft.id}/email-account`
        const input = { revision: draft.revision }
        const single = await post(url, input)
        const stale = await post(url, { revision: 9 })
        const foreign = await post(url, input, { Origin: 'https://other.example.com' })
        await addGmailAccount(context, 'alex@atlas.example')
        const noKey = await post(url, input)
        assert({
          given: 'one mail grant, then two grants with no decision provider configured',
          should: 'use the sole mailbox and otherwise leave the choice open without adopting the draft or sending',
          actual: [
            await single.json(),
            await stale.json(),
            foreign.status,
            await noKey.json(),
            (await current()).unsaved,
            await permissions.enabled(gmail),
            requests,
          ],
          expected: [{ account: gmail.email }, { account: null }, 403, { account: null }, true, false, []],
        })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Ghostwriter resolves the original Gmail envelope and threads both drafts and reviewed sends', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-gmail-reply-'))
  const permissions = new SendPermissions(root)
  const account = 'work@example.com'
  const source = { account, threadId: 'atlas' }
  const replyTo = { threadId: source.threadId, messageId: 'original' }
  const subject = 'Re: Schedule'
  const to = 'reply@example.com'
  const destination = { kind: 'gmail', account, to, subject, replyTo, cc: ['sam@example.com'] }
  const writes: { kind: string; threadId: string; headers: string[] }[] = []
  let address = to
  const message = (id: string, from: string, labelIds: string[] = []) => ({
    id,
    threadId: source.threadId,
    labelIds,
    payload: {
      headers: [
        { name: 'From', value: from },
        { name: 'To', value: account },
        { name: 'Cc', value: 'prior@example.com' },
        { name: 'Subject', value: 'Schedule' },
        { name: 'Message-ID', value: '<' + id + '@example.com>' },
        ...(id === 'original' ? [{ name: 'Reply-To', value: address }] : []),
      ],
    },
  })
  try {
    await withGmail(
      (url, init) => {
        if (url.pathname.endsWith('/profile')) return { emailAddress: account }
        if (url.pathname.endsWith('/threads/atlas') && url.searchParams.get('format') === 'metadata')
          return {
            messages: [
              message('prior', account, ['SENT']),
              message('original', 'Jane Doe <jane@atlas.example>'),
              message('own', account, ['SENT']),
              message('draft', 'alias@example.com', ['DRAFT']),
            ],
          }
        const saving = url.pathname.endsWith('/drafts')
        if (!saving && !url.pathname.endsWith('/messages/send')) throw new Error('Unexpected request')
        const body = JSON.parse(String(init?.body))
        const { raw, threadId } = saving ? body.message : body
        const headers = Buffer.from(raw, 'base64url').toString().split('\r\n\r\n')[0]!.split('\r\n')
        writes.push({ kind: saving ? 'draft' : 'send', threadId, headers })
        return saving ? { id: 'd1', message: { id: 'm1', threadId } } : { id: 'sent', threadId }
      },
      async (context) => {
        await addGmailAccount(context, account)
        const request =
          'Help me draft a reply to Jane Doe on Gmail.\n\n[Original conversation](' +
          gmailThreadUrl(account, source.threadId) +
          ')'
        const { current, post, route, review, prepare } = await withDraft(
          root,
          { permissions, secrets: context.secrets },
          undefined,
          request,
        )
        const draft = await current()
        const lookup = () => post('/main/drafts/' + draft.id + '/email-account', { revision: draft.revision })
        const result = await lookup()
        assert({
          given: 'an existing reply, two connected mailboxes and sending off',
          should: 'use the thread mailbox and Reply-To, skip the owner and private drafts, and avoid writing',
          actual: [
            draft.input.gmailReplyTo,
            await result.json(),
            (await review(draft, destination)).status,
            writes.length,
          ],
          expected: [source, { account, reply: { account, ...replyTo, subject, to } }, 400, 0],
        })
        const prepared = await post(route(draft), {
          action: 'review-gmail-draft',
          revision: draft.revision,
          destination,
        })
        if (!prepared.ok) throw new Error(await prepared.text())
        const { approvalId } = (await prepared.json()) as { approvalId: string }
        const saved = await post(route(draft), { action: 'save-gmail-draft', approvalId })
        const latest = await current()
        await permissions.set({ provider: 'gmail', email: account }, true)
        await permissions.set(gmail, true)
        const stale = await prepare(latest, destination)
        address = 'changed@example.com'
        const refused = await stale.send()
        address = to
        const invalid: number[] = []
        for (const patch of [
          { to: account },
          { account: gmail.email },
          { subject: 'Another subject' },
          { replyTo: { ...replyTo, messageId: 'own' } },
          { replyTo: { ...replyTo, messageId: 'draft' } },
          { replyTo: { ...replyTo, messageId: 'missing' } },
          { replyTo: { ...replyTo, inReplyTo: 'injected' } },
        ])
          invalid.push((await review(latest, { ...destination, ...patch })).status)
        const ready = await prepare(latest, destination)
        const sent = await ready.send()
        const headers = [
          'From: ' + account,
          'To: ' + to,
          'Cc: sam@example.com',
          'Subject: ' + subject,
          'In-Reply-To: <original@example.com>',
          'References: <prior@example.com> <original@example.com>',
        ]
        assert({
          given: 'a draft, a changed sender after approval, invalid destinations and a confirmed send',
          should: 'bind the reviewed addresses, subject, Gmail thread and RFC headers to exactly two writes',
          actual: [
            saved.status,
            refused.status,
            invalid,
            (ready.preview as { replyTo: unknown }).replyTo,
            sent.status,
            writes.map(({ kind, threadId, headers }) => [kind, threadId, headers.slice(0, 6)]),
            currentDraftVersion(await current()).deliveries?.[0]?.url,
          ],
          expected: [
            200,
            400,
            [400, 400, 400, 400, 400, 400, 400],
            replyTo,
            200,
            [
              ['draft', 'atlas', headers],
              ['send', 'atlas', headers],
            ],
            gmailThreadUrl(account, source.threadId),
          ],
        })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Gmail drafts require an account and recipient but no sending permission', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-private-email-'))
  const permissions = new SendPermissions(root)
  const messages: string[] = []
  let profile = 'bob@example.com'
  const unexpected: string[] = []
  try {
    await withGmail(
      (url, init) => {
        if (url.pathname.endsWith('/profile')) return { emailAddress: profile }
        if (url.pathname.endsWith('/drafts') && init?.method === 'POST') {
          messages.push(Buffer.from(JSON.parse(String(init.body)).message.raw, 'base64url').toString())
          if (messages.length > 1) return new Response('{}', { status: 503 })
          return { id: 'd1', message: { id: 'm1' } }
        }
        unexpected.push(url.pathname)
        throw new Error('Unexpected Google call')
      },
      async ({ secrets }) => {
        const { current, post, route, review } = await withDraft(root, { secrets, permissions })
        const draft = await current()
        const request = { action: 'review-gmail-draft', revision: 1, destination: { ...email, subject: '' } }
        const prepare = async (draft: WritingDraftView) => {
          const response = await post(route(draft), request)
          if (!response.ok) throw new Error(await response.text())
          const { approvalId } = (await response.json()) as { approvalId: string }
          return (action = 'save-gmail-draft') => post(route(draft), { action, approvalId })
        }
        const wrongMailbox = await prepare(draft)
        assert({
          given: 'missing destinations, header injection, mismatched approval actions or a changed Google identity',
          should: 'reject all of them before writing a draft',
          actual: [
            ...(await Promise.all(
              [{ to: '' }, { account: undefined }, { subject: 'Hi\r\nBcc: bob@example.com' }].map(
                async (fields) =>
                  (await post(route(draft), { ...request, destination: { ...email, ...fields } })).status,
              ),
            )),
            (await wrongMailbox('send')).status,
            (await wrongMailbox('save-slack-draft')).status,
            (await wrongMailbox()).status,
            messages.length,
          ],
          expected: [400, 400, 400, 409, 409, 400, 0],
        })
        profile = gmail.email
        const saved = await current()
        const save = await prepare(saved)
        const response = await save()
        const version = currentDraftVersion(await current())
        assert({
          given: 'a selected recipient, optional subject and sends off',
          should: 'create one private addressed draft and store only its Gmail draft link',
          actual: [
            response.status,
            (await save()).status,
            (await review(saved, email)).status,
            unexpected,
            messages.length,
            messages[0]?.split('\r\n').slice(0, 3),
            version.gmailDrafts,
            version.deliveries,
          ],
          expected: [
            200,
            409,
            400,
            [],
            1,
            ['From: jane@example.com', 'To: alex@example.com', 'MIME-Version: 1.0'],
            [
              {
                id: 'd1',
                account: gmail.email,
                to: email.to,
                url: 'https://mail.google.com/mail/?authuser=jane%40example.com#drafts?compose=m1',
              },
            ],
            undefined,
          ],
        })
        const another = await prepare(saved)
        const lost = await another()
        assert({
          given: 'Gmail returns an ambiguous failure after taking the draft',
          should: 'tell the owner to check Drafts without automatically replaying the write',
          actual: [lost.status, (await lost.text()).includes('Check Drafts'), messages.length],
          expected: [503, true, 2],
        })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Gmail sends only the reviewed version of a chat draft, with the selected account and one recipient', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-send-mail-'))
  const permissions = new SendPermissions(root)
  const messages: string[] = []
  let profile: string = gmail.email
  try {
    await withGmail(
      (url, init) => {
        if (url.pathname.endsWith('/profile')) return { emailAddress: profile }
        if (url.pathname.endsWith('/messages/send') && init?.method === 'POST') {
          messages.push(Buffer.from(JSON.parse(String(init.body)).raw, 'base64url').toString())
          return { id: 'm1', threadId: 't1' }
        }
        throw new Error('Unexpected Google call')
      },
      async ({ secrets }) => {
        const { host, post, current, route, review, prepare } = await withDraft(root, { secrets, permissions })
        const draft = await current()
        const blocked = await review(draft, email)
        await permissions.set(gmail, true)
        const stale = await prepare(draft, email)
        assert({
          given: 'a connected Gmail account and a newly written message',
          should: 'start blocked, then show a read-only preview without saving the draft or accepting header injection',
          actual: [
            blocked.status,
            (await blocked.text()).includes('Sending is off'),
            stale.preview,
            (await current()).unsaved,
            (await review(draft, { ...email, subject: 'Hi\r\nBcc: bob@example.com' })).status,
            messages.length,
          ],
          expected: [
            400,
            true,
            { provider: 'gmail', account: gmail.email, to: email.to, subject: email.subject, text: ORIGINAL_DRAFT },
            true,
            400,
            0,
          ],
        })
        const edited = await post(`/main/drafts/${draft.id}`, {
          action: 'edit',
          revision: draft.revision,
          text: EDITED_DRAFT,
          explanation: 'Give a deadline.',
        })
        if (!edited.ok) throw new Error(await edited.text())
        await host.writingDrafts.idle()
        const saved = await current()
        const revoked = await prepare(saved, email)
        await permissions.set(gmail, false)
        const off = await revoked.send()
        await permissions.set(gmail, true)
        const switched = await prepare(saved, email)
        profile = 'bob@example.com'
        const wrong = await switched.send()
        profile = gmail.email
        const ready = await prepare(saved, email)
        assert({
          given: 'edits, revocation, changed OAuth identity, a substituted recipient or a cross-site confirmation',
          should: 'stop each of them before the provider write',
          actual: [
            (await stale.send()).status,
            off.status,
            wrong.status,
            (await post(route(saved), { ...ready.confirm, to: 'bob@example.com' })).status,
            (await post(route(saved), ready.confirm, { Origin: 'https://example.com' })).status,
            messages.length,
          ],
          expected: [409, 400, 400, 400, 403, 0],
        })
        const results = await Promise.all([ready.send(), ready.send()])
        const [headers, body] = messages[0]?.split('\r\n\r\n') ?? []
        const html = Buffer.from(body ?? '', 'base64').toString()
        const receipt = currentDraftVersion(await current()).deliveries?.[0]
        assert({
          given: 'two clicks on the same confirmation followed by another review',
          should: 'dispatch exactly once, save the receipt on that version, and refuse another send',
          actual: [
            results.map((r) => r.status).sort(),
            messages.length,
            headers?.split('\r\n').slice(0, 3),
            html.includes('Please review it by Friday.'),
            receipt?.url,
            (await review(saved, email)).status,
          ],
          expected: [
            [200, 409],
            1,
            ['From: jane@example.com', 'To: alex@example.com', 'Subject: Atlas'],
            true,
            'https://mail.google.com/mail/?authuser=jane%40example.com#all/t1',
            409,
          ],
        })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Gmail writes one reviewed group with separate To, Cc and Bcc headers for drafts and sends', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-mail-list-'))
  const permissions = new SendPermissions(root)
  const destination = {
    ...email,
    to: [email.to, 'pat@example.com'],
    cc: ['sam@example.com'],
    bcc: ['private@example.com'],
  }
  const messages: string[] = []
  try {
    await withGmail(
      (url, init) => {
        if (url.pathname.endsWith('/profile')) return { emailAddress: gmail.email }
        const saving = url.pathname.endsWith('/drafts')
        if (saving || url.pathname.endsWith('/messages/send')) {
          const data = JSON.parse(String(init?.body))
          messages.push(Buffer.from(saving ? data.message.raw : data.raw, 'base64url').toString())
          return saving ? { id: 'd1', message: { id: 'm1' } } : { id: 'm2', threadId: 't1' }
        }
        throw new Error('Unexpected Google call')
      },
      async ({ secrets }) => {
        const host = { secrets, permissions }
        const { post, current, route, review, prepare } = await withDraft(root, host)
        const unsaved = await current()
        const edited = await post(`/main/drafts/${unsaved.id}`, {
          action: 'edit',
          revision: unsaved.revision,
          text: 'Subject: Original\n\n' + EDITED_DRAFT,
          explanation: 'Include a subject.',
        })
        if (!edited.ok) throw new Error(await edited.text())
        const draft = await current()
        const request = { action: 'review-gmail-draft', revision: draft.revision, destination }
        const preview = await post(route(draft), request)
        const { approvalId, review: proposed } = (await preview.json()) as { approvalId: string; review: unknown }
        const saved = await post(route(draft), { action: 'save-gmail-draft', approvalId })
        const expected = {
          provider: 'gmail',
          account: gmail.email,
          to: destination.to,
          cc: destination.cc,
          bcc: destination.bcc,
          subject: email.subject,
          text: EDITED_DRAFT,
        }
        assert({
          given: 'a multi-recipient private draft with posting off and an edited subject',
          should: 'keep each field intact and the header out of the body',
          actual: [
            proposed,
            saved.status,
            currentDraftVersion(await current()).gmailDrafts?.[0]?.to,
            messages.length,
            (await review(draft, destination)).status,
          ],
          expected: [expected, 200, destination.to, 1, 400],
        })
        await permissions.set(gmail, true)
        const statuses: number[] = []
        for (const patch of [
          { to: [] },
          { cc: ['invalid'] },
          { bcc: ['other@example.com\r\nTo: hidden@example.com'] },
          { bcc: ['SAM@example.com'] },
        ])
          statuses.push((await review(draft, { ...destination, ...patch })).status)
        const ready = await prepare(draft, destination)
        const spoof = await post(route(draft), { ...ready.confirm, bcc: ['other@example.com'] })
        const sent = await ready.send()
        const receipt = currentDraftVersion(await current()).deliveries![0]!
        const duplicate = await review(draft, { ...destination, to: [...destination.to].reverse() })
        const headers = [
          'From: jane@example.com',
          'To: alex@example.com, pat@example.com',
          'Cc: sam@example.com',
          'Bcc: private@example.com',
          'Subject: Atlas',
        ]
        assert({
          given: 'the reviewed list, malformed addresses, a duplicate, a substituted Bcc and a reordered retry',
          should: 'write exactly the approved headers once per action and keep blind copies out of receipts and bodies',
          actual: [
            statuses,
            ready.preview,
            spoof.status,
            sent.status,
            duplicate.status,
            JSON.stringify(receipt).includes(destination.bcc[0]!),
            messages.map((mime) => {
              const [head, body] = mime.split('\r\n\r\n')
              const html = Buffer.from(body!, 'base64').toString()
              return [
                head!.split('\r\n').slice(0, 5),
                html.includes('Subject:'),
                html.includes(destination.bcc[0]!),
                html.includes('Friday'),
              ]
            }),
          ],
          expected: [
            [400, 400, 400, 400],
            expected,
            400,
            200,
            409,
            false,
            [
              [headers, false, false, true],
              [headers, false, false, true],
            ],
          ],
        })
        const terminal = createSendMessageTool(host)
        const approval = await terminal.prepare({ destination, text: EDITED_DRAFT })
        assert({
          given: 'the same recipients in terminal chat',
          should: 'show every address before approval',
          actual: approval.lines.slice(0, 3),
          expected: [
            'Send email to alex@example.com, pat@example.com?',
            'Cc: sam@example.com',
            'Bcc: private@example.com',
          ],
        })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a transient Gmail response cannot replay an approved message', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-send-uncertain-'))
  const permissions = new SendPermissions(root)
  let writes = 0
  try {
    await permissions.set(gmail, true)
    await withGmail(
      (url) => {
        if (url.pathname.endsWith('/profile')) return { emailAddress: gmail.email }
        if (url.pathname.endsWith('/messages/send')) writes++
        return new Response('Unavailable', { status: 503 })
      },
      async ({ secrets }) => {
        const { current, prepare, review } = await withDraft(root, { permissions, secrets })
        const draft = await current()
        const ready = await prepare(draft, email)
        const result = await ready.send()
        const saved = await current()
        assert({
          given: 'Gmail might have received a message before returning a server error',
          should: 'preserve one unconfirmed attempt and prevent a repeat after the draft is saved',
          actual: [
            result.status,
            (await result.text()).includes('Check Sent'),
            (await ready.send()).status,
            (await review(saved, email)).status,
            writes,
          ],
          expected: [503, true, 409, 409, 1],
        })
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Slack chat approvals bind sender, destination and words and never repeat an uncertain post', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-send-slack-'))
  const permissions = new SendPermissions(root)
  const sending = { permissions, secrets: new TestSecretsProvider() }
  const credentials = spyOn(slackConnection, 'credentials').mockResolvedValue({
    workspace: slack.workspace,
    token: 'test',
    cookie: 'test',
  })
  const opened: string[] = []
  const posts: string[][] = []
  let name = 'atlas'
  let signedIn: string = slack.userId
  let missingReceipt = false
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const params = init?.body as URLSearchParams
    const ok = (data: unknown) => Response.json({ ok: true, ...(data as object) })
    switch (new URL(String(input)).pathname) {
      case '/api/auth.test':
        return ok({ user: 'alex', user_id: signedIn, url: slack.workspace })
      case '/api/users.list':
        return ok({
          members: [
            { id: 'U0JANE0002', real_name: 'Jane Does', name: 'jdoes' },
            { id: 'U0JANE0001', real_name: 'Jane Doe', name: 'jdoe' },
          ],
        })
      case '/api/users.info':
        return ok({ user: { id: 'U0JANE0001', real_name: 'Jane Doe' } })
      case '/api/conversations.info':
        return ok({ channel: { id: 'C0ATLAS001', name, is_channel: true } })
      case '/api/conversations.open': {
        const user = params.get('users')!
        opened.push(user)
        return ok({ channel: { id: user === slack.userId ? 'D0SELF0001' : 'D0JANE0001', user } })
      }
      case '/api/chat.postMessage': {
        const channel = params.get('channel')!
        posts.push([channel, params.get('markdown_text')!])
        return ok(missingReceipt ? {} : { channel, ts: '1739447467.000123' })
      }
      default:
        throw new Error('Unexpected Slack call')
    }
  }) as typeof fetch)
  try {
    const { app, current, review, prepare } = await withDraft(root, sending)
    const draft = await current()
    const self = { kind: 'self' }
    const peer = { kind: 'dm', to: 'U0JANE0001' }
    const channel = { kind: 'channel', to: 'C0ATLAS001' }
    const suggestion = await app.request(`/main/drafts/${draft.id}/slack-destinations?recipient=1`)
    assert({
      given: 'the current draft names a person and posting is disabled',
      should: 'look up only that exact recipient without adopting the draft, opening a DM or sending',
      actual: [await suggestion.json(), (await current()).unsaved, opened, posts],
      expected: [[{ kind: 'dm', id: peer.to, label: 'Jane Doe', detail: '@jdoe' }], true, [], []],
    })
    const peerOff = await review(draft, peer)
    const channelOff = await review(draft, channel)
    const misdirected = await review(draft, { ...self, to: peer.to })
    const ownId = await review(draft, { kind: 'dm', to: slack.userId })
    const ready = await prepare(draft, self)
    assert({
      given: 'the Slack switch is off by default',
      should: 'allow review only for the signed-in user and keep the DM closed until approval',
      actual: [peerOff.status, channelOff.status, misdirected.status, ownId.status, ready.preview, opened, posts],
      expected: [
        400,
        400,
        400,
        200,
        {
          provider: 'slack',
          sender: 'alex',
          senderId: slack.userId,
          workspace: slack.workspace,
          targetId: slack.userId,
          label: 'Yourself',
          text: ORIGINAL_DRAFT,
        },
        [],
        [],
      ],
    })
    signedIn = peer.to
    const switched = await ready.send()
    signedIn = slack.userId
    const saved = await current()
    assert({
      given: 'the Slack account changed while the self review was open',
      should: 'keep the same words for a fresh review without opening either DM',
      actual: [
        switched.status,
        ((await switched.json()) as { draftId: string }).draftId,
        saved.id !== draft.id,
        opened,
        posts,
      ],
      expected: [400, saved.id, true, [], []],
    })
    await permissions.set(slack, true)
    const approvedPeer = await prepare(saved, peer)
    await permissions.set(slack, false)
    const revoked = await approvedPeer.send()
    const sent = await (await prepare(saved, self)).send()
    assert({
      given: 'sending to others is disabled during a peer review and the owner then approves a note to Self',
      should: 'open and post only to the self DM, leaving the switch off and other recipients blocked',
      actual: [
        revoked.status,
        sent.status,
        opened,
        posts,
        await permissions.enabled(slack),
        (await review(saved, peer)).status,
        (await review(saved, { kind: 'dm', to: slack.userId })).status,
      ],
      expected: [400, 200, [slack.userId], [['D0SELF0001', ORIGINAL_DRAFT]], false, 400, 409],
    })
    await permissions.set(slack, true)
    const renamed = await prepare(saved, channel)
    name = 'new-atlas'
    const changed = await renamed.send()
    name = 'atlas'
    const uncertain = await prepare(saved, channel)
    missingReceipt = true
    const outcome = await uncertain.send()
    assert({
      given: 'a confirmed self DM, a renamed channel and an incomplete Slack response',
      should: 'keep both delivery records and refuse to repeat an unconfirmed post',
      actual: [
        sent.status,
        saved.unsaved,
        changed.status,
        outcome.status,
        (await review(saved, channel)).status,
        currentDraftVersion(await current()).deliveries?.map((d) => [d.label, !!d.url]),
        opened,
        posts,
      ],
      expected: [
        200,
        undefined,
        400,
        503,
        409,
        [
          ['Yourself', true],
          ['#atlas', false],
        ],
        [slack.userId],
        [
          ['D0SELF0001', ORIGINAL_DRAFT],
          ['C0ATLAS001', ORIGINAL_DRAFT],
        ],
      ],
    })
    missingReceipt = false
    const tool = createSendMessageTool(sending)
    const input = { destination: { kind: 'dm' as const, to: 'U0JANE0001' }, text: 'Hi Jane.' }
    const execute = async (text = input.text) => {
      const result = await tool.tool.execute!({ ...input, text }, { toolCallId: 'test', messages: [], context: {} })
      if (!('success' in result)) throw new Error('Unexpected streaming result')
      return result
    }
    const preview = await tool.prepare(input)
    const unapproved = await execute()
    await preview.approve()
    const replaced = await execute('Different words')
    const result = await execute()
    await preview.approve()
    const replay = await execute()
    assert({
      given: 'a terminal send_message call, including a repeated approval and a change of text',
      should: 'show the resolved person and deliver only the approved text once',
      actual: [
        preview.lines[0],
        unapproved.success,
        replaced.success,
        result.success,
        replay.success,
        opened,
        posts.length,
        posts.at(-1),
      ],
      expected: [
        'Send in Slack to Jane Doe (U0JANE0001)?',
        false,
        false,
        true,
        false,
        [slack.userId, 'U0JANE0001'],
        3,
        ['D0JANE0001', input.text],
      ],
    })
  } finally {
    credentials.mockRestore()
    requests.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

test('saving a native Slack draft works with sends off and never authorizes a post', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-save-slack-'))
  const permissions = new SendPermissions(root)
  const credentials = spyOn(slackConnection, 'credentials').mockResolvedValue({
    workspace: slack.workspace,
    token: 'mock',
  })
  const calls: string[][] = []
  const open: string[] = []
  const unexpected: string[] = []
  const copies: { id: string; text?: string; destinations: { channel_id: string }[] }[] = []
  let missingReceipt = false
  const runner = spyOn(slackConnection, 'run').mockImplementation(async (args) => {
    calls.push(args)
    const success = (payload: unknown) => ({ success: true, code: 0, stdout: JSON.stringify(payload), stderr: '' })
    if (args[2] === 'list') return success({ drafts: copies })
    if (args[2] !== 'create') throw new Error('Unexpected Slack write')
    const draft = {
      id: 'Dr' + (copies.length + 1),
      text: args.at(-2) === 'C0ATLAS001' ? args.at(-1) : undefined,
      destinations: [{ channel_id: args.at(-2)! }],
    }
    copies.push(draft)
    return success(missingReceipt ? {} : { draft })
  })
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/api/auth.test')
      return Response.json({ ok: true, user: 'alex', user_id: slack.userId, url: slack.workspace })
    if (path === '/api/users.info')
      return Response.json({ ok: true, user: { id: 'U0JANE0001', real_name: 'Jane Doe' } })
    if (path === '/api/conversations.info')
      return Response.json({ ok: true, channel: { id: 'C0ATLAS001', name: 'atlas' } })
    if (path === '/api/conversations.open') {
      if (!(init?.body instanceof URLSearchParams)) throw new Error('Expected Slack form fields')
      const user = init.body.get('users')!
      open.push(user)
      return Response.json({ ok: true, channel: { id: user === slack.userId ? 'D0SELF0001' : 'D0JANE0001', user } })
    }
    unexpected.push(path)
    return Response.json({ ok: false, error: 'unexpected' })
  }) as typeof fetch)
  try {
    const { host, current, post, route, review, prepare } = await withDraft(root, {
      permissions,
      secrets: new TestSecretsProvider(),
    })
    const draft = await current()
    const self = { kind: 'self' }
    const preview = async (draft: WritingDraftView, destination: unknown) => {
      const response = await post(route(draft), { action: 'review-slack-draft', revision: draft.revision, destination })
      if (!response.ok) throw new Error(await response.text())
      const { approvalId, review } = (await response.json()) as {
        approvalId: string
        review: { text: string; label: string }
      }
      const save = () => post(route(draft), { action: 'save-slack-draft', approvalId })
      return { approvalId, review, save }
    }
    const ready = await preview(draft, self)
    assert({
      given: 'a read-only review for the Slack self composer with sending to others off',
      should: 'show the target and words without filing, opening a DM or granting permission to post',
      actual: [
        ready.review.label,
        ready.review.text,
        (await current()).unsaved,
        open,
        calls,
        (await post(route(draft), { action: 'send', approvalId: ready.approvalId })).status,
        (await post(route(draft), { action: 'review-slack-draft', revision: draft.revision, destination: email }))
          .status,
      ],
      expected: ['Yourself', ORIGINAL_DRAFT, true, [], [], 409, 400],
    })
    const result = await ready.save()
    const saved = await current()
    const version = currentDraftVersion(saved)
    const again = await (await preview(saved, self)).save()
    const conflict = (await again.json()) as { message: string; composerUrl: string }
    assert({
      given: 'one confirmed draft, a double click, and a fresh attempt in an occupied Slack composer',
      should: 'save once, retain the composer link, and keep the draft separate from delivery',
      actual: [
        result.status,
        (await ready.save()).status,
        again.status,
        conflict.message.includes('already a draft'),
        conflict.composerUrl,
        await permissions.enabled(slack),
        (await review(saved, { kind: 'dm', to: 'U0JANE0001' })).status,
        calls.map((args) => args.slice(0, 3).join(' ')),
        calls[1]?.slice(3),
        version.slackDrafts,
        version.deliveries,
      ],
      expected: [
        200,
        409,
        400,
        true,
        slack.workspace + '/archives/D0SELF0001',
        false,
        400,
        ['message draft list', 'message draft create', 'message draft list'],
        ['--workspace', slack.workspace, '--', 'D0SELF0001', ORIGINAL_DRAFT],
        [{ id: 'Dr1', label: 'Yourself', url: slack.workspace + '/archives/D0SELF0001' }],
        undefined,
      ],
    })
    const channel = { kind: 'channel', to: 'C0ATLAS001' }
    const stale = await preview(saved, channel)
    await post(`/main/drafts/${saved.id}`, {
      action: 'edit',
      revision: saved.revision,
      text: EDITED_DRAFT,
      explanation: 'Clarify the timeline.',
    })
    await host.writingDrafts.idle()
    const edited = await current()
    const changed = await stale.save()
    missingReceipt = true
    const placed = await (await preview(edited, channel)).save()
    const dm = await (await preview(edited, { kind: 'dm', to: 'U0JANE0001' })).save()
    await permissions.set(slack, true)
    const postReview = await prepare(edited, channel)
    const switched = await post(route(edited), {
      action: 'save-slack-draft',
      approvalId: postReview.confirm.approvalId,
    })
    assert({
      given: 'an edited message, a channel, a DM with an incomplete receipt and an attempt to switch actions',
      should: 'use the latest version only, respect the chosen operation and never post or claim an unconfirmed save',
      actual: [
        changed.status,
        placed.status,
        dm.status,
        switched.status,
        calls.filter((args) => args[2] === 'create').map((args) => args.slice(-2)),
        currentDraftVersion(await current()).slackDrafts?.map((copy) => copy.label),
        unexpected,
      ],
      expected: [
        409,
        200,
        503,
        409,
        [
          ['D0SELF0001', ORIGINAL_DRAFT],
          ['C0ATLAS001', EDITED_DRAFT],
          ['D0JANE0001', EDITED_DRAFT],
        ],
        ['#atlas'],
        [],
      ],
    })
  } finally {
    credentials.mockRestore()
    runner.mockRestore()
    requests.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

test('DM replies use the verified parent for selection, draft, review, send and receipt', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-dm-reply-'))
  const permissions = new SendPermissions(root)
  const sending = { permissions, secrets: new TestSecretsProvider() }
  const channel = 'D0JANE0001'
  const to = 'U0JANE0001'
  const ts = '1739447467.000123'
  const link = slack.workspace + '/archives/' + channel + '/p1739447467000123'
  const replyTo = slack.workspace + '/archives/' + channel + '/p1739447470000123?thread_ts=' + ts + '&cid=' + channel
  const destination = { kind: 'dm' as const, to, replyTo }
  const original = { ts, user: to, text: 'Could you check the Atlas announcement?' }
  const parent = { channel, ts, url: link, excerpt: original.text, fromSelf: false }
  const credentials = spyOn(slackConnection, 'credentials').mockResolvedValue({
    workspace: slack.workspace,
    token: 'test',
  })
  const posts: (string | null)[][] = []
  const writes: string[][] = []
  const unexpected: string[] = []
  let peer = to
  let deleted = false
  const copies: unknown[] = [{ id: 'other', text: 'Unrelated DM draft', destinations: [{ channel_id: channel }] }]
  const runner = spyOn(slackConnection, 'run').mockImplementation(async (args) => {
    const ok = (value: unknown) => ({ success: true, code: 0, stdout: JSON.stringify(value), stderr: '' })
    if (args[2] === 'list') return ok({ drafts: copies })
    writes.push(args)
    const draft = { id: 'thread', text: args.at(-1), destinations: [{ channel_id: channel, thread_ts: ts }] }
    copies.push(draft)
    return ok({ draft })
  })
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const form = init?.body as URLSearchParams
    const method = new URL(String(input)).pathname
    const ok = (value: object) => Response.json({ ok: true, ...value })
    switch (method) {
      case '/api/auth.test':
        return ok({ user_id: slack.userId, user: 'alex', url: slack.workspace })
      case '/api/users.info':
        return ok({ user: { id: to, real_name: 'Jane Doe' } })
      case '/api/client.userBoot':
        return ok({ ims: [{ id: channel, user: to, is_im: true }] })
      case '/api/conversations.info':
        return ok({ channel: { id: channel, user: peer, is_im: true } })
      case '/api/conversations.history':
        return ok({
          messages: [
            { ts: '1739447477.000123', subtype: 'tombstone' },
            { ts: '1739447476.000123', text: 'A child', thread_ts: ts },
            original,
          ],
        })
      case '/api/chat.getPermalink':
        return ok({ permalink: replyTo })
      case '/api/conversations.replies':
        if (form.get('ts') === '1739447470.000123') return Response.json({ ok: false, error: 'thread_not_found' })
        return ok({ messages: !deleted && form.get('ts') === ts && form.get('channel') === channel ? [original] : [] })
      case '/api/chat.postMessage':
        posts.push(['channel', 'thread_ts', 'reply_broadcast', 'markdown_text'].map((key) => form.get(key)))
        return ok({ channel, ts: '1739447470.000123', message: { thread_ts: form.get('thread_ts') } })
      default:
        unexpected.push(method)
        throw new Error('Unexpected Slack call')
    }
  }) as typeof fetch)
  try {
    const { current, post, prepare, review, route } = await withDraft(root, sending, replyTo)
    const draft = await current()
    const options = (body: unknown) => post(`/main/drafts/${draft.id}/slack-replies`, body)
    const recent = await options({ to })
    const known = await options({ to, link: replyTo })
    const bare = await options({ to, link: replyTo.split('?')[0] })
    const result = { senderId: slack.userId, workspace: slack.workspace, messages: [parent] }
    assert({
      given: 'the draft itself identifies the original DM',
      should: 'return the verified person and parent without a directory search or a guessed user ID',
      actual: await (await options({ link: replyTo })).json(),
      expected: { ...result, recipient: { kind: 'dm', id: channel, peerId: to, label: 'Jane Doe' } },
    })
    assert({
      given: 'a saved link to a child and a recent history containing a deleted message and a reply',
      should: 'resolve both to the exact parent without adopting, opening or posting, even with sending off',
      actual: [
        draft.input.slackReplyTo,
        await recent.json(),
        await known.json(),
        await bare.json(),
        (await current()).unsaved,
        (await review(draft, destination)).status,
        posts.length,
        writes.length,
      ],
      expected: [replyTo, result, result, result, true, 400, 0, 0],
    })
    const save = async (shown: WritingDraftView) => {
      const res = await post(route(shown), { action: 'review-slack-draft', revision: shown.revision, destination })
      if (!res.ok) throw new Error(await res.text())
      const { approvalId } = (await res.json()) as { approvalId: string }
      return post(route(shown), { action: 'save-slack-draft', approvalId })
    }
    const saved = await save(draft)
    const adopted = await current()
    assert({
      given: 'an occupied main composer and two attempts to create the same thread draft',
      should: 'write only into the empty thread composer and retain its link on reload',
      actual: [
        saved.status,
        (await save(adopted)).status,
        writes.map((call) => call.slice(5)),
        currentDraftVersion(adopted).slackDrafts,
        adopted.input.slackReplyTo,
        posts.length,
      ],
      expected: [
        200,
        400,
        [['--thread-ts', ts, '--', channel, ORIGINAL_DRAFT]],
        [{ id: 'thread', label: 'Jane Doe · Thread reply', url: link }],
        replyTo,
        0,
      ],
    })
    await permissions.set(slack, true)
    const wrongWorkspace = await review(adopted, { ...destination, replyTo: link.replace('atlas.', 'other.') })
    const wrongType = await review(adopted, { kind: 'self', replyTo })
    const wrongChannel = await review(adopted, { ...destination, replyTo: link.replace(channel, 'C0ATLAS001') })
    const changed = await prepare(adopted, destination)
    peer = 'U0OTHER001'
    const wrongPerson = await review(adopted, destination)
    const moved = await changed.send()
    peer = to
    const missing = await prepare(adopted, destination)
    deleted = true
    const gone = await missing.send()
    deleted = false
    assert({
      given: 'a different workspace, self, channel, wrong peer, changed membership or a missing original on approval',
      should: 'block every case without falling back to the main DM',
      actual: [
        wrongWorkspace.status,
        wrongType.status,
        wrongChannel.status,
        wrongPerson.status,
        moved.status,
        gone.status,
        posts.length,
      ],
      expected: [400, 400, 400, 400, 400, 400, 0],
    })
    const tool = createSendMessageTool(sending)
    const approval = await tool.prepare({ destination, text: ORIGINAL_DRAFT })
    const ready = await prepare(adopted, { ...destination, to: channel })
    const spoof = await post(route(adopted), { ...ready.confirm, replyTo: link })
    const sent = await ready.send()
    const latest = currentDraftVersion(await current())
    assert({
      given: 'a reviewed reply and a later attempt to send the same version via DM',
      should: 'show the source in both reviews, send in the thread exactly once and save the reply permalink',
      actual: [
        approval.lines.includes(link),
        approval.lines.join(' ').includes(original.text),
        (ready.preview as { thread: unknown }).thread,
        spoof.status,
        sent.status,
        (await ready.send()).status,
        (await review(adopted, { kind: 'dm', to })).status,
        posts,
        latest.deliveries?.[0]?.url,
        unexpected,
      ],
      expected: [true, true, parent, 400, 200, 409, 409, [[channel, ts, null, ORIGINAL_DRAFT]], replyTo, []],
    })
    const main = await reviewMessage(sending, { kind: 'dm', to: channel }, 'Separate note')
    await main.send()
    assert({
      given: 'an explicit choice to send outside the original DM thread',
      should: 'use the verified conversation without opening a new DM or setting a thread timestamp',
      actual: [posts.at(-1), unexpected],
      expected: [[channel, null, null, 'Separate note'], []],
    })
  } finally {
    credentials.mockRestore()
    requests.mockRestore()
    runner.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

test('Slack group and channel replies bind both composers to the original conversation', async () => {
  for (const kind of ['group', 'channel'] as const) {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-shared-reply-'))
    const permissions = new SendPermissions(root)
    const sending = { permissions, secrets: new TestSecretsProvider() }
    const group = kind === 'group'
    const channel = group ? 'C0GROUP001' : 'G0ATLAS001'
    const ts = '1739447467.000123'
    const link = `${slack.workspace}/archives/${channel}/p1739447467000123`
    const reply = `${slack.workspace}/archives/${channel}/p1739447470000123?thread_ts=${ts}&cid=${channel}`
    const destination = { kind, to: channel, replyTo: link }
    const label = group ? 'Group DM with Jane Doe and Pat Doe' : '#atlas'
    const parent = { ts, user: 'U0JANE0001', text: 'Could you review the Atlas release?' }
    const members = ['U0JANE0001', 'U0PAT00001']
    let changed = false
    let missing = false
    const posts: (string | null)[][] = []
    const drafts: string[][] = []
    const unexpected: string[] = []
    const credentials = spyOn(slackConnection, 'credentials').mockResolvedValue({
      workspace: slack.workspace,
      token: 'test',
    })
    const runner = spyOn(slackConnection, 'run').mockImplementation(async (args) => {
      const ok = (value: unknown) => ({ success: true, code: 0, stdout: JSON.stringify(value), stderr: '' })
      if (args[2] === 'list') return ok({ drafts: [] })
      drafts.push(args.slice(5))
      return ok({ draft: { id: 'thread', text: args.at(-1), destinations: [{ channel_id: channel, thread_ts: ts }] } })
    })
    const requests = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
      const form = init?.body as URLSearchParams
      const method = new URL(String(input)).pathname
      const ok = (value: object) => Response.json({ ok: true, ...value })
      switch (method) {
        case '/api/auth.test':
          return ok({ user_id: slack.userId, user: 'alex', url: slack.workspace })
        case '/api/users.info':
          return ok({
            user: { id: form.get('user'), real_name: form.get('user') === members[0] ? 'Jane Doe' : 'Pat Doe' },
          })
        case '/api/conversations.info':
          return ok({
            channel: group
              ? {
                  id: channel,
                  is_channel: true,
                  is_mpim: true,
                  members: [slack.userId, changed ? 'U0NEW00001' : members[1], members[0]],
                }
              : { id: channel, is_group: true, name: changed ? 'renamed' : 'atlas' },
          })
        case '/api/conversations.replies':
          return ok({ messages: !missing && form.get('ts') === ts && form.get('channel') === channel ? [parent] : [] })
        case '/api/chat.postMessage':
          posts.push(['channel', 'thread_ts', 'reply_broadcast', 'markdown_text'].map((key) => form.get(key)))
          return ok({ channel, ts: '1739447470.000123', message: { thread_ts: form.get('thread_ts') } })
        default:
          unexpected.push(method)
          throw new Error('Unexpected Slack call')
      }
    }) as typeof fetch)
    try {
      const { current, post, route, review, prepare } = await withDraft(root, sending, reply)
      const draft = await current()
      const options = (link: string) => post(`/main/drafts/${draft.id}/slack-replies`, { link })
      const lookup = await (await options(reply)).json()
      const stale = await options(link)
      const copy = await post(route(draft), { action: 'review-slack-draft', revision: draft.revision, destination })
      const { approvalId } = (await copy.json()) as { approvalId: string }
      const saved = await post(route(draft), { action: 'save-slack-draft', approvalId })
      const adopted = await current()
      assert({
        given: `a ${kind} reply link with sending off and an unrelated recipient name`,
        should: 'derive the destination and parent from the link and allow only the private thread draft',
        actual: [lookup, stale.status, saved.status, drafts, (await review(adopted, destination)).status, posts.length],
        expected: [
          {
            workspace: slack.workspace,
            senderId: slack.userId,
            recipient: { id: channel, kind, label, ...(group && { memberIds: members }) },
            messages: [{ channel, ts, url: link, excerpt: parent.text, fromSelf: false }],
          },
          400,
          200,
          [['--thread-ts', ts, '--', channel, ORIGINAL_DRAFT]],
          400,
          0,
        ],
      })
      await permissions.set(slack, true)
      const pending = await prepare(adopted, destination)
      changed = true
      const moved = await pending.send()
      changed = false
      const prior = await prepare(adopted, destination)
      missing = true
      const gone = await prior.send()
      missing = false
      assert({
        given: `a changed ${kind}, missing root, wrong conversation type, unrelated channel or workspace`,
        should: 'refuse the reply without posting anywhere',
        actual: [
          moved.status,
          gone.status,
          (await review(adopted, { ...destination, kind: group ? 'channel' : 'group' })).status,
          (await review(adopted, { ...destination, replyTo: link.replace(channel, 'C0OTHER001') })).status,
          (await review(adopted, { ...destination, replyTo: link.replace('atlas.', 'other.') })).status,
          posts.length,
        ],
        expected: [400, 400, 400, 400, 400, 0],
      })
      const ready = await prepare(adopted, destination)
      const sent = await ready.send()
      const main = { kind, to: channel }
      const separate = await reviewMessage(sending, main, 'A separate note')
      await separate.send()
      assert({
        given: `an approved ${kind} thread reply and a separate top-level note`,
        should: 'keep the same conversation, pin only the reply to the root and retain its receipt across reloads',
        actual: [
          sent.status,
          currentDraftVersion(await current()).deliveries?.[0]?.url,
          (await review(adopted, main)).status,
          posts,
          unexpected,
        ],
        expected: [
          200,
          reply,
          409,
          [
            [channel, ts, null, ORIGINAL_DRAFT],
            [channel, null, null, 'A separate note'],
          ],
          [],
        ],
      })
    } finally {
      credentials.mockRestore()
      requests.mockRestore()
      runner.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('Slack binds each mention to a reviewed person before a private draft or send', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-slack-mentions-'))
  const permissions = new SendPermissions(root)
  const sending = { permissions, secrets: new TestSecretsProvider() }
  const channel = 'C0GROUP001'
  const destination = { kind: 'group', to: channel }
  const people = [
    { id: 'U0ALEX0001', real_name: 'Alexander Lane', name: 'lane' },
    { id: 'U0PAT00001', real_name: 'Pat Doe', name: 'pat.d' },
    { id: 'W0PAT00002', real_name: 'Pat Roe', name: 'pat.r' },
  ]
  const words = '**Review**\n\n@Alex, ask @Pat. Thanks @Pat!'
  const drafts: string[] = []
  const posts: (string | null)[][] = []
  const unexpected: string[] = []
  const credentials = spyOn(slackConnection, 'credentials').mockResolvedValue({
    workspace: slack.workspace,
    token: 'test',
  })
  const runner = spyOn(slackConnection, 'run').mockImplementation(async (args) => {
    const ok = (value: unknown) => ({ success: true, code: 0, stdout: JSON.stringify(value), stderr: '' })
    if (args[2] === 'list') return ok({ drafts: [] })
    drafts.push(args.at(-1)!)
    return ok({ draft: { id: 'copy', text: args.at(-1), destinations: [{ channel_id: channel }] } })
  })
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const form = init?.body as URLSearchParams
    const method = new URL(String(input)).pathname
    const ok = (value: object) => Response.json({ ok: true, ...value })
    switch (method) {
      case '/api/auth.test':
        return ok({ user_id: slack.userId, user: 'owner', url: slack.workspace })
      case '/api/users.info':
        return ok({ user: people.find(({ id }) => id === form.get('user')) })
      case '/api/conversations.info':
        return ok({ channel: { id: channel, is_mpim: true, members: [slack.userId, ...people.map(({ id }) => id)] } })
      case '/api/chat.postMessage':
        posts.push(['channel', 'text', 'markdown_text', 'mrkdwn', 'link_names'].map((key) => form.get(key)))
        return ok({ channel, ts: '1739447470.000123' })
      default:
        unexpected.push(method)
        throw new Error('Unexpected Slack call')
    }
  }) as typeof fetch)
  try {
    const { current, post, route } = await withDraft(root, sending, undefined, 'Draft a Slack note.', words)
    for (const action of ['save-slack-draft', 'send']) {
      if (action === 'send') await permissions.set(slack, true)
      const draft = await current()
      const call = (input: unknown) => post(route(draft), input)
      const response = await call({
        action: action === 'send' ? 'review' : 'review-slack-draft',
        revision: draft.revision,
        destination,
      })
      const { approvalId, review } = (await response.json()) as {
        approvalId: string
        review: { text: string; mentions: { selected?: { id: string } }[] }
      }
      const confirm = () => call({ action, approvalId })
      const choose = (personId: string) => call({ action: 'choose-slack-mention', approvalId, index: 1, personId })
      assert({
        given: `an unresolved name during ${action}`,
        should: 'keep the words, block execution and reject IDs outside the reviewed list',
        actual: [
          review.text,
          review.mentions.map((m) => m.selected?.id),
          (await confirm()).status,
          (await choose('U0OTHER001')).status,
          posts.length,
          (await current()).unsaved,
        ],
        expected: [words, ['U0ALEX0001', undefined], 400, 400, 0, action === 'send' ? undefined : true],
      })
      const choice = await choose(action === 'send' ? 'W0PAT00002' : 'U0PAT00001')
      const next = (await choice.json()) as { approvalId: string }
      const save = () => call({ action, approvalId: next.approvalId })
      people[1]!.name = 'new.name'
      assert({
        given: 'a selection followed by a changed handle',
        should: 'consume only the new approval, once, without accepting a substitute at confirmation',
        actual: [
          (await confirm()).status,
          (await call({ action, approvalId: next.approvalId, personId: 'U0OTHER001' })).status,
          (await save()).status,
          (await save()).status,
        ],
        expected: [409, 400, 200, 409],
      })
    }
    const tool = createSendMessageTool(sending)
    const terminal = await tool.prepare({ destination, text: 'Thanks @Alex.' })
    const refusal = await tool.prepare({ destination, text: words }).catch((error) => error.message)
    assert({
      given: 'different reviewed people in the same words and a terminal approval',
      should: 'bind every occurrence to the chosen ID, never search outside the group, and stop an ambiguous tool call',
      actual: [
        drafts,
        posts,
        unexpected,
        terminal.lines.includes('Mention @Alex → Alexander Lane (U0ALEX0001)'),
        String(refusal).includes('@Pat'),
      ],
      expected: [
        ['*Review*\n\n<@U0ALEX0001>, ask <@U0PAT00001>. Thanks <@U0PAT00001>!'],
        [[channel, '*Review*\n\n<@U0ALEX0001>, ask <@W0PAT00002>. Thanks <@W0PAT00002>!', null, 'true', 'false']],
        [],
        true,
        true,
      ],
    })
  } finally {
    credentials.mockRestore()
    runner.mockRestore()
    requests.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

test('Beeper binds an existing chat, reply and attachment to the approved account and draft version', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-beeper-send-'))
  const permissions = new SendPermissions(root)
  const secrets = new TestSecretsProvider()
  await saveBeeperGrant(secrets, { token: 'mock', source: 'oauth', scope: 'read write' })
  const sender = { provider: 'beeper', accountID: 'atlas', userId: 'owner' } as const
  const account = {
    accountID: 'atlas',
    network: 'Signal',
    status: 'connected',
    user: { id: 'owner', username: 'alex' },
  }
  const chat = {
    id: '!direct',
    title: 'Jane Doe',
    accountID: 'atlas',
    network: 'Signal',
    type: 'single',
    isReadOnly: false,
    participants: { items: [{ id: 'jane', username: 'janedoe' }] },
  }
  const original = {
    chatID: chat.id,
    accountID: 'atlas',
    id: 'first',
    senderID: 'jane',
    senderName: 'Jane',
    text: 'Could you take a look?',
    sortKey: '1',
    timestamp: '2025-01-01T10:00:00Z',
  }
  const destination = { kind: 'beeper', account: account.accountID, to: chat.id }
  const writes: unknown[] = []
  let existing = ''
  let uncertain = false
  let checks = 0
  let merged = false
  const calls = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(input))
    if (pathname === '/v1/accounts') return Response.json([account, { accountID: 'slack', network: 'Slack' }])
    if (pathname === '/v1/chats/search' && searchParams.get('accountIDs') === 'atlas')
      return Response.json({
        items: [
          chat,
          { ...chat, id: 'other', accountID: 'unrelated' },
          { ...chat, id: 'combo', merge: { chatIDs: ['!direct', 'other'] } },
          { ...chat, id: 'news', title: 'News', isReadOnly: true },
        ],
      })
    if (pathname === '/v1/chats/!direct') {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body))
        writes.push(body)
        existing = body.draft.text
      }
      return Response.json({
        ...chat,
        draft: { text: existing },
        merge: merged ? { chatIDs: ['one', 'two'] } : undefined,
      })
    }
    if (pathname === '/v1/chats/!direct/messages/first') return Response.json(original)
    if (pathname === '/v1/chats/!direct/messages/pending') {
      checks++
      return Response.json({ ...original, id: 'final', isSender: true, sendStatus: { status: 'SUCCESS' } })
    }
    if (pathname === '/v1/assets/upload') {
      const file = (init!.body as FormData).get('file') as File
      writes.push([file.name, await file.text()])
      return Response.json({ uploadID: 'uploaded' })
    }
    if (pathname === '/v1/chats/!direct/messages') {
      if (init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)))
        if (uncertain) throw new Error('Response lost')
        return Response.json({ chatID: chat.id, pendingMessageID: 'pending' })
      }
      return Response.json({ items: [original, { ...original, id: 'wrong', chatID: '!elsewhere' }] })
    }
    throw new Error('Unexpected Beeper request')
  }) as typeof fetch)
  try {
    const sending = { permissions, secrets }
    const { current, post, app, review, prepare, route } = await withDraft(root, sending)
    const initial = await current()
    const recipients = '/main/drafts/' + initial.id + '/beeper-destinations'
    const search = (extra: object) => post(recipients, { account: 'atlas', ...extra })
    const options = await search({ query: 'Jane' })
    const replies = await search({ chatID: chat.id })
    assert({
      given: 'a connected account with sending off',
      should: 'filter destinations, show only the selected conversation, and block sends without adopting or writing',
      actual: [
        await options.json(),
        await replies.json(),
        (await review(initial, destination)).status,
        (await review(initial, { ...destination, account: 'slack' })).status,
        (await current()).unsaved,
        writes.length,
      ],
      expected: [
        { chats: [{ id: chat.id, label: chat.title, detail: 'janedoe', group: false, canReply: true }] },
        { messages: [{ id: 'first', author: 'Jane', excerpt: original.text }] },
        400,
        400,
        true,
        0,
      ],
    })
    const draftReview = (draft: WritingDraftView) =>
      post(route(draft), { action: 'review-beeper-draft', revision: draft.revision, destination })
    const prepared = await draftReview(initial)
    const { approvalId } = (await prepared.json()) as { approvalId: string }
    const swapped = await post(route(initial), { action: 'send', approvalId })
    const saved = await post(route(initial), { action: 'save-beeper-draft', approvalId })
    const draft = await current()
    assert({
      given: 'an explicit provider draft action, then a second draft in the same composer',
      should: 'save without sending, never substitute a send for draft approval and leave the occupied composer alone',
      actual: [
        swapped.status,
        saved.status,
        currentDraftVersion(draft).beeperDrafts,
        (await draftReview(draft)).status,
        writes.slice(),
      ],
      expected: [
        409,
        200,
        [{ id: chat.id, accountID: 'atlas', label: 'Jane Doe · Signal' }],
        400,
        [{ draft: { text: ORIGINAL_DRAFT } }],
      ],
    })
    await permissions.set(sender, true)
    const off = await prepare(draft, destination)
    await permissions.set(sender, false)
    const blocked = await off.send()
    await permissions.set(sender, true)
    const moved = await prepare(draft, destination)
    chat.accountID = 'switched'
    const wrong = await moved.send()
    chat.accountID = 'atlas'
    const changed = await prepare(draft, { ...destination, replyTo: 'first' })
    original.text = 'Edited question'
    const stale = await changed.send()
    chat.isReadOnly = true
    const readOnly = await review(draft, destination)
    chat.isReadOnly = false
    const individual = await prepare(draft, destination)
    merged = true
    const rerouted = await individual.send()
    merged = false
    assert({
      given: 'revoked permission, wrong account, an edited original, a read-only chat or a new merge',
      should: 'stop every post even after approval',
      actual: [blocked.status, wrong.status, stale.status, readOnly.status, rerouted.status, writes.length],
      expected: [400, 400, 400, 400, 400, 1],
    })
    const form = new FormData()
    form.set(
      'input',
      JSON.stringify({ action: 'review', revision: draft.revision, destination: { ...destination, replyTo: 'first' } }),
    )
    form.set('file', new File(['A sample'], 'atlas.txt', { type: 'text/plain' }))
    const fileReview = await app.request(route(draft), { method: 'POST', body: form })
    if (!fileReview.ok) throw new Error(await fileReview.text())
    const info = (await fileReview.json()) as { approvalId: string; review: { attachment: unknown } }
    const confirm = { action: 'send', approvalId: info.approvalId }
    const tool = createSendMessageTool(sending)
    const terminal = await tool.prepare({
      destination: { kind: 'beeper', account: 'Signal', to: chat.title, byName: true },
      text: 'Hello',
    })
    assert({
      given: 'a reply and file, then an attempt to replace the destination or replay the approval',
      should: 'send only the reviewed payload and check the pending ID before recording success',
      actual: [
        info.review.attachment,
        terminal.lines[0],
        writes.length,
        (await post(route(draft), { ...confirm, destination })).status,
        (await post(route(draft), confirm)).status,
        (await post(route(draft), confirm)).status,
        (await review(draft, destination)).status,
        writes.slice(1),
        checks,
        currentDraftVersion(await current()).deliveries?.[0]?.beeperMessageID,
      ],
      expected: [
        { name: 'atlas.txt', size: 8 },
        'Send via Signal in Beeper to Jane Doe (janedoe)?',
        1,
        400,
        200,
        409,
        409,
        [
          ['atlas.txt', 'A sample'],
          {
            text: ORIGINAL_DRAFT,
            replyToMessageID: 'first',
            attachment: { uploadID: 'uploaded', fileName: 'atlas.txt' },
          },
        ],
        1,
        'final',
      ],
    })
    uncertain = true
    const second = await withDraft(path.join(root, 'second'), sending)
    const entry = await second.current()
    const unknown = await second.prepare(entry, destination)
    assert({
      given: 'a lost response after submitting a Beeper send',
      should: 'keep the reservation after reloading, with no second post',
      actual: [
        (await unknown.send()).status,
        (await second.review(await second.current(), destination)).status,
        writes.length,
      ],
      expected: [503, 409, 4],
    })
  } finally {
    calls.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
