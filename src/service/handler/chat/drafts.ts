import type { Hono } from 'hono'
import { z } from 'zod'
import { gmailAccounts } from '#commands/all/google/email/lib/resolveGmailClient.ts'
import { resolveGmailReply } from '#lib/google/send.ts'
import { GmailReplySource } from '#lib/messaging/email.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import type { MessageHost } from '#lib/messaging/send.ts'
import { hash } from '#lib/outbox/files.ts'
import { changeDraft, DraftMutationSchema, mutateWritingDraft } from '#lib/writingVoice/draftActions.ts'
import { reviseUnsaved } from '#lib/writingVoice/draftChanges.ts'
import { writingDraftTools } from '#lib/writingVoice/draftChat.ts'
import { WritingDraftId } from '#lib/writingVoice/draftId.ts'
import type { WritingDraftStore } from '#lib/writingVoice/drafts.ts'
import { currentDraftVersion, unquotedDraft, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { runGhostwriter } from '#lib/writingVoice/model.ts'
import { MAX_WRITING_CHARS, WriterModelSchema, WritingVoiceError } from '#lib/writingVoice/types.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import { readSkyConfigFile } from '#shared/config/loader.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import { hold } from '../../activity.ts'
import { pendingDraftEdit } from './draftRetry.ts'
import { suggestEmailAccount } from './emailAccount.ts'
import { gmailReplyHint } from './gmailReply.ts'
import type { Thread, ToolRun } from './mod.ts'
import type { ReplyThreadHost } from './replyThreads.ts'
import { registerMessageSend } from './sendMessage.ts'
import { slackReplyHint } from './slackReply.ts'

const Mutation = z.union([
  DraftMutationSchema,
  z.object({ action: z.literal('adopt') }),
  z.object({ action: z.literal('focus') }),
  z.object({ action: z.literal('retry-edit'), callId: z.string().min(1), revision: z.number().int().positive() }),
])

const EmailAccountRequest = z.strictObject({ revision: z.number().int().positive() })

type DraftHistory = { runs: readonly ToolRun[]; turns: readonly ConversationMessage[]; started: string }

/**
 * Drafts the owner has not worked on yet. Their words live in the chat's recorded writer output,
 * and no notebook file exists for them. The owner's first use of the frame saves the record.
 * Only a recorded successful writer output qualifies.
 */
function unsavedDrafts(
  thread: DraftHistory,
  chatId: string,
  store: WritingDraftStore,
  linked: WritingDraftView[],
): WritingDraftView[] {
  const drafts: WritingDraftView[] = []
  for (const run of thread.runs) {
    if (run.tool !== 'me_voice' || run.status !== 'success' || !run.output || typeof run.output !== 'object') continue
    const output = run.output as Record<string, unknown>
    const input = run.input && typeof run.input === 'object' ? (run.input as Record<string, unknown>) : {}
    if (
      output.success === false ||
      typeof output.draft !== 'string' ||
      !output.draft.trim() ||
      output.draft.length > MAX_WRITING_CHARS
    )
      continue
    const turn = Math.floor(run.at / 2) + 1
    const text = unquotedDraft(output.draft)
    const agentModel = WriterModelSchema.safeParse(output.agentModel).data
    // A saved record of these words, in this turn, already owns the frame.
    if (
      linked.some(
        (draft) =>
          draft.id === output.draftId ||
          (draft.turn === turn && draft.versions.some((v) => v.text === output.draft || v.text === text)),
      )
    )
      continue
    // The writer names a draft nobody has used yet. Older results carry no name, so one is derived for them.
    const named = output.unsaved === true ? WritingDraftId.safeParse(output.draftId).data : undefined
    // Sky revised that draft before its turn ended: the same draft, one version on.
    const earlier = named ? drafts.find((draft) => draft.id === named) : undefined
    if (earlier) {
      reviseUnsaved(earlier, { draft: text, agentModel })
      continue
    }
    const id = named ?? hash(JSON.stringify([chatId, run.callId, run.at, output.draft])).slice(0, 32)
    if (drafts.some((draft) => draft.id === id)) continue
    const meaning = [input.meaning, input.original].find(
      (value): value is string => typeof value === 'string' && !!value.trim(),
    )
    const draft = store.initial(
      {
        meaning: (meaning ?? text).slice(0, MAX_WRITING_CHARS),
        medium: typeof input.medium === 'string' && input.medium.trim() ? input.medium.slice(0, 80) : 'Message',
        recipient: typeof input.recipient === 'string' ? input.recipient.slice(0, 300) : '',
        gmailReplyTo: GmailReplySource.safeParse(input.gmailReplyTo).data,
        slackReplyTo:
          typeof input.slackReplyTo === 'string' && input.slackReplyTo.trim()
            ? input.slackReplyTo.trim().slice(0, 2000)
            : undefined,
        context: typeof input.context === 'string' ? input.context.slice(0, 40_000) : '',
      },
      text,
      `chat:${chatId}`,
      id,
    )
    // Stable display metadata: a refresh must not make an old result look newly created.
    draft.created = thread.started
    draft.updated = draft.created
    draft.versions[0]!.created = draft.created
    if (agentModel) draft.versions[0]!.agentModel = agentModel
    const view = { ...draft, turn, unsaved: true }
    // Recover the source before adoption, including when the first edit happens in a draft discussion.
    view.input.gmailReplyTo = gmailReplyHint(view, thread.turns, thread.runs)
    view.input.slackReplyTo = slackReplyHint(view, thread.turns, thread.runs)
    drafts.push(view)
  }
  return drafts
}

/** A thread's drafts: the saved records it links, then the words nobody has saved yet. */
async function threadDrafts(
  thread: DraftHistory,
  chatId: string,
  store: WritingDraftStore,
  links: readonly { id: string; turn: number }[],
): Promise<WritingDraftView[]> {
  const drafts: WritingDraftView[] = []
  for (const ref of links) {
    // The owner may delete a draft's file. Its words are still in the chat, so the frame returns unsaved.
    const draft = await store.get(ref.id)
    if (draft) drafts.push({ ...draft, turn: ref.turn })
  }
  return [...drafts, ...unsavedDrafts(thread, chatId, store, drafts)]
}

/**
 * The unsaved drafts a turn's writer tools can revise, under the same ids the page shows them with.
 * Asking Sky to revise one is a first use like any other: the tool saves its record then.
 */
export function unsavedDraftsOf(
  chatId: string,
  store: WritingDraftStore,
  runs: () => readonly ToolRun[],
  started: string,
): (
  links: readonly { id: string; turn: number }[],
  turns: readonly ConversationMessage[],
) => Promise<WritingDraftView[]> {
  return async (links, turns) =>
    (await threadDrafts({ runs: runs(), turns, started }, chatId, store, links)).filter((draft) => draft.unsaved)
}

export function registerWritingDraftRoutes(
  app: Hono,
  store: WritingDraftStore,
  host: ReplyThreadHost & {
    accepting: Set<string>
    activeTurns: Map<string, AbortController>
    drain: (id: string) => void
  },
  sending?: MessageHost,
): void {
  const read = async (id: string): Promise<Thread> => {
    await host.ready
    const thread = host.threads.get(id)
    if (!thread) throw new WritingVoiceError('Reopen this conversation to edit its drafts.', 404)
    return thread
  }
  const readDrafts = (thread: Thread, id: string) =>
    threadDrafts(
      { runs: thread.runs, turns: thread.session.turns, started: thread.session.startTime.toString() },
      id,
      store,
      thread.session.writingDraftLinks,
    )
  const list = async (thread: Thread, id: string) => {
    const drafts = await readDrafts(thread, id)
    for (const draft of drafts) if (!draft.unsaved) store.learn(draft.id)
    return drafts
  }
  // A saved draft can predate the reply field. Keep its stored editing context intact for retry checks.
  const withSource = (thread: Thread, draft: WritingDraftView): WritingDraftView => ({
    ...draft,
    input: {
      ...draft.input,
      gmailReplyTo: gmailReplyHint(draft, thread.session.turns, thread.runs),
      slackReplyTo: slackReplyHint(draft, thread.session.turns, thread.runs),
    },
  })
  const status = (error: unknown) =>
    error instanceof WritingVoiceError ? error.status : error instanceof z.ZodError ? 400 : 500
  const message = (error: unknown) => (error instanceof Error ? error.message : 'Sky could not save this draft.')

  if (sending)
    registerMessageSend(
      app,
      read,
      (thread, id) => ({
        ...sending,
        store,
        find: async (draftId) => {
          const draft = (await list(thread, id)).find((entry) => entry.id === draftId)
          return draft && withSource(thread, draft)
        },
        link: (draftId, turn) => thread.session.linkWritingDraft(draftId, turn),
      }),
      host,
    )

  const discussions = new Map<string, Promise<string>>()
  app.post('/drafts/:draft/discuss', async (c) => {
    try {
      await host.ready
      const draftId = WritingDraftId.parse(c.req.param('draft'))
      const draft = await store.require(draftId)
      await store.beforeChange(draft, 'sky')
      let opening = discussions.get(draftId)
      if (!opening) {
        opening = (async () => {
          const id = `draft-${draftId}`
          const thread =
            host.threads.get(id) ??
            (await host.open(id, {
              id,
              title: draft.input.recipient ? `Draft to ${draft.input.recipient}` : 'Draft discussion',
              state: {
                conversation: [],
                universePaths: [],
                queries: [],
                lastTurn: 0,
                contextLog: [],
                writingDrafts: [{ id: draftId, turn: 0 }],
                writingDraftFocus: draftId,
              },
            }))
          if (!thread.session.writingDraftLinks.some((ref) => ref.id === draftId))
            await thread.session.linkWritingDraft(draftId, 0)
          if (!thread.busy) await thread.session.focusWritingDraft(draftId)
          await thread.session.snapshot()
          host.changed(thread)
          return id
        })().finally(() => discussions.delete(draftId))
        discussions.set(draftId, opening)
      }
      return c.json({ id: await opening }, 201)
    } catch (error) {
      return c.json({ message: message(error) }, status(error))
    }
  })

  app.get('/:id/drafts', async (c) => {
    try {
      const id = c.req.param('id')
      const thread = await read(id)
      const drafts = (await list(thread, id)).map((draft) => ({
        ...withSource(thread, draft),
        failedEdit: pendingDraftEdit(thread.runs, draft)?.offer,
      }))
      return c.json({ drafts, focused: thread.session.focusedWritingDraft })
    } catch (error) {
      return c.json({ message: message(error) }, status(error))
    }
  })

  // The client supplies only the card identity. Read the conversation and eligible senders here.
  app.post('/:id/drafts/:draft/email-account', async (c) => {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ account: null }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json')) return c.json({ account: null }, 400)
    if (!sending) return c.json({ account: null })
    try {
      const id = c.req.param('id')
      const shownId = WritingDraftId.parse(c.req.param('draft'))
      const { revision } = EmailAccountRequest.parse(await c.req.json())
      const thread = await read(id)
      const drafts = await readDrafts(thread, id)
      const draft = drafts.find((entry) => entry.id === shownId)
      if (
        !draft ||
        !draft.source.startsWith('chat:') ||
        draft.revision !== revision ||
        (!draft.input.gmailReplyTo && !/mail/i.test(draft.input.medium))
      )
        return c.json({ account: null })
      const source = gmailReplyHint(draft, thread.session.turns, thread.runs)
      if (source) {
        c.header('Cache-Control', 'no-store')
        try {
          const reply = await resolveGmailReply(sending, source, draft.input.recipient)
          return c.json({ account: reply.account, reply })
        } catch (error) {
          return c.json(
            {
              account: source.account,
              message: error instanceof SendError ? error.message : 'Check the original conversation in Gmail.',
            },
            409,
          )
        }
      }
      const { withGmail } = await gmailAccounts(sending.secrets)
      if (withGmail.length <= 1) return c.json({ account: withGmail[0] ?? null })
      const account = await runWithUsageSource('me:voice', () =>
        suggestEmailAccount(
          decisionModel('default', { secrets: sending.secrets }),
          {
            accounts: withGmail,
            categories: readSkyConfigFile()?.parsed.google?.accountCategories,
            draft,
            title: thread.title,
            turns: thread.session.turns,
          },
          { signal: c.req.raw.signal },
        ),
      )
      return c.json({ account })
    } catch {
      // A missing decision key or unavailable model must leave the ordinary account picker usable.
      return c.json({ account: null })
    }
  })

  app.post('/:id/drafts/:draft', async (c) => {
    try {
      const id = c.req.param('id')
      const thread = await read(id)
      const shownId = WritingDraftId.parse(c.req.param('draft'))
      const input = Mutation.parse(await c.req.json())
      if (thread.busy || host.accepting.has(id))
        throw new WritingVoiceError('Wait for Sky to finish the current action before changing the draft.', 409)
      if (input.action === 'retry-edit') {
        host.accepting.add(id)
        thread.busy = true
        const stop = new AbortController()
        host.activeTurns.set(id, stop)
        const release = hold('writing draft edit')
        try {
          const session = thread.session
          const shown = (await list(thread, id)).find((draft) => draft.id === shownId)
          const pending = shown && pendingDraftEdit(thread.runs, shown)
          if (!pending || pending.offer.callId !== input.callId || shown.revision !== input.revision)
            throw new WritingVoiceError(
              'This edit is no longer pending on that draft version. Review the current draft.',
              409,
            )
          const ownerRequest = session.turns[pending.run.at - 1]
          const tools = writingDraftTools(
            {
              context: { instructions: '', conversation: ownerRequest?.role === 'user' ? [ownerRequest] : [] },
              writingDrafts: {
                list: () => session.writingDraftLinks,
                focus: () => session.focusedWritingDraft,
                link: (draftId, turn) => session.linkWritingDraft(draftId, turn),
              },
            },
            store,
            () =>
              unsavedDraftsOf(
                id,
                store,
                () => thread.runs,
                session.startTime.toString(),
              )(session.writingDraftLinks, session.turns),
          )
          const result = await runGhostwriter({ parent: session.resolvedModel }, () =>
            tools.draft(pending.input, AbortSignal.any([stop.signal, c.req.raw.signal]), shown.input),
          )
          pending.run.editRetried = true
          await session.snapshot()
          const draft = await store.require(result.draftId)
          return c.json({
            draft: withSource(thread, { ...draft, turn: shown.turn }),
            text: currentDraftVersion(draft).text,
          })
        } finally {
          thread.busy = false
          host.activeTurns.delete(id)
          host.accepting.delete(id)
          host.changed(thread)
          release()
          host.drain(id)
        }
      }
      let ref = thread.session.writingDraftLinks.find((entry) => entry.id === shownId)
      if (!ref) {
        ref = await store.lock(shownId, async () => {
          const shown = (await list(thread, id)).find((entry) => entry.id === shownId && entry.unsaved)
          if (!shown) throw new WritingVoiceError('That draft is not part of this conversation.', 404)
          const { turn, unsaved: _unsaved, ...record } = shown
          // A change that cannot apply must leave no record behind: try it on the shown words first.
          if (input.action === 'retry-learning')
            throw new WritingVoiceError('This draft has nothing to learn from yet.', 409)
          if (input.action !== 'adopt' && input.action !== 'focus')
            changeDraft(structuredClone(record), input, store.clock())
          // The owner's first use saves the record, under a readable name of its own.
          const saved = await store.adopt(record)
          await thread.session.linkWritingDraft(saved.id, turn)
          return { id: saved.id, turn }
        })
      }
      const draftId = ref.id
      let draft = await store.require(draftId)
      if (input.action === 'focus') await thread.session.focusWritingDraft(draftId)
      else if (input.action !== 'adopt') draft = await mutateWritingDraft(store, draftId, input)
      store.learn(draftId, input.action === 'retry-learning')
      host.changed(thread)
      return c.json({ draft: withSource(thread, { ...draft, turn: ref.turn }), text: currentDraftVersion(draft).text })
    } catch (error) {
      return c.json({ message: message(error) }, status(error))
    }
  })
}
