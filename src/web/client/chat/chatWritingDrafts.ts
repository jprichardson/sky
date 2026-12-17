import { useCallback, useEffect, useRef, useState } from 'react'
import type { DraftVersion, WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import type { Node } from '../editor/wysiwyg/model.ts'
import { contextFor, renderExport, renderStatic } from '../editor/wysiwyg/render.ts'
import { serializeChildren } from '../editor/wysiwyg/serializer.ts'
import type { Run, Turn } from './chat.tsx'
import { chatLinkHref } from './chatLinks.ts'
import { legacySlackDraftMarkdown, parseChatMarkdown } from './chatMarkdown.ts'

export type DraftSnapshot = Pick<DraftVersion, 'text' | 'agentModel'>
export type DraftReplyPart = { html: string } | ({ draftId: string } & DraftSnapshot)

function draftMatchHtml(text: string): string {
  // A writer's subject line, underlined or plain, is often presented as bold text in the review quote.
  // Compare rendered markup, retaining the complete body, links, and literal code.
  return renderStatic(legacySlackDraftMarkdown(text) ?? text)
    .replace(/^<h([1-6])>([\s\S]*?)<\/h\1>/, '<p>$2</p>')
    .replace(/^<p><(strong|em)>((?:(?!<\/?\1>)[\s\S])*?)<\/\1><\/p>/, '<p>$2</p>')
}

/** Match writer-owned text, never infer that an arbitrary quote is a draft. */
export function splitWritingDrafts(source: string, drafts: WritingDraftView[]): DraftReplyPart[] | null {
  if (!drafts.length) return null
  const doc = parseChatMarkdown(source)
  const parts: DraftReplyPart[] = []
  let blocks: Node[] = []
  let matched = false
  const normalize = (value: string) => value.replaceAll('\r\n', '\n').trim()
  const candidates = drafts.flatMap(({ id, versions }) =>
    versions.map(({ text, agentModel }) => ({ draftId: id, text: normalize(text), agentModel })),
  )
  const flush = () => {
    if (blocks.length)
      parts.push({ html: renderExport(blocks, { ...contextFor(doc), resolveLink: chatLinkHref, rawAsText: true }) })
    blocks = []
  }
  for (const block of doc.blocks) {
    const text = block.type === 'blockquote' ? normalize(serializeChildren(block).join('\n')) : null
    let matches = text ? candidates.filter((entry) => entry.text === text) : []
    if (text && !matches.length) {
      const html = draftMatchHtml(text)
      matches = candidates.filter((entry) => draftMatchHtml(entry.text) === html)
    }
    const match = matches[0]
    if (match && matches.every((entry) => entry.draftId === match.draftId)) {
      flush()
      // Repeated wording can identify the draft without identifying a unique writer.
      const { draftId, agentModel } = match
      const sameWriter = matches.every(
        (entry) => entry.agentModel?.model === agentModel?.model && entry.agentModel?.effort === agentModel?.effort,
      )
      parts.push({ draftId, text: text!, ...(sameWriter && agentModel && { agentModel }) })
      matched = true
    } else blocks.push(block)
  }
  flush()
  return matched ? parts : null
}

/**
 * The main reply holding each draft's editor: the latest that shows the draft or changed it through
 * the writer, so the editor follows the conversation down even when that reply's quote is not
 * recognized. A reply still being written keeps none until it finishes.
 */
export function writingDraftReplies(
  drafts: WritingDraftView[],
  turns: readonly Pick<Turn, 'role' | 'content'>[],
  runs: readonly Pick<Run, 'tool' | 'at' | 'status' | 'output' | 'callId'>[],
  writing: boolean,
): Map<string, number> {
  const replies = new Map<string, number>(drafts.map((draft) => [draft.id, draft.turn * 2 - 1]))
  const finished = writing ? turns.length - 1 : Infinity
  // Main replies keep their wording; the latest appearance owns the live editor.
  for (let i = 0; i < Math.min(turns.length, finished); i++) {
    if (turns[i]!.role !== 'assistant') continue
    for (const part of splitWritingDrafts(turns[i]!.content, drafts) ?? []) {
      if ('draftId' in part) replies.set(part.draftId, i)
    }
  }
  for (const run of runs) {
    if (run.tool !== 'me_voice' || run.at >= finished) continue
    const id =
      run.status === 'success'
        ? (run.output as { draftId?: unknown } | undefined)?.draftId
        : run.callId && drafts.find((draft) => draft.failedEdit?.callId === run.callId)?.id
    if (typeof id !== 'string') continue
    const at = replies.get(id)
    if (at !== undefined && run.at > at) replies.set(id, run.at)
  }
  return replies
}

export async function writingDraftRequest(
  chatId: string,
  draftId: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<WritingDraftView> {
  const response = await fetch(`/chat/${encodeURIComponent(chatId)}/drafts/${draftId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const data = (await response.json()) as { draft: WritingDraftView; message?: string }
  if (!response.ok) throw new Error(data.message ?? 'Sky could not save this draft.')
  return data.draft
}

export function useWritingDrafts(chatId: string, refreshKey: string) {
  const [drafts, setDrafts] = useState<WritingDraftView[]>([])
  const [error, setError] = useState('')
  const generation = useRef(0)
  // A saved record takes the place of the unsaved frame it came from, whose id differs.
  const update = useCallback((draft: WritingDraftView, shownId = draft.id) => {
    generation.current++
    setDrafts((prior) => {
      const same = (item: WritingDraftView) => item.id === shownId || item.id === draft.id
      const at = prior.findIndex(same)
      if (at < 0) return [...prior, draft]
      return prior.flatMap((item, index) => (index === at ? [draft] : same(item) ? [] : [item]))
    })
  }, [])
  useEffect(() => {
    generation.current++
    setDrafts([])
    setError('')
  }, [chatId])
  useEffect(() => {
    if (!chatId) return
    let alive = true
    let pending = false
    const read = async () => {
      if (pending) return
      pending = true
      const at = generation.current
      try {
        const response = await fetch(`/chat/${encodeURIComponent(chatId)}/drafts`)
        if (response.status === 404) return
        const data = (await response.json()) as { drafts?: WritingDraftView[]; message?: string }
        if (!response.ok) throw new Error(data.message ?? 'Drafts could not be refreshed.')
        if (alive && at === generation.current) {
          setDrafts((prior) =>
            JSON.stringify(prior) === JSON.stringify(data.drafts ?? []) ? prior : (data.drafts ?? []),
          )
          setError('')
        }
      } catch (problem) {
        if (alive) setError((problem as Error).message)
      } finally {
        pending = false
      }
    }
    void read()
    const timer = setInterval(() => void read(), 2000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [chatId, refreshKey])
  return { drafts, update, error }
}

export { writingDraftDiffHtml } from '../writing/writingDraftDiff.ts'
