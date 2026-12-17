import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { DraftInputSchema, type VoiceDraftInput } from '#lib/writingVoice/types.ts'
import { listChatAutosaves } from '#shared/models/Chat/ChatStore/autosave.ts'
import { loadResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import { serializeContextLog, splitContextLog } from '#shared/models/Chat/document/ContextLog/mod.ts'
import { assert, test } from '#test'
import { pendingDraftEdit } from './draftRetry.ts'
import { correctedOnce, EDITED_DRAFT, ORIGINAL_DRAFT, WARM_DRAFT, writingDraftTestHost } from './draftsTestHelpers.ts'
import { createChatRoutes, type ToolRun } from './mod.ts'
import { slackReplyHint } from './slackReply.ts'

type App = ReturnType<typeof createChatRoutes>
const post = (app: App, url: string, body: unknown) =>
  app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const read = async (app: App, url: string) => (await app.request(url)).json() as Promise<any>
const current = async (app: App, id = 'main') => (await read(app, `/${id}/drafts`)).drafts[0] as WritingDraftView
const draftFiles = (root: string) => readdir(path.join(root, 'me', 'voice', 'drafts')).catch(() => [] as string[])
const send = async (app: App, id: string, message: string) => {
  const response = await post(app, `/${id}/messages`, {
    message,
    profile: 'test-thread-model',
    contextTokens: 0,
    saves: true,
  })
  const text = await response.text()
  if (!response.ok || text.includes('event: error')) throw new Error(text)
}

test('chat draft edits, thread revisions and accepted explanations share durable history', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-writing-'))
  const briefs: string[] = []
  const firstWriter = { model: 'claude-opus-5-5', effort: 'high' } as const
  const nextWriter = { model: 'gemini-4-neon', effort: 'low' } as const
  let host = writingDraftTestHost(root, {
    briefs,
    writerModel: (input) => (/warmer/i.test(input.instruction ?? '') ? nextWriter : firstWriter),
  })
  try {
    let app = createChatRoutes(host)
    await send(app, 'main', 'Draft an email to Jane.')
    const shown = await current(app)
    const filesBeforeUse = await draftFiles(root)
    const originalChat = await read(app, '/main')
    const explanation = 'Make the requested action and timing explicit for the recipient.'
    const edited = await post(app, `/main/drafts/${shown.id}`, {
      action: 'edit',
      revision: shown.revision,
      text: EDITED_DRAFT,
      explanation,
    })
    const first = ((await edited.clone().json()) as { draft: WritingDraftView }).draft
    await host.writingDrafts.idle()
    assert({
      given: 'a draft Sky wrote in chat, then the owner’s first edit in its frame',
      should: 'write no file until that edit, then save one readably named record in place of the shown frame',
      actual: [
        shown.unsaved,
        filesBeforeUse,
        first.unsaved,
        await draftFiles(root),
        ((await read(app, '/main/drafts')).drafts as WritingDraftView[]).map((draft) => draft.id),
      ],
      expected: [true, [], undefined, [`${first.id}.md`], [first.id]],
    })
    const example = (await host.writingDrafts.learning.edits(`draft:${first.id}`))[0]!
    const stale = await post(app, `/main/drafts/${first.id}`, {
      action: 'edit',
      revision: shown.revision,
      text: 'Obsolete text',
    })
    assert({
      given: 'a saved direct edit with its explanation followed by a stale save',
      should: 'retain the exact pair and reason without a redundant question or lost update',
      actual: [
        edited.status,
        first.id.endsWith('_Atlas-Review'),
        stale.status,
        example.original,
        example.revised,
        example.answer,
        example.question,
        currentDraftVersion(await current(app)).text,
      ],
      expected: [200, true, 409, ORIGINAL_DRAFT, EDITED_DRAFT, explanation, undefined, EDITED_DRAFT],
    })

    const opened = await post(app, '/main/replies', { ...originalChat.branchPoints[1], draftId: first.id })
    const child = ((await opened.json()) as { id: string }).id
    await send(app, child, 'Make this warmer; I want the request to feel appreciative.')
    await host.writingDrafts.idle()
    const proposed = await current(app)
    assert({
      given: 'Ask Sky opens a thread on the edited draft',
      should: 'update the same record while keeping the main conversation and unaccepted learning unchanged',
      actual: [
        proposed.id,
        currentDraftVersion(proposed).text,
        (await read(app, '/main')).turns,
        (await host.writingDrafts.learning.edits()).length,
        briefs.at(-1)?.includes(EDITED_DRAFT.replaceAll('\n', '\\n')),
      ],
      expected: [first.id, WARM_DRAFT, originalChat.turns, 1, true],
    })
    await post(app, `/${child}/drafts/${first.id}`, { action: 'accept', revision: proposed.revision })
    await host.writingDrafts.idle()
    const lessons = await host.writingDrafts.learning.edits(`draft:${first.id}`)
    assert({
      given: 'the owner accepts the AI revision in its frame',
      should: 'learn using their actual editing direction',
      actual: lessons.some(
        (entry) =>
          entry.original === EDITED_DRAFT &&
          entry.revised === WARM_DRAFT &&
          entry.answer === 'Make this warmer; I want the request to feel appreciative.',
      ),
      expected: true,
    })

    host = writingDraftTestHost(root, { briefs })
    app = createChatRoutes(host)
    const recovered = await current(app)
    const reply = await current(app, child)
    const restored = await post(app, `/main/drafts/${first.id}`, {
      action: 'restore',
      revision: recovered.revision,
      version: 1,
    })
    const restoredDraft = ((await restored.json()) as { draft: WritingDraftView }).draft
    await host.writingDrafts.idle()
    assert({
      given: 'two writers, a manual edit, and a restoration after the service restarted',
      should: 'preserve the writer with each generated version and its restored copy only',
      actual: restoredDraft.versions.map((version) => version.agentModel),
      expected: [firstWriter, undefined, nextWriter, firstWriter],
    })
    assert({
      given: 'a server restart and restoring an earlier version',
      should:
        'recover shared identities and append the restoration without deleting versions or manufacturing another lesson',
      actual: [
        reply.id,
        restoredDraft.versions.map((version) => version.text),
        (await host.writingDrafts.learning.edits()).length,
      ],
      expected: [first.id, [ORIGINAL_DRAFT, EDITED_DRAFT, WARM_DRAFT, ORIGINAL_DRAFT], 2],
    })
    const closed = await post(app, '/main/end', { save: true })
    const saved = ((await closed.json()) as { saved: { path: string } }).saved
    const loaded = await loadResumeSession(saved.path, { baseDir: root, chatLogDir: host.chatLogDir })
    assert({
      given: 'a filed chat',
      should: 'retain its editable draft link',
      actual: [closed.status, loaded.state.writingDrafts?.map((ref) => ref.id)],
      expected: [200, [first.id]],
    })
    const reopened = await post(app, '/open', { chat: path.relative(root, saved.path) })
    const reopenedId = ((await reopened.json()) as { id: string }).id
    const again = await current(app, reopenedId)
    assert({
      given: 'the saved conversation reopened under a new runtime ID',
      should: 'show the same draft and all earlier versions',
      actual: [again.id, again.revision],
      expected: [first.id, 4],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

test('draft mutation validates ownership and branches keep independent copies', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-draft-scope-'))
  const host = writingDraftTestHost(root)
  try {
    const app = createChatRoutes(host)
    await send(app, 'main', 'Draft an email.')
    await send(app, 'other', 'Draft another email.')
    const shown = await current(app)
    const badOwner = await post(app, `/other/drafts/${shown.id}`, {
      action: 'edit',
      revision: 1,
      text: 'Wrong conversation',
    })
    const invalid = await post(app, `/main/drafts/${shown.id}`, { action: 'restore', revision: 1, version: 100 })
    const filesAfterRefusals = await draftFiles(root)
    const adopted = await post(app, `/main/drafts/${shown.id}`, { action: 'adopt' })
    const draft = ((await adopted.json()) as { draft: WritingDraftView }).draft
    const main = await read(app, '/main')
    const branch = await post(app, '/main/branch', main.branchPoints[1])
    const id = ((await branch.json()) as { id: string }).id
    const fork = await current(app, id)
    await post(app, `/${id}/drafts/${fork.id}`, { action: 'edit', revision: fork.revision, text: EDITED_DRAFT })
    assert({
      given: 'an unrelated chat, an invalid restore, then a draft the owner works on and a separate branch',
      should: 'save nothing for a refused write, and leave the original intact when the branch edits its own copy',
      actual: [
        badOwner.status,
        invalid.status,
        filesAfterRefusals,
        fork.unsaved,
        fork.id !== draft.id,
        currentDraftVersion(await current(app)).text,
        currentDraftVersion(await current(app, id)).text,
        (await draftFiles(root)).length,
      ],
      expected: [404, 400, [], undefined, true, ORIGINAL_DRAFT, EDITED_DRAFT, 2],
    })
    await rm(path.join(root, 'me', 'voice', 'drafts', `${draft.id}.md`))
    const afterDelete = await current(app)
    const second = await post(app, '/main/branch', main.branchPoints[1])
    assert({
      given: 'the owner deletes the draft’s file from the notebook',
      should: 'show the words from the chat as an unsaved draft again, and still branch',
      actual: [afterDelete.unsaved, currentDraftVersion(afterDelete).text, second.status],
      expected: [true, ORIGINAL_DRAFT, 201],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

test('older writer results become editable on demand without duplicating their draft or changing the transcript', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-old-draft-'))
  const host = writingDraftTestHost(root)
  try {
    const first = createChatRoutes(host)
    await send(first, 'main', 'Draft an email.')
    const snapshots = await host.snapshots!()
    for (const snapshot of snapshots) {
      delete snapshot.state.writingDrafts
      delete snapshot.state.writingDraftFocus
      delete snapshot.runs
    }
    const app = createChatRoutes({ ...host, snapshots: async () => snapshots })
    const candidate = await current(app)
    const conversation = (await read(app, '/main')).turns
    assert({
      given: 'a recovered chat with a successful me_voice result predating draft records',
      should: 'show an editable candidate without creating a notebook record just by reading it',
      actual: [candidate.unsaved, currentDraftVersion(candidate).text, await host.writingDrafts.get(candidate.id)],
      expected: [true, ORIGINAL_DRAFT, null],
    })
    await post(app, `/main/drafts/${candidate.id}`, {
      action: 'edit',
      revision: 1,
      text: EDITED_DRAFT,
      explanation: 'Clarify the next action.',
    })
    await host.writingDrafts.idle()
    const drafts = (await read(app, '/main/drafts')).drafts as WritingDraftView[]
    assert({
      given: 'the owner edits that older result',
      should: 'adopt it once, retain the original and preserve the source response',
      actual: [
        drafts.length,
        drafts[0]!.unsaved,
        drafts[0]!.versions.map((v) => v.text),
        (await read(app, '/main')).turns,
      ],
      expected: [1, undefined, [ORIGINAL_DRAFT, EDITED_DRAFT], conversation],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

test('a Gmail reply keeps its original thread across adoption and revisions', async () => {
  const source = { account: 'owner@example.com', threadId: 'atlas' }
  for (const gmailReplyTo of [undefined, { ...source, messageId: 'original' }]) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-gmail-source-'))
    const inputs: VoiceDraftInput[] = []
    const host = writingDraftTestHost(root, { gmailReplyTo, inputs })
    try {
      const app = createChatRoutes(host)
      await send(
        app,
        'main',
        gmailReplyTo
          ? 'Reply to Jane.'
          : 'Help me draft a reply to Jane Doe on Gmail.\n\n[Original conversation](https://mail.google.com/mail/?authuser=owner%40example.com#all/atlas)',
      )
      const before = await current(app)
      await send(app, 'main', 'Make it warmer.')
      const revised = await current(app)
      const saved = await host.writingDrafts.require(revised.id)
      assert({
        given: gmailReplyTo ? 'a structured Gmail reply' : 'an older reply with the original conversation link',
        should: 'retain the source on the draft while keeping delivery fields out of the writer',
        actual: [
          before.input.gmailReplyTo,
          revised.revision,
          saved.input.gmailReplyTo,
          inputs.map((input) => input.gmailReplyTo),
        ],
        expected: [gmailReplyTo ?? source, 2, gmailReplyTo ?? source, [undefined, undefined]],
      })
    } finally {
      await host.writingDrafts.idle()
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('a Slack reply keeps its source across adoption and revisions without putting the link into the writing prompt', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-reply-source-'))
  const link = 'https://atlas.slack.com/archives/D0JANE0001/p1739447467000123'
  const inputs: VoiceDraftInput[] = []
  const host = writingDraftTestHost(root, { medium: 'Slack DM', slackReplyTo: link, inputs })
  try {
    const app = createChatRoutes(host)
    await send(app, 'main', 'Answer Jane on Slack.')
    const before = await current(app)
    await send(app, 'main', 'Make it warmer.')
    const revised = await current(app)
    const saved = await host.writingDrafts.require(revised.id)
    assert({
      given: 'an unsaved reply followed by a revision without any Slack metadata',
      should: 'keep the source on the saved draft and away from both writing calls',
      actual: [
        before.input.slackReplyTo,
        revised.revision,
        saved.input.slackReplyTo,
        inputs.map((input) => input.slackReplyTo),
      ],
      expected: [link, 2, link, [undefined, undefined]],
    })

    const text = 'Can we use these Atlas announcement quotes?'
    const other = 'https://atlas.slack.com/archives/D0JANE0001/p1739447490000000'
    const run: ToolRun = {
      tool: 'slack_read_dm',
      at: 1,
      status: 'success',
      started: 0,
      lines: [],
      output: { messages: [{ text, link }] },
    }
    const legacy = { ...before, input: { ...before.input, slackReplyTo: undefined, context: text, instruction: '' } }
    const hint = (content: string, runs: ToolRun[] = []) => slackReplyHint(legacy, [{ role: 'user', content }], runs)
    const group = link.replace('D0JANE0001', 'C0GROUP001')
    const channel = link.replace('D0JANE0001', 'G0ATLAS001')
    const older = {
      ...legacy,
      input: {
        ...legacy.input,
        medium: 'Slack group DM reply',
        recipient: 'Jane Doe and Pat Doe',
        context: `Original thread: ${group}.`,
      },
    }
    assert({
      given: 'a revised group reply with a permalink in context, or a quotation from a channel',
      should: 'recover the original conversation despite multiple recipients and avoid guessing between threads',
      actual: [
        slackReplyHint(older, [], [run]),
        slackReplyHint({ ...older, turn: 0 }, [{ role: 'user', content: `Reply to ${channel}` }], []),
        hint('Draft a response.', [
          { ...run, tool: 'slack_read_channel', output: { messages: [{ text, link: channel }] } },
        ]),
        hint(`Reply to ${group} and ${link}.`),
        hint(`Reply to ${channel} and ${group}.`),
        hint(`Write a fresh post about ${channel}.`),
      ],
      expected: [group, group, channel, 'choose', 'choose', undefined],
    })
    assert({
      given: 'an older card with a link, a quote, later reads, several possible parents or a fresh request',
      should: 'use only an identified parent, offer a choice for uncertainty and leave a fresh DM alone',
      actual: [
        hint(`Reply to [this question](${link}).`),
        hint('Draft a response.', [run]),
        hint('Reply to Jane.', [{ ...run, at: 3 }]),
        hint(`Respond to ${link} and ${other}.`),
        hint('Write a new DM to Jane.', [run]),
      ],
      expected: [link, link, 'choose', 'choose', undefined],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

test('a revision typed in the main chat is a first use: one record holds both versions from the turn they began', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-typed-revision-'))
  const host = writingDraftTestHost(root)
  try {
    const app = createChatRoutes(host)
    await send(app, 'main', 'Draft an email to Jane.')
    const before = await draftFiles(root)
    await send(app, 'main', 'Make this warmer.')
    await host.writingDrafts.idle()
    const drafts = (await read(app, '/main/drafts')).drafts as WritingDraftView[]
    assert({
      given: 'a draft Sky wrote, then a revision the owner asked for in the conversation',
      should: 'write no file for the first draft, then save one record with both versions and teach nothing yet',
      actual: [
        before,
        (await draftFiles(root)).length,
        drafts.map((draft) => [draft.unsaved, draft.turn, draft.versions.map((version) => version.text)]),
        drafts[0]!.versions[1]!.direction,
        (await host.writingDrafts.learning.edits()).length,
      ],
      expected: [[], 1, [[undefined, 1, [ORIGINAL_DRAFT, WARM_DRAFT]]], 'Make this warmer.', 0],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

const SHORT_DRAFT = 'Hi Jane,\n\nThe Atlas draft is ready for your review by Friday.\n\nThanks.'

const writer = (input: VoiceDraftInput) =>
  /shorter/i.test(input.instruction ?? '')
    ? SHORT_DRAFT
    : /warmer/i.test(input.instruction ?? '')
      ? WARM_DRAFT
      : input.meaning

test('a revision Sky makes before its turn ends is the next version of the same draft, still unsaved', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-same-turn-revision-'))
  const inputs: VoiceDraftInput[] = []
  const host = writingDraftTestHost(root, {
    inputs,
    draft: writer,
    followUp: correctedOnce((result) => ({ draftId: result.draftId, draftRevision: result.draftRevision })),
  })
  try {
    const app = createChatRoutes(host)
    await send(app, 'main', 'Draft an email to Jane.')
    const drafts = (await read(app, '/main/drafts')).drafts as WritingDraftView[]
    assert({
      given: 'Sky drafts a message, then revises it in the same turn by the draftId the tool returned',
      should: 'show one unsaved draft holding both versions, give the writer the words it revises, and write no file',
      actual: [
        drafts.map((draft) => [draft.unsaved, draft.turn, draft.versions.map((v) => [v.author, v.text])]),
        inputs[1]?.meaning,
        await draftFiles(root),
      ],
      expected: [
        [
          [
            true,
            1,
            [
              ['sky', ORIGINAL_DRAFT],
              ['sky', WARM_DRAFT],
            ],
          ],
        ],
        ORIGINAL_DRAFT,
        [],
      ],
    })
    await send(app, 'main', 'Make it shorter.')
    await host.writingDrafts.idle()
    const after = (await read(app, '/main/drafts')).drafts as WritingDraftView[]
    assert({
      given: 'the owner then asks for a shorter version in the next turn',
      should: 'save one record with all three versions, placed at the turn the draft began',
      actual: [
        after.map((draft) => [draft.unsaved, draft.turn, draft.versions.map((v) => v.text)]),
        (await draftFiles(root)).length,
      ],
      expected: [[[undefined, 1, [ORIGINAL_DRAFT, WARM_DRAFT, SHORT_DRAFT]]], 1],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

test('a revision that names the draft by its words instead of its id revises that same draft', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-same-turn-words-'))
  const inputs: VoiceDraftInput[] = []
  const host = writingDraftTestHost(root, {
    inputs,
    draft: writer,
    followUp: correctedOnce((result) => ({ original: result.draft })),
  })
  try {
    const app = createChatRoutes(host)
    await send(app, 'main', 'Draft an email to Jane.')
    const drafts = (await read(app, '/main/drafts')).drafts as WritingDraftView[]
    assert({
      given: 'Sky revises its new draft in the same turn, passing the draft’s exact words as original and no id',
      should: 'give the writer those words to revise and keep one unsaved draft with both versions',
      actual: [
        inputs[1]?.meaning,
        drafts.map((draft) => [draft.unsaved, draft.versions.map((v) => v.text)]),
        await draftFiles(root),
      ],
      expected: [ORIGINAL_DRAFT, [[true, [ORIGINAL_DRAFT, WARM_DRAFT]]], []],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

test('a second pass without an unmet instruction reuses the successful version', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-draft-completed-'))
  const inputs: VoiceDraftInput[] = []
  const host = writingDraftTestHost(root, {
    inputs,
    draft: writer,
    followUp: (result) => ({
      action: 'draft',
      draftId: result.draftId,
      draftRevision: result.draftRevision,
      instruction: 'Polish again.',
      meaning: '',
    }),
  })
  try {
    const app = createChatRoutes(host)
    await send(app, 'main', 'Draft an email to Jane.')
    const first = await current(app)
    await send(app, 'main', 'Make it warmer.')
    const saved = await current(app)
    assert({
      given: 'extra passes on both a new message and a successfully revised message',
      should: 'run the writer once per requested edit and keep a single version of each result',
      actual: [
        inputs.length,
        first.unsaved,
        first.versions.length,
        saved.versions.map((v) => v.text),
        inputs[1]?.meaning,
        inputs[1]?.context?.includes('undefined') ?? false,
      ],
      expected: [2, true, 1, [ORIGINAL_DRAFT, WARM_DRAFT], ORIGINAL_DRAFT, false],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

test('a failed follow-up can retry just its recorded edit after reload, only on the matching version', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-draft-retry-'))
  const inputs: VoiceDraftInput[] = []
  const instruction = 'Include the requested Friday deadline.'
  let fail = true
  const host = writingDraftTestHost(root, {
    inputs,
    draft: (input) => {
      if (input.instruction !== instruction) return writer(input)
      if (fail) throw new Error('The writer is unavailable.')
      return SHORT_DRAFT
    },
    followUp: (result) =>
      result.draftRevision === 2
        ? {
            action: 'draft',
            draftId: result.draftId,
            draftRevision: 2,
            instruction,
            unmetRequirement: 'Include the Friday deadline.',
            context: 'The agreed day is Friday.',
          }
        : undefined,
  })
  try {
    let app = createChatRoutes(host)
    await send(app, 'main', 'Draft an email to Jane.')
    await send(app, 'main', 'Make it warmer and include the requested deadline.')
    await host.writingDrafts.idle()
    app = createChatRoutes(host)
    const before = await current(app)
    const runs: ToolRun[] = (await read(app, '/main')).runs
    const failed = runs.find((run) => run.callId === before.failedEdit!.callId)!
    const legacy = (error: string) => ({ ...failed, output: { success: false, error } })
    const timedOut = legacy('The operation timed out.')
    const missingMeaning = legacy(DraftInputSchema.safeParse({}).error!.message)
    assert({
      given: 'older timeouts and missing-meaning failures recorded before retry metadata existed',
      should: 'recover the exact edit for the matching version and leave unrelated or resolved failures alone',
      actual: [
        pendingDraftEdit([timedOut], before)?.input.instruction,
        pendingDraftEdit([missingMeaning], before)?.input.draftId,
        pendingDraftEdit([timedOut], { ...before, revision: before.revision + 1 }),
        pendingDraftEdit([{ ...timedOut, editRetried: true }], before),
        pendingDraftEdit([legacy('The draft belongs to a different conversation.')], before),
      ],
      expected: [instruction, before.id, undefined, undefined, undefined],
    })
    const url = `/main/drafts/${before.id}`
    const retry = { action: 'retry-edit', callId: before.failedEdit!.callId, revision: before.revision }
    const otherCall = await post(app, url, { ...retry, callId: 'some-other-call' })
    const otherVersion = await post(app, url, { ...retry, revision: 1 })
    const previousInput = inputs.at(-1)
    fail = false
    const applied = await post(app, url, retry)
    const again = await post(app, url, retry)
    const after = await current(app)
    assert({
      given: 'version two succeeded and a specific follow-up failed in that same turn',
      should: 'keep the saved wording and offer, retry the exact model input once, and refuse obsolete requests',
      actual: [
        currentDraftVersion(before).text,
        before.failedEdit!.instruction,
        before.failedEdit!.error,
        [otherCall.status, otherVersion.status, applied.status, again.status],
        inputs.length,
        inputs.at(-1),
        after.failedEdit,
        after.versions.map((v) => v.text),
        (await read(app, '/main')).turns.length,
      ],
      expected: [
        WARM_DRAFT,
        instruction,
        'The writer is unavailable.',
        [409, 409, 200, 409],
        4,
        previousInput,
        undefined,
        [ORIGINAL_DRAFT, WARM_DRAFT, SHORT_DRAFT],
        4,
      ],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})

test('the drafts list rides with the message after a change, so an edit never rewrites the system prompt', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-chat-writing-cache-'))
  const briefs: string[] = []
  const requests: NonNullable<Parameters<typeof writingDraftTestHost>[1]>['requests'] = []
  const host = writingDraftTestHost(root, { briefs, requests })
  try {
    const app = createChatRoutes(host)
    await send(app, 'main', 'Draft an email to Jane.')
    const shown = await current(app)
    await post(app, `/main/drafts/${shown.id}`, { action: 'edit', revision: shown.revision, text: EDITED_DRAFT })
    await host.writingDrafts.idle()
    await send(app, 'main', 'Is the timing clear now?')
    const said = (request: (typeof requests)[number]) =>
      request.messages
        .filter((message) => message.role === 'user')
        .map((message) =>
          typeof message.content === 'string'
            ? message.content
            : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n'),
        )
    const sent = (request: (typeof requests)[number]) =>
      request.messages.map(({ providerOptions: _, ...message }) => JSON.stringify(message))
    const edited = EDITED_DRAFT.replaceAll('\n', '\\n')
    const [first, second] = requests as [(typeof requests)[number], (typeof requests)[number]]
    const followUp = said(second).at(-1)!
    assert({
      given: 'a first message with no draft yet, the owner’s edit in the draft’s frame, then a second message',
      should:
        'send the same system prompt both times, with no list in it, and give the edited words with the second message, ahead of what the owner said',
      actual: {
        requests: requests.length,
        sameSystemPrompt: JSON.stringify(first.instructions) === JSON.stringify(second.instructions),
        listInSystemPrompt: [first, second].some((request) =>
          request.instructions.join('\n').includes('Current drafts ('),
        ),
        listsGiven: briefs.map((list) => list.includes('Current drafts (')),
        firstMessageHasList: said(first).join('\n').includes('Current drafts ('),
        editReachedTheModel: followUp.includes(edited),
        listBeforeWords: followUp.indexOf(edited) < followUp.indexOf('Is the timing clear now?'),
        earlierMessagesUntouched: sent(first).every((message, at) => sent(second)[at] === message),
      },
      expected: {
        requests: 2,
        sameSystemPrompt: true,
        listInSystemPrompt: false,
        listsGiven: [false, true],
        firstMessageHasList: false,
        editReachedTheModel: true,
        listBeforeWords: true,
        earlierMessagesUntouched: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a chat restored from large tool history recovers its draft cleanly without leaking recovery JSON', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-large-draft-recovery-'))
  const host = writingDraftTestHost(root)
  try {
    const prior = createChatRoutes({ ...host, snapshots: async () => [] })
    await send(prior, 'main', 'Draft an email to Jane.')
    const snapshot = (await listChatAutosaves(path.join(root, 'state')))[0]!
    const { body, entries, details } = splitContextLog(await readFile(snapshot.path, 'utf8'))
    const result = details?.session?.modelMessages?.find((message) => message.role === 'tool')?.content[0]
    if (
      result?.type !== 'tool-result' ||
      result.output.type !== 'json' ||
      !result.output.value ||
      typeof result.output.value !== 'object' ||
      Array.isArray(result.output.value)
    )
      throw new Error('Expected the saved writer result')
    result.output.value = { ...result.output.value, context: 'Mock tool history. '.repeat(150_000) }
    await writeFile(snapshot.path, body + serializeContextLog(entries, details))

    const recovered = createChatRoutes(host)
    const restored = await read(recovered, '/main')
    const draft = await current(recovered)
    const edited = await post(recovered, `/main/drafts/${draft.id}`, {
      action: 'edit',
      revision: draft.revision,
      text: EDITED_DRAFT,
    })
    await host.writingDrafts.idle()
    assert({
      given: 'a service recovering a conversation whose tool history spans several megabytes',
      should: 'keep recovery JSON out of the reply, restore the draft, and accept direct edits',
      actual: [
        restored.turns.length,
        restored.turns.at(-1).content.includes('CONTEXT-LOG'),
        currentDraftVersion(draft).text,
        edited.status,
        currentDraftVersion(await current(recovered)).text,
      ],
      expected: [2, false, ORIGINAL_DRAFT, 200, EDITED_DRAFT],
    })
  } finally {
    await host.writingDrafts.idle()
    await rm(root, { recursive: true, force: true })
  }
})
