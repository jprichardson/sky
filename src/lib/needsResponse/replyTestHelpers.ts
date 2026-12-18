import * as path from 'node:path'
import { writeJson } from '#lib/jobs/files.ts'
import { SendPermissions, SendError } from '#lib/messaging/permissions.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { currentDraftVersion } from '#lib/writingVoice/draftTypes.ts'
import { voiceFixture } from '#lib/writingVoice/testHelpers.ts'
import { Instant, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createReplyService } from './replies.ts'
import type { Category } from './replyPlan.ts'
import { createNeedsResponseHost } from './store.ts'
import type { StoredNeedsResponseEntry as Entry } from './types.ts'

export const replyDay = new PlainDate('2031-03-19')
const proposal = 'Ask for both questions by email.'
export const proposed = 'Could you send both questions here? I can take a look over email.'
export const revised = 'What are the two questions?'
const account = 'owner@example.com'
export function sampleRequest(id = 'abc12', sender = 'Jane Doe'): Entry {
  const body = 'I have two questions about the launch brief. Can we talk this afternoon?'
  const time = replyDay.ymd + ' 10:04'
  return {
    id: 'Email:' + account + ':' + id,
    version: 'fa' + id,
    source: 'Gmail',
    medium: 'Email',
    kind: 'inbox',
    senderName: sender,
    senderEmail: sender.split(' ')[0].toLowerCase() + '@example.com',
    contextLabel: 'Launch brief',
    summary: body,
    receivedAt: replyDay.ymd + 'T10:04:00Z',
    receivedLocal: time,
    ownerParticipated: true,
    target: {
      medium: 'Email',
      account,
      thread: id,
      link: 'https://mail.google.com/mail/?authuser=owner%40example.com#all/' + id,
    },
    context: {
      prior: '',
      messageId: 'fa' + id,
      latestId: 'fa' + id,
      messages: [{ from: sender, time, body, requested: true }],
    },
  }
}

export async function replyFixture(transport?: SecretsProvider) {
  const generated: string[] = []
  const sent: string[] = []
  const plans: string[] = []
  const controls = {
    fresh: true,
    verify: true,
    category: 'clarify' as Category | 'review',
    now: '10:24',
    uncertain: false,
    fail: false,
    otherRecipient: false,
    outputs: [] as string[],
  }
  const fixture = await voiceFixture({
    question: async (edit) => ({
      before: edit.original,
      after: edit.revised,
      question: 'Why did you change how you asked for the questions?',
      options: ['I prefer shorter replies.', 'I want to review them in writing.'],
    }),
    draft: async (input) => {
      generated.push(input.meaning)
      if (controls.fail) throw new Error('Writer unavailable.')
      return {
        draft: controls.outputs.shift() ?? (input.meaning === proposal ? proposed : revised),
        agentModel: { model: 'Mock writer' },
      }
    },
  })
  const { root, drafts } = fixture
  const permissions = new SendPermissions(root)
  const now = () => Instant.from(replyDay.ymd + 'T' + controls.now + ':00Z')
  const stateDir = path.join(root, 'responses')
  const seed = async (...items: Entry[]) =>
    writeJson(
      path.join(stateDir, 'state.json'),
      { version: 1, lastScanAt: now().toString(), items: Object.fromEntries(items.map((i) => [i.id, i])) },
      2,
    )
  const first = sampleRequest(),
    second = sampleRequest('cba34', 'Alex Chen')
  await seed(first, second)
  const reopen = () =>
    createNeedsResponseHost({
      markdownBaseDir: root,
      timeDir: path.join(root, 'time'),
      stateDir,
      getOwnerNames: async () => ['Sample Owner'],
      getSenderLookup: () => ({}),
      getTimezone: () => 'UTC',
      today: () => replyDay,
      now,
      createReplies: (queue) =>
        createReplyService(queue, {
          directory: path.join(root, 'local'),
          store: drafts,
          permissions,
          secrets: transport ?? new TestSecretsProvider(),
          plan: async (_item, _signal, mode) => {
            plans.push(mode ?? 'review')
            return {
              take: 'Ask for the two questions in writing so you can keep the afternoon open.',
              reason: 'The original message does not include either question.',
              meaning: proposal,
              category: controls.category,
              waitingFor: 'Waiting for the two questions',
            }
          },
          verify: async () => controls.verify,
          fresh: async () => controls.fresh,
          prepare: transport
            ? undefined
            : async (host, entry, id, revision) => {
                if (entry.target?.medium !== 'Email') throw new Error('Expected a sample email.')
                const draft = (await host.find(id))!
                const text = currentDraftVersion(draft).text
                let saved = id
                return {
                  review: {
                    provider: 'gmail',
                    account,
                    to: controls.otherRecipient ? 'other@example.com' : entry.senderEmail!,
                    text,
                    subject: 'Re: Launch brief',
                    replyTo: { threadId: entry.target.thread, messageId: entry.context!.messageId },
                  },
                  draftId: () => saved,
                  send: async () => {
                    if (draft.unsaved) {
                      const record = await host.store.adopt(draft)
                      saved = record.id
                      await host.link(saved, 1)
                    }
                    await drafts.require(saved, revision)
                    if (controls.uncertain) throw new SendError('Check Gmail before resending.', true)
                    sent.push(text)
                    return { url: 'https://mail.google.com/mail/?authuser=owner%40example.com#all/abc12' }
                  },
                }
              },
        }),
    })
  const host = reopen()
  return {
    host,
    root,
    plans,
    permissions,
    learning: fixture.learning,
    reopen,
    seed,
    controls,
    first,
    second,
    generated,
    sent,
    dispose: fixture.dispose,
    service: host.replies!,
  }
}
