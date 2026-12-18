import { spyOn } from 'bun:test'
import { Buffer } from 'node:buffer'
import * as path from 'node:path'
import { addGmailAccount, withGmail } from '#commands/all/google/email/lib/testGmail.ts'
import { slackConnection } from '#commands/all/slack/lib/agentSlack.ts'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { currentDraftVersion } from '#lib/writingVoice/draftTypes.ts'
import { failure } from '#lib/writingVoice/testHelpers.ts'
import { assert, test } from '#test'
import { exactRecipient } from './delegation.ts'
import { ReplyCommand } from './replies.ts'
import { replyFixture, proposed, revised } from './replyTestHelpers.ts'

test('Ghostwriter prepares one draft per request and version, saves edits, reviews the exact revision and records a confirmed reply once', async () => {
  const f = await replyFixture()
  try {
    const { id, version } = f.first
    const run = (action: ReplyCommand) => f.service.run(id, version, action)
    const opened = await run({ action: 'open' })
    const draft = (await run({ action: 'compose' })).draft!
    const again = (await f.reopen().replies!.run(id, version, { action: 'compose' })).draft!
    assert({
      given: 'a first look and two openings across service restarts',
      should: 'retain the source and reuse a provisional Ghostwriter draft',
      actual: [
        opened.context.messages[0].body,
        opened.draft,
        again.unsaved,
        currentDraftVersion(again).text,
        f.generated.length,
        again.id === draft.id,
      ],
      expected: [f.first.summary, undefined, true, proposed, 1, true],
    })
    const old = { draftId: draft.id, revision: draft.revision }
    const before = (await run({ action: 'review', ...old })).approval!
    const rewrite = (await run({ action: 'rewrite', ...old, instruction: 'Shorten this.' })).draft!
    const stale = await failure(run({ action: 'send', approvalId: before.approvalId }))
    assert({
      given: 'new wording after a send review',
      should: 'adopt the draft, keep the old text for comparison and expire the old approval',
      actual: [
        rewrite.unsaved,
        rewrite.revision,
        currentDraftVersion(rewrite).text,
        rewrite.versions[0].text,
        stale.includes('expired'),
        f.sent,
      ],
      expected: [false, 2, revised, proposed, true, []],
    })
    const text = 'Could you leave both questions in the brief?'
    const edit = (
      await run({
        action: 'change',
        draftId: rewrite.id,
        revision: 2,
        change: { action: 'edit', revision: 2, text, explanation: 'Keep comments together.' },
      })
    ).draft!
    const review = (await run({ action: 'review', draftId: edit.id, revision: 3 })).approval!
    const send = { action: 'send' as const, approvalId: review.approvalId }
    const replace = ReplyCommand.safeParse({ ...send, to: 'other@example.com' })
    f.controls.fresh = false
    const outdated = await failure(run(send))
    assert({
      given: 'a replaced address or changed conversation',
      should: 'reject both before dispatch',
      actual: [replace.success, outdated.includes('changed'), f.sent],
      expected: [false, true, []],
    })
    f.controls.fresh = true
    const final = (await run({ action: 'review', draftId: edit.id, revision: 3 })).approval!
    await run({ action: 'send', approvalId: final.approvalId })
    await failure(run({ action: 'send', approvalId: final.approvalId }))
    await f.host.undismiss(id)
    const list = await f.host.list()
    const records = await f.service.activity()
    const detail = await f.service.activity(records.find((r) => r.status === 'reviewed')!.key)
    assert({
      given: 'a confirmed manual send and a repeated click',
      should: 'count the request once with no automatic credit and preserve the reviewed words',
      actual: [f.sent, list.stats, list.items.length, detail[0].reply, list.todayPoints],
      expected: [[text], { total: 2, sky: 0, reviewed: 1, other: 0, pending: 1, waiting: 1 }, 1, text, 100],
    })
  } finally {
    await f.dispose()
  }
})

test('delegation is prospective and tied to exact contacts, category and final wording', async () => {
  const f = await replyFixture()
  try {
    const { service, first, second, controls } = f
    const initial = await service.settings()
    await service.afterScan()
    const input = {
      revision: initial.revision,
      categories: ['clarify' as const],
      contacts: [initial.options.find((c) => c.label === first.senderName)!.key],
    }
    await service.settings(input)
    const stale = await failure(service.settings(input))
    await service.afterScan()
    assert({
      given: 'new permission after an existing request',
      should: 'skip the backlog and reject a stale settings tab',
      actual: [initial.contacts, stale.includes('changed'), f.generated.length, f.sent],
      expected: [[], true, 0, []],
    })
    controls.now = '10:42'
    const fresh = (id: string) => ({ ...first, version: id, receivedAt: '2031-03-19T10:34:00Z' })
    await f.seed({ ...second, receivedAt: '2031-03-19T10:35:00Z' })
    await service.afterScan()
    await f.seed({
      ...fresh('cost'),
      context: {
        ...first.context!,
        messages: [{ ...first.context!.messages[0], body: 'Can I approve the extra cost?' }],
      },
    })
    await service.afterScan()
    assert({
      given: 'an unselected person and a spending request',
      should: 'leave both in review without drafting',
      actual: f.generated.length,
      expected: 0,
    })
    controls.verify = false
    await f.seed(fresh('reject'))
    await service.afterScan()
    controls.verify = true
    controls.otherRecipient = true
    await f.seed(fresh('recipient'))
    await service.afterScan()
    controls.otherRecipient = false
    controls.category = 'review'
    await f.seed(fresh('review'))
    await service.afterScan()
    controls.category = 'clarify'
    controls.uncertain = true
    await f.seed(fresh('uncertain'))
    await service.afterScan()
    controls.uncertain = false
    await service.afterScan()
    assert({
      given: 'failed final verification, a changed address, decision or uncertain delivery',
      should: 'leave those requests for review without a retry',
      actual: [f.sent, f.generated.length],
      expected: [[], 4],
    })
    await f.seed(fresh('opened'))
    await service.run(first.id, 'opened', { action: 'open' })
    await service.afterScan()
    assert({
      given: 'an eligible request already opened in Today',
      should: 'leave ownership with the reviewer',
      actual: [f.sent, f.generated.length],
      expected: [[], 4],
    })
    await f.seed(fresh('allowed'))
    await service.afterScan()
    await f.reopen().replies!.afterScan()
    const stats = (await f.host.list()).stats
    assert({
      given: 'one verified eligible reply followed by another scan',
      should: 'send exactly once and count one autonomous reply',
      actual: [f.sent, stats],
      expected: [[proposed], { total: 1, sky: 1, reviewed: 0, other: 0, pending: 0, waiting: 1, delegating: true }],
    })
  } finally {
    await f.dispose()
  }
})

test('an unfinished reply is retried once, never reviewed or sent, and cannot replace a saved version on rewrite', async () => {
  const f = await replyFixture()
  try {
    const { id, version } = f.first
    const run = (command: ReplyCommand) => f.service.run(id, version, command)
    const note = '[Sam: state whether the launch is a preview.]'
    f.controls.outputs.push(note, proposed, note)
    const draft = (await run({ action: 'compose' })).draft!
    const error = await failure(run({ action: 'rewrite', draftId: draft.id, revision: 1, instruction: 'Try again.' }))
    const saved = (await run({ action: 'open' })).draft!
    const edit = (
      await run({
        action: 'change',
        draftId: saved.id,
        revision: 1,
        change: { action: 'edit', revision: 1, text: note, explanation: '' },
      })
    ).draft!
    const blocked = await failure(run({ action: 'review', draftId: edit.id, revision: 2 }))
    assert({
      given: 'a placeholder on the first pass, on rewrite and in a direct edit',
      should: 'show only the finished retry, preserve the last good version on failure and require a complete review',
      actual: [
        currentDraftVersion(draft).text,
        error.includes('placeholder'),
        currentDraftVersion(saved).text,
        saved.revision,
        blocked.includes('placeholder'),
        f.sent,
      ],
      expected: [proposed, true, proposed, 1, true, []],
    })
    f.controls.outputs.push(note, note)
    const failed = await failure(f.service.run(f.second.id, f.second.version, { action: 'compose' }))
    const owner = await f.service.run(f.second.id, f.second.version, {
      action: 'write',
      text: 'I’d call it a preview.',
    })
    assert({
      given: 'two incomplete attempts',
      should: 'end the retry and let the owner write a complete reply',
      actual: [failed.includes('placeholder'), owner.draft?.versions[0].author, f.generated.length],
      expected: [true, 'you', 5],
    })
  } finally {
    await f.dispose()
  }
})

test('old unsaved previews refresh once and preserve adopted drafts, edits and review boundaries', async () => {
  const f = await replyFixture()
  try {
    const { id, version } = f.first
    const run = (command: ReplyCommand) => f.service.run(id, version, command)
    const first = (await run({ action: 'compose' })).draft!
    const file = path.join(f.root, 'local', 'drafts', first.id + '.json')
    const legacy = async () => {
      const state = (await readJson<{ planning?: string }>(file))!
      delete state.planning
      await writeJson(file, state, 2)
    }
    const pending = (await run({ action: 'review', draftId: first.id, revision: 1 })).approval!
    await legacy()
    const opened = await run({ action: 'open' })
    f.controls.outputs.push(revised)
    const updated = (await run({ action: 'compose' })).draft!
    const expired = await failure(run({ action: 'send', approvalId: pending.approvalId }))
    const text = 'What should the brief cover?'
    await run({
      action: 'change',
      draftId: updated.id,
      revision: 1,
      change: { action: 'edit', revision: 1, text, explanation: '' },
    })
    await legacy()
    const saved = await f.reopen().replies!.run(id, version, { action: 'open' })
    assert({
      given: 'an earlier unsaved preview and a later adopted record, both without the new marker',
      should: 'regenerate the preview under the same editor key, expire the old review and keep the saved edit',
      actual: [
        opened.draft,
        updated.id === first.id,
        currentDraftVersion(updated).text,
        expired.includes('expired'),
        currentDraftVersion(saved.draft!).text,
        f.plans,
        f.sent,
      ],
      expected: [undefined, true, revised, true, text, ['review', 'review'], []],
    })
  } finally {
    await f.dispose()
  }
})

test('unattended attempts cannot send incomplete wording or supply the preview for a later owner review', async () => {
  const f = await replyFixture()
  try {
    const { service, first, controls } = f
    const initial = await service.settings()
    await service.settings({
      revision: initial.revision,
      categories: ['clarify'],
      contacts: [initial.options.find((c) => c.label === first.senderName)!.key],
    })
    controls.now = '10:42'
    const fresh = { ...first, receivedAt: '2031-03-19T10:34:00Z' }
    await f.seed(fresh)
    controls.outputs.push('[Sam: decide on the wording.]')
    await service.afterScan()
    await service.afterScan()
    controls.verify = false
    await f.seed({ ...fresh, version: 'second' })
    await service.afterScan()
    const opened = await service.run(first.id, 'second', { action: 'open' })
    controls.outputs.push(revised)
    const review = await service.run(first.id, 'second', { action: 'compose' })
    assert({
      given: 'an incomplete automatic proposal and a separate rejected delivery',
      should: 'make no send, skip repeat attempts, and plan again with owner review enabled',
      actual: [f.sent, opened.draft, f.plans, currentDraftVersion(review.draft!).text],
      expected: [[], undefined, ['automatic', 'automatic', 'review'], revised],
    })
  } finally {
    await f.dispose()
  }
})

test('a failed first draft leaves manual composition available, and dismissing a different request takes it out of the total', async () => {
  const f = await replyFixture()
  try {
    f.controls.fail = true
    const { id, version } = f.first
    await failure(f.service.run(id, version, { action: 'compose' }))
    const manual = await f.service.run(id, version, { action: 'write', text: 'Please add them in the brief.' })
    const cleared = await f.host.dismiss(f.second.id, f.second.version, 'dismissed')
    const restored = await f.host.undismiss(f.second.id)
    assert({
      given: 'a writer failure, a manual draft and a dismissal',
      should: 'keep the draft without sending, count only open requests and restore on undo',
      actual: [manual.draft?.versions[0].author, cleared.stats?.total, restored.stats?.total, f.sent],
      expected: ['you', 1, 2, []],
    })
  } finally {
    await f.dispose()
  }
})

test('a review expires when another process saves an edit or the source changes under the same request', async () => {
  const f = await replyFixture()
  try {
    const { id, version } = f.first
    const run = (command: ReplyCommand) => f.service.run(id, version, command)
    const draft = (await run({ action: 'compose' })).draft!
    const ref = { draftId: draft.id, revision: draft.revision }
    const before = (await run({ action: 'review', ...ref })).approval!
    const edit = (
      await f.reopen().replies!.run(id, version, {
        action: 'change',
        ...ref,
        change: { action: 'edit', revision: draft.revision, text: 'Please send the questions.', explanation: '' },
      })
    ).draft!
    const conflict = await failure(run({ action: 'send', approvalId: before.approvalId }))
    const reviewed = (await run({ action: 'review', draftId: edit.id, revision: edit.revision })).approval!
    await f.seed({ ...f.first, context: { ...f.first.context!, latestId: 'another' } })
    const updated = await failure(run({ action: 'send', approvalId: reviewed.approvalId }))
    assert({
      given: 'an old provisional review and then a new message without a row version change',
      should: 'invalidate both reviews before dispatch',
      actual: [conflict.includes('changed'), updated.includes('changed'), f.sent],
      expected: [true, true, []],
    })
  } finally {
    await f.dispose()
  }
})

test('a Today reply uses the shared Gmail permission, original envelope, one-use review and receipt', async () => {
  const account = 'owner@example.com'
  const writes: { thread: string; to: boolean; parent: boolean }[] = []
  await withGmail(
    (url, init) => {
      if (url.pathname.endsWith('/profile')) return { emailAddress: account }
      if (url.pathname.endsWith('/threads/abc12'))
        return {
          messages: [
            {
              id: 'faabc12',
              threadId: 'abc12',
              labelIds: ['INBOX'],
              payload: {
                headers: [
                  { name: 'From', value: 'Jane Doe <jane@example.com>' },
                  { name: 'To', value: account },
                  { name: 'Subject', value: 'Launch brief' },
                  { name: 'Message-ID', value: '<faabc12@example.com>' },
                ],
              },
            },
          ],
        }
      if (!url.pathname.endsWith('/messages/send')) throw new Error('Unexpected mail request')
      const { threadId, raw } = JSON.parse(String(init?.body))
      const headers = Buffer.from(raw, 'base64url').toString().split('\r\n\r\n')[0]!
      writes.push({
        thread: threadId,
        to: headers.includes('To: jane@example.com'),
        parent: headers.includes('In-Reply-To: <faabc12@example.com>'),
      })
      return { id: 'sent', threadId }
    },
    async (context) => {
      await addGmailAccount(context, account)
      const f = await replyFixture(context.secrets)
      try {
        const { id, version } = f.first
        const run = (command: ReplyCommand) => f.service.run(id, version, command)
        const draft = (await run({ action: 'compose' })).draft!
        const request = { action: 'review' as const, draftId: draft.id, revision: draft.revision }
        const off = await failure(run(request))
        const sender = { provider: 'gmail' as const, email: account }
        await f.permissions.set(sender, true)
        const pending = (await run(request)).approval!
        assert({
          given: 'sending off and then a review with the account enabled',
          should: 'resolve the exact envelope and keep the draft private',
          actual: [off.includes('Sending is off'), pending.review.provider, pending.review.text, writes.length],
          expected: [true, 'gmail', proposed, 0],
        })
        const confirmation = { action: 'send' as const, approvalId: pending.approvalId }
        await Promise.all([run(confirmation), run(confirmation)].map((p) => p.catch(() => undefined)))
        const history = await f.service.activity()
        const receipt = history.find((r) => r.status === 'reviewed')
        const detail = receipt && (await f.service.activity(receipt.key))[0]
        assert({
          given: 'two concurrent confirmations',
          should: 'deliver once in the original thread and show a link to the result',
          actual: [writes, detail?.reply, !!detail?.url?.includes('abc12')],
          expected: [[{ thread: 'abc12', to: true, parent: true }], proposed, true],
        })
      } finally {
        await f.dispose()
      }
    },
  )
})

test('Today identifies the original Slack DM, reviews the root and posts only a thread reply', async () => {
  const f = await replyFixture(new TestSecretsProvider())
  const workspace = 'https://atlas.slack.com'
  const channel = 'D0SAMPLE01'
  const peer = 'U0SAMPLE01'
  const userId = 'U0SAMPLE02'
  const ts = '1739447467.000123'
  const link = workspace + '/archives/' + channel + '/p1739447467000123'
  const target = { medium: 'Slack' as const, link }
  const row = {
    ...f.first,
    id: 'Slack:' + channel,
    source: 'Slack',
    kind: 'dm' as const,
    medium: 'Slack' as const,
    senderEmail: undefined,
    target,
  }
  const posts: unknown[] = []
  const credentials = spyOn(slackConnection, 'credentials').mockResolvedValue({ workspace, token: 'test' })
  const api = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const form = init?.body as URLSearchParams
    const ok = (value: object) => Response.json({ ok: true, ...value })
    switch (new URL(String(input)).pathname) {
      case '/api/auth.test':
        return ok({ user_id: userId, user: 'owner', url: workspace })
      case '/api/users.info':
        return ok({ user: { id: peer, real_name: 'Jane Doe' } })
      case '/api/client.userBoot':
        return ok({ ims: [{ id: channel, user: peer, is_im: true }] })
      case '/api/conversations.info':
        return ok({ channel: { id: channel, user: peer, is_im: true } })
      case '/api/conversations.replies':
        return ok({ messages: [{ ts, user: peer, text: row.summary }] })
      case '/api/chat.postMessage':
        posts.push(['channel', 'thread_ts', 'reply_broadcast', 'markdown_text'].map((key) => form.get(key)))
        return ok({ channel, ts: '1739447470.000123', message: { thread_ts: ts } })
      default:
        throw new Error('Unexpected Slack request')
    }
  }) as typeof fetch)
  try {
    await f.seed(row)
    await f.permissions.set({ provider: 'slack', workspace, userId }, true)
    const run = (command: ReplyCommand) => f.service.run(row.id, row.version, command)
    const draft = (await run({ action: 'compose' })).draft!
    const { review, approvalId } = (await run({ action: 'review', draftId: draft.id, revision: 1 })).approval!
    const other = { ...row, target: { ...target, link: link.replace(channel, 'D0SAMPLE02') } }
    assert({
      given: 'an exact DM permalink and an unrelated DM with the same display name',
      should: 'match only the original before dispatch',
      actual: [exactRecipient(row, review), exactRecipient(other, review), posts.length],
      expected: [true, false, 0],
    })
    await run({ action: 'send', approvalId })
    assert({
      given: 'a confirmed reply',
      should: 'keep the original channel and parent without broadcasting',
      actual: posts,
      expected: [[channel, ts, null, proposed]],
    })
  } finally {
    api.mockRestore()
    credentials.mockRestore()
    await f.dispose()
  }
})
