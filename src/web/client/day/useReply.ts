import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReplyCommand, ReplyView } from '#lib/needsResponse/replies.ts'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import type { DraftMutation } from '#lib/writingVoice/draftActions.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { readReply, ReplyError } from './replyApi.ts'

export function useReply(item: NeedsResponseItem, onSent: () => void) {
  const { id, version } = item
  const [view, setView] = useState<ReplyView>()
  const [busy, setBusy] = useState<ReplyCommand['action']>()
  const [problem, setProblem] = useState('')
  const [working, setWorking] = useState(false)
  const [approval, setApproval] = useState<ReplyView['approval']>()
  const [uncertain, setUncertain] = useState(false)
  const [reload, setReload] = useState(0)
  const active = useRef<AbortController | null>(null)
  const request = useCallback(
    (command: ReplyCommand, signal?: AbortSignal) => readReply<ReplyView>('/reply', { id, version, command }, signal),
    [id, version],
  )
  const process = useCallback(
    async (command: ReplyCommand) => {
      if (active.current) return
      const controller = new AbortController()
      active.current = controller
      setBusy(command.action)
      setProblem('')
      try {
        const response = await request(command, controller.signal)
        if (controller.signal.aborted) return
        if (response.approval) {
          setApproval(response.approval)
          return
        }
        if (response.sent) {
          onSent()
          return
        }
        setView(response)
        if (command.action === 'rewrite') setWorking(false)
        if (command.action === 'open' && !response.draft) {
          setBusy('compose')
          const draft = await request({ action: 'compose' }, controller.signal)
          if (!controller.signal.aborted) setView(draft)
        }
      } catch (error) {
        if (controller.signal.aborted) return
        setApproval(undefined)
        if (command.action === 'send' && (!(error instanceof ReplyError) || error.uncertain)) {
          setUncertain(true)
          setProblem(
            error instanceof ReplyError
              ? error.message
              : 'Delivery is unconfirmed. Check the original conversation before taking another action.',
          )
        } else {
          setProblem(
            error instanceof ReplyError
              ? error.message
              : 'Sky lost the connection. Check your connection and try again.',
          )
        }
      } finally {
        if (active.current === controller) {
          active.current = null
          setBusy(undefined)
        }
      }
    },
    [request, onSent],
  )
  useEffect(() => {
    void process({ action: 'open' })
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [process, reload])
  const draft = view?.draft
  const ref = draft ? { draftId: draft.id, revision: draft.revision } : undefined
  const mutate = async (change: unknown): Promise<WritingDraftView> => {
    if (!ref) throw new Error('Close and reopen this conversation to load its latest draft.')
    setBusy('change')
    try {
      const response = await request({
        action: 'change',
        ...ref,
        change: change as DraftMutation | { action: 'adopt' },
      })
      if (!response.draft) throw new Error('The draft is unavailable. Reopen this conversation.')
      return response.draft
    } finally {
      setBusy(undefined)
    }
  }
  const stop = () => {
    active.current?.abort()
    active.current = null
    setBusy(undefined)
  }
  return {
    view,
    busy,
    problem,
    working,
    setWorking,
    approval,
    uncertain,
    mutate,
    stop,
    reload: () => setReload((n) => n + 1),
    update: (next: WritingDraftView) => setView((previous) => previous && { ...previous, draft: next }),
    write: (text: string) => void process({ action: 'write', text }),
    rewrite: (instruction: string) => {
      if (ref) void process({ action: 'rewrite', ...ref, instruction })
    },
    review: () => {
      if (ref) void process({ action: 'review', ...ref })
    },
    dismiss: () => setApproval(undefined),
    choose: (index: number, personId: string) => {
      if (approval) void process({ action: 'mention', approvalId: approval.approvalId, index, personId })
    },
    send: () => {
      if (approval) void process({ action: 'send', approvalId: approval.approvalId })
    },
  }
}
