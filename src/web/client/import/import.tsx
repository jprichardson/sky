import './import.css'
import {
  ActionIcon,
  Autocomplete,
  Button,
  Checkbox,
  Drawer,
  Modal,
  Popover,
  Select,
  TagsInput,
  Textarea,
  TextInput,
} from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import {
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  TRANSCRIPTION_MODELS,
  transcriptionUploadLimit,
  type TranscriptionSettings,
} from '#commands/all/audio/transcript/lib/models.ts'
import type { AudioConversation } from '#commands/all/message/_lib/savedAudioConversation.ts'
import {
  documentTitle,
  documentWorkWhen,
  isAttachmentNote,
  isNoteDocument,
  NOTE_DOCUMENT_EXTENSIONS,
  NOTE_IMAGE_EXTENSIONS,
  workDurationLabel,
} from '#commands/all/notes/lib/documentInput.ts'
import type { PlaceAnswer, PlaceItem, PlacePrompt } from '#commands/lib/prompt/Prompter.ts'
import { inspectAudioBlob } from '#lib/media/audioHeader.ts'
import { VIDEO_EXTENSIONS } from '#lib/media/video.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import { groupVideoFiles } from '#shared/models/Video/importFiles.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import {
  dayLabel,
  normalizeClock,
  type PlaceWhen,
  placeLabel,
  placeWhere,
  restOfWeek,
  shortDate,
  weekdayName,
} from '#universal/dates/whenLabel/mod.ts'
import { canTrashSourceFile, copiesToDayAttachments } from '../../../service/handler/import/copiesAttachment.ts'
import type { LocatedSourceFile, SourceTrashState } from '../../../service/handler/import/sourceFiles.ts'
import { dayFileHref, sizeLabel } from '../attachments/files.tsx'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { joinFrontmatter, splitFrontmatter } from '../frontmatter/model.ts'
import { DocumentRail } from '../frontmatter/Rail.tsx'
import { useCompletions } from '../frontmatter/rows.tsx'
import { useFrontmatter } from '../frontmatter/useFrontmatter.ts'
import { expectJournalTabs, openCompletedJournals, openJournalTabs } from '../journal/journalImportTabs.ts'
import { JournalTypesReview } from '../journal/journalTypes.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { LinksInput } from '../links/links.tsx'
import { ActionItemEditor } from './ActionItemEditor.tsx'
import { DocumentSummaryDialog } from './documentImport.tsx'
import { SourceTrashNotice } from './SourceTrashNotice.tsx'
import { SourceTrashOption } from './SourceTrashOption.tsx'

/**
 * Meeting from a file. A transcript, a recording, a screenshot, a video's
 * .srt, or text dragged out of another app, dropped on the day becomes an
 * import: the dialog says what sky read in it and settles what it is and
 * when; the Running block shows it working; its own page shows the work as
 * it happens and the questions it stops to ask.
 */

// -----------------------------------------------------------------------------
// What the service says
// -----------------------------------------------------------------------------

export type ImportKind = 'meeting' | 'journal' | 'note' | 'message' | 'event' | 'video'
export type ImportState = 'new' | 'running' | 'needs-you' | 'done' | 'failed' | 'cancelled'

export interface ImportJob {
  id: string
  file: {
    name: string
    size: number
    lastModified: number | null
    opening?: string
    originalName?: string
    source?: LocatedSourceFile
    ambiguousSources?: LocatedSourceFile[]
  }
  files?: ImportJob['file'][]
  readback: {
    /** `selection` is text dragged onto the day */
    source: 'transcript' | 'srt' | 'text' | 'audio' | 'video' | 'imessage-audio' | 'image' | 'selection' | 'document'
    kinds: ImportKind[]
    summary: string
    detail: string | null
    durationMinutes: number | null
    speakers: string[]
    refusal: string | null
    /** When the phone began recording, as it wrote down; absent when it didn't */
    recordedAt?: string
  }
  listen: { kind: ImportKind; opening: string; guess: string; category?: 'Professional' | 'Personal' } | null
  calendar: {
    title: string
    start: string
    end: string | null
    who: string[]
    relation: 'matches' | 'just-after'
  } | null
  suggestedWhen: string
  captureWhen?: string
  day?: string
  links?: string[]
  linkError?: string | null
  /** What an earlier run of the same file left to pick up, when there is one */
  resume: { step: string; started: string } | null
  fields: {
    kind: ImportKind
    when: string
    whenStated?: boolean
    dayStated?: boolean
    calendarDurationMinutes?: number
    category: 'Professional' | 'Personal'
    categoryStated?: boolean
    journalType: string | null
    summary?: string
    body?: string
    tags?: string
    audioSpeakers?: Record<string, string>
    to?: string
    appendTo?: string
    videoUrl?: string
    acceptAllReviews?: boolean
    trashSource?: boolean
    trashSourcePaths?: Record<string, string>
  } | null
  state: ImportState
  /** The steps the command announced, in the words a person reads */
  plan: PlanStep[] | null
  stage: Stage | null
  tick: Tick | null
  line: string | null
  title: string
  result: { file: string; files?: string[] } | null
  audioAdded?: number
  canUndo?: boolean
  undone?: boolean
  sourceTrash?: SourceTrashState
  error: string | null
  created: string
  when: string
}

export interface ImportOptions {
  journalTypes: string[]
}

interface PlanStep {
  id: string
  label: string
}

interface Stage {
  id: string
  label: string
  detail: string | null
}

interface Tick {
  done: number
  total: number | null
  unit: string | null
}

interface PromptOption {
  value: string
  label: string
  hint?: string
}

interface FormItem {
  id: string
  label: string
  problem: string
  contexts: string[]
  occurrences: number
  suggestion?: string
  alternatives: string[]
}

type FormAnswer = { action: 'accept'; value: string } | { action: 'custom'; value: string } | { action: 'skip' }

type PromptOnWire = { id: string } & (
  | { kind: 'text'; prompt: { message: string; placeholder?: string; hint?: string[]; initial?: string } }
  | { kind: 'confirm'; prompt: { message: string; initial?: boolean } }
  | { kind: 'select'; prompt: { message: string; options: PromptOption[]; initial?: string } }
  | { kind: 'multiselect'; prompt: { message: string; options: PromptOption[]; initial?: string[] } }
  | {
      kind: 'multiselect-at'
      prompt: { message: string; options: PromptOption[]; initial?: string[]; when: string; whenNote: string }
    }
  | { kind: 'place'; prompt: PlacePrompt }
  | { kind: 'form'; prompt: { title: string; intro?: string; items: FormItem[] } }
)

type ImportEvent = { seq: number } & (
  | { type: 'links'; links: string[]; error: string | null }
  | { type: 'source-trash'; sourceTrash: SourceTrashState }
  | { type: 'listen'; listen: NonNullable<ImportJob['listen']> }
  | { type: 'opening'; file: string; opening: string }
  | { type: 'calendar'; calendar: NonNullable<ImportJob['calendar']> }
  | { type: 'plan'; steps: PlanStep[] }
  | { type: 'stage'; stage: Stage }
  | { type: 'tick'; tick: Tick }
  | { type: 'line'; text: string; level: 'log' | 'error' }
  | { type: 'text'; text: string }
  | { type: 'prompt'; prompt: PromptOnWire }
  | { type: 'answered'; id: string; answer?: unknown }
  | {
      type: 'state'
      state: ImportState
      line: string | null
      result: { file: string; files?: string[] } | null
      error: string | null
      audioAdded?: number
      canUndo?: boolean
      undone?: boolean
      sourceTrash?: SourceTrashState
    }
)

const SETTLED: ReadonlySet<ImportState> = new Set(['done', 'failed', 'cancelled'])

export const KIND_LABEL: Record<ImportKind, string> = {
  meeting: 'Meeting',
  journal: 'Journal',
  note: 'Note',
  message: 'Message',
  event: 'Event',
  video: 'Video',
}

/** What a row says a running import is doing, by the command inside. */
// -----------------------------------------------------------------------------
// Talking to the service
// -----------------------------------------------------------------------------

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = (await r.json().catch(() => ({}))) as T & { message?: string }
  if (!r.ok) throw new Error(data.message ?? `${r.status}`)
  return data
}

/** The rows for Running and the sidebar, re-read every few seconds like the threads. */
export function useImports() {
  const [imports, setImports] = useState<ImportJob[]>([])
  const version = useRef(0)
  const started = useCallback((job: ImportJob) => {
    // A response already in flight must not erase the import that just started.
    version.current++
    setImports((previous) => [job, ...previous.filter((item) => item.id !== job.id)])
  }, [])
  useEffect(() => {
    let alive = true
    const read = () => {
      const request = ++version.current
      void fetch('/import')
        .then((r) => (r.ok ? r.json() : { imports: [] }))
        .then((body) => {
          if (alive && request === version.current) setImports((body as { imports: ImportJob[] }).imports)
        })
        .catch(() => {})
    }
    void read()
    const timer = setInterval(read, 2500)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])
  useEffect(() => {
    for (const job of imports) openCompletedJournals(job)
  }, [imports])
  return { imports, started }
}

/** The upload, with its bytes as progress — the one bar whose math is real. A dragged text goes up as `text`. */
export function uploadImport(
  files: File[],
  onProgress: (fraction: number) => void,
  text?: string,
  day?: string,
  existing?: boolean,
): Promise<{ job: ImportJob; options: ImportOptions } | { existing: ImportJob }> {
  return new Promise((resolve, reject) => {
    const form = new FormData()
    for (const file of files) {
      form.append('file', file, file.name)
      form.append('lastModified', String(file.lastModified))
    }
    if (text !== undefined) form.append('text', text)
    if (day) form.append('day', day)
    if (existing) form.append('existing', '1')
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/import')
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total)
    }
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText) as {
          job?: ImportJob
          options?: ImportOptions
          existing?: ImportJob
          message?: string
        }
        const ok = xhr.status >= 200 && xhr.status < 300
        // The file is importing already: nothing was staged, and the import that has it comes back instead.
        if (ok && body.existing) resolve({ existing: body.existing })
        else if (ok && body.job && body.options) resolve({ job: body.job, options: body.options })
        else reject(new Error(body.message ?? `Upload failed (${xhr.status})`))
      } catch {
        reject(new Error('Upload failed'))
      }
    }
    xhr.onerror = () => reject(new Error('Upload failed'))
    xhr.send(form)
  })
}

interface ImportFeed {
  job: ImportJob | null
  options: ImportOptions | null
  events: ImportEvent[]
  /** The snapshot could not be read — no such import */
  missing: boolean
  refresh: () => void
}

/** One import: its snapshot, and everything it says, live. */
export function useImportFeed(id: string | null): ImportFeed {
  const [job, setJob] = useState<ImportJob | null>(null)
  const [options, setOptions] = useState<ImportOptions | null>(null)
  const [events, setEvents] = useState<ImportEvent[]>([])
  const [missing, setMissing] = useState(false)
  const [generation, setGeneration] = useState(0)
  const refresh = useCallback(() => setGeneration((g) => g + 1), [])

  useEffect(() => {
    if (!id) return
    let alive = true
    let source: EventSource | null = null
    let settledSnapshot = false
    setJob(null)
    setEvents([])
    setMissing(false)
    fetch(`/import/${id}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body) => {
        if (!alive) return
        const b = body as { job: ImportJob; options: ImportOptions }
        settledSnapshot = SETTLED.has(b.job.state)
        setJob(b.job)
        setOptions(b.options)
        subscribe()
      })
      .catch(() => alive && setMissing(true))

    // The stream replays from the start on every connection; seq keeps it one list.
    const seen = new Set<number>()
    const onEvent = (raw: MessageEvent) => {
      if (!alive) return
      const event = JSON.parse(raw.data as string) as ImportEvent
      if (seen.has(event.seq)) return
      seen.add(event.seq)
      setEvents((prev) => (prev.some((e) => e.seq === event.seq) ? prev : [...prev, event]))
      // A reopened completed job can include a later Undo. Replaying its earlier
      // completion must not replace the current snapshot with the pre-Undo state.
      if (settledSnapshot) {
        if (event.type === 'state' && SETTLED.has(event.state)) source?.close()
        return
      }
      if (event.type === 'state') {
        setJob((prev) =>
          prev
            ? {
                ...prev,
                state: event.state,
                line: event.line,
                result: event.result,
                error: event.error,
                ...(prev.fields?.appendTo
                  ? { audioAdded: event.audioAdded, canUndo: event.canUndo, undone: event.undone }
                  : {}),
                ...(event.sourceTrash ? { sourceTrash: event.sourceTrash } : {}),
              }
            : prev,
        )
        if (SETTLED.has(event.state)) source?.close()
      } else if (event.type === 'links') {
        setJob((prev) => (prev ? { ...prev, links: event.links, linkError: event.error } : prev))
      } else if (event.type === 'source-trash') {
        setJob((prev) => (prev ? { ...prev, sourceTrash: event.sourceTrash } : prev))
      } else if (event.type === 'listen') {
        setJob((prev) => (prev ? { ...prev, listen: event.listen } : prev))
      } else if (event.type === 'opening') {
        setJob((prev) => {
          if (!prev) return prev
          const heard = (file: ImportJob['file']) =>
            file.name === event.file ? { ...file, opening: event.opening } : file
          return { ...prev, file: heard(prev.file), files: prev.files?.map(heard) }
        })
      } else if (event.type === 'calendar') {
        setJob((prev) => (prev ? { ...prev, calendar: event.calendar } : prev))
      } else if (event.type === 'plan') {
        setJob((prev) => (prev ? { ...prev, plan: event.steps } : prev))
      } else if (event.type === 'stage') {
        setJob((prev) => (prev ? { ...prev, stage: event.stage, tick: null } : prev))
      } else if (event.type === 'tick') {
        setJob((prev) => (prev ? { ...prev, tick: event.tick } : prev))
      }
    }
    const subscribe = () => {
      // Install the snapshot before replay: a fast completion must not be lost while job is still null.
      source = new EventSource(`/import/${id}/events`)
      for (const type of [
        'links',
        'source-trash',
        'listen',
        'opening',
        'calendar',
        'plan',
        'stage',
        'tick',
        'line',
        'text',
        'prompt',
        'answered',
        'state',
      ]) {
        source.addEventListener(type, onEvent as EventListener)
      }
    }
    return () => {
      alive = false
      source?.close()
    }
  }, [id, generation])

  useEffect(() => {
    if (job) openCompletedJournals(job)
  }, [job])
  return { job, options, events, missing, refresh }
}

// -----------------------------------------------------------------------------
// The drop and the picker
// -----------------------------------------------------------------------------

const RECORDING_EXTS = ['.m4a', '.mp3', '.wav', '.aac', '.ogg', '.flac', '.webm', '.mp4', '.caf']
export const AUDIO_IMPORT_ACCEPT = [...RECORDING_EXTS, 'audio/*'].join(',')
const IMAGE_EXTS = NOTE_IMAGE_EXTENSIONS
/** Smaller recordings fit either provider; larger ones need the current saved choice. */
const TRANSCRIBE_CAP = TRANSCRIPTION_MODELS[0].maxUploadMb * 1024 * 1024
/** The vision model takes 10 MB of base64 per image: this much file. The read-back's cap, and its sentence. */
const IMAGE_CAP = 7.5 * 1024 * 1024

export function acceptsImports(): string {
  return [
    '.vtt',
    '.srt',
    '.txt',
    ...NOTE_DOCUMENT_EXTENSIONS,
    ...RECORDING_EXTS,
    ...VIDEO_EXTENSIONS,
    ...IMAGE_EXTS,
    'audio/*',
    'video/*',
    'image/*',
  ].join(',')
}

/** A recording or a screenshot over its cap is refused before its bytes go up, in the read-back's words. */
async function refusedBeforeUpload(file: File, audioCap: number): Promise<string | null> {
  const dot = file.name.lastIndexOf('.')
  const ext = dot > 0 ? file.name.slice(dot).toLowerCase() : ''
  const mb = (file.size / 1024 / 1024).toFixed(0)
  const container = await inspectAudioBlob(file).catch(() => null)
  // The server probes video candidates; only their extracted audio goes to the transcriber.
  const video =
    container !== 'caf' && (VIDEO_EXTENSIONS.some((video) => video === ext) || file.type.startsWith('video/'))
  const recording = Boolean(container) || RECORDING_EXTS.includes(ext) || file.type.startsWith('audio/')
  if (!video && recording && file.size > audioCap) {
    return `The recording is ${mb} MB, over the ${audioCap / 1024 / 1024} MB limit. Trim it, or record shorter parts.`
  }
  const image = !container && (IMAGE_EXTS.includes(ext) || file.type.startsWith('image/'))
  if (image && file.size > IMAGE_CAP) {
    return `The image is ${mb} MB, over the 7.5 MB limit. Crop it, or save it as a JPEG.`
  }
  return null
}

async function audioUploadCap(files: File[]): Promise<number> {
  const containers = await Promise.all(files.map((file) => inspectAudioBlob(file).catch(() => null)))
  if (
    !files.some(
      (file, index) =>
        file.size > TRANSCRIBE_CAP &&
        (Boolean(containers[index]) ||
          file.type.startsWith('audio/') ||
          RECORDING_EXTS.some((ext) => file.name.toLowerCase().endsWith(ext))),
    )
  )
    return TRANSCRIBE_CAP
  try {
    const response = await fetch('/settings/_api/settings')
    if (response.ok) {
      const { transcription } = (await response.json()) as { transcription?: TranscriptionSettings }
      if (transcription) return transcriptionUploadLimit(transcription.value)
    }
  } catch {
    // The server's read-back still checks the current limit if settings cannot be read here.
  }
  return Infinity
}

/** What a drag holds that a drop here can take: files, or text dragged out of another app. */
export type Dragged = 'files' | 'text'

/**
 * Files go to the nearest drop target: page, Meetings section, individual
 * meeting, or Files pad. Text is taken only where `onText` is given — the
 * page — and never from a drag that began on the page itself, a link, or
 * over a field that takes the text as typing.
 */
export function useFileDrop(enabled: boolean, onFiles: (files: File[]) => void, onText?: (text: string) => void) {
  const [dragging, setDragging] = useState<Dragged | false>(false)
  const depth = useRef(0)
  const within = useRef(false)
  const takesText = Boolean(onText)
  useEffect(() => {
    if (!takesText) return
    const start = () => {
      within.current = true
    }
    const end = () => {
      within.current = false
    }
    window.addEventListener('dragstart', start)
    window.addEventListener('dragend', end)
    window.addEventListener('drop', end)
    // A drag's source re-rendered away never says it ended; the mouse moving again does — no mouse
    // events arrive while any drag is under way.
    window.addEventListener('mousemove', end)
    return () => {
      window.removeEventListener('dragstart', start)
      window.removeEventListener('dragend', end)
      window.removeEventListener('drop', end)
      window.removeEventListener('mousemove', end)
    }
  }, [takesText])
  const held = (event: DragEvent): Dragged | null => {
    const types = Array.from(event.dataTransfer?.types ?? [])
    if (types.includes('Files')) return 'files'
    // A dragged link or image carries its URL; a selection does not.
    if (takesText && !within.current && types.includes('text/plain') && !types.includes('text/uri-list')) return 'text'
    return null
  }
  const ownsDrop = (event: DragEvent, what: Dragged) => {
    const target = event.target instanceof Element ? event.target : null
    if (what === 'text')
      return !target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    const owner =
      target?.closest('[data-drop-pad], [data-meeting-drop], [data-meetings-drop], [data-conversation-drop]') ?? null
    return !owner || owner === event.currentTarget
  }
  const onDragEnter = (event: DragEvent) => {
    const what = held(event)
    if (!enabled || !what) return
    depth.current += 1
    const owns = ownsDrop(event, what)
    // Text over a field is the field's to take, so the browser keeps it.
    if (what === 'files' || owns) event.preventDefault()
    setDragging(owns ? what : false)
  }
  const onDragOver = (event: DragEvent) => {
    const what = held(event)
    if (!enabled || !what) return
    const owns = ownsDrop(event, what)
    if (what === 'files' || owns) event.preventDefault()
    setDragging(owns ? what : false)
    if (owns) event.dataTransfer.dropEffect = 'copy'
  }
  const onDragLeave = (event: DragEvent) => {
    if (!enabled || !held(event)) return
    depth.current = Math.max(0, depth.current - 1)
    if (depth.current === 0) setDragging(false)
  }
  const onDrop = (event: DragEvent) => {
    const what = held(event)
    if (!enabled || !what) return
    depth.current = 0
    setDragging(false)
    const owns = ownsDrop(event, what)
    if (what === 'text') {
      if (!owns) return
      event.preventDefault()
      const text = event.dataTransfer.getData('text/plain')
      if (text.trim()) onText?.(text)
      return
    }
    event.preventDefault()
    if (!owns) return
    const list = event.dataTransfer?.files
    const files: File[] = list ? Array.from(list) : []
    if (files.length > 0) onFiles(files)
  }
  return { dragging: enabled && dragging, handlers: { onDragEnter, onDragOver, onDragLeave, onDrop } }
}

export function DropOverlay({ what = 'files' }: { what?: Dragged }) {
  return (
    <div className="sky-drop" aria-hidden="true">
      <div className="sky-drop-inner">
        <div className="sky-drop-icon">
          <svg width="46" height="46" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 16V5M12 5L7.5 9.5M12 5l4.5 4.5"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M4 15v2.5A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5V15"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
        </div>
        <div className="sky-drop-title">{what === 'text' ? 'Drop the text on the day' : 'Drop it on the day'}</div>
        <div className="sky-drop-sub">
          {what === 'text' ? (
            'Sky asks what it is — a conversation or a meeting — then files it.'
          ) : (
            <>
              Capture and summarize a document, or import a video, transcript, voice memo, or conversation. To keep a
              file with the day as it is, drop it on the File attachments pad.
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// -----------------------------------------------------------------------------
// The confirm: upload, read-back, what and when, Start
// -----------------------------------------------------------------------------

/** A calendar slot, or just the day chosen by dropping on the Meetings section. */
export type MeetingImport =
  | { title: string; when: string; durationMinutes?: number; day?: never }
  | { day: string; title?: never; when?: never; durationMinutes?: never }

interface QueuedImport {
  files: File[]
  /** Text dragged onto the day, in place of files */
  text?: string
  meeting: MeetingImport | null
  day?: string
  conversation?: string
  /** True when the file came from the day's own Files page rather than a local drop. */
  existing?: boolean
  /** One file selection's review choice; separate drops never inherit it. */
  reviewChoice?: { current: boolean }
}

interface Pending extends QueuedImport {
  key: string
  fraction: number
  job: ImportJob | null
  options: ImportOptions | null
  error: string | null
}

/**
 * Each drop's images stay together as one message or note; CAF audio turns form one conversation. Other files
 * are uploaded and confirmed one at a time, then the next import comes up.
 */
export function useImportQueue(
  onStarted: (job: ImportJob) => void,
  day: string | undefined,
  /** A file dropped while its import runs or waits on the person: that import, opened in place of a second */
  onExisting: (job: ImportJob) => void,
) {
  const [queue, setQueue] = useState<QueuedImport[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [again, setAgain] = useState<ImportJob | null>(null)
  const incoming = useRef(Promise.resolve())
  const pendingKey = useRef<string | null>(null)
  useEffect(
    () => () => {
      pendingKey.current = null
    },
    [],
  )

  /** Every file dropped on the day is an import; the Files pad keeps files on its own. */
  const take = (
    files: File[],
    meeting: MeetingImport | null = null,
    filingDay = day,
    conversation?: string,
    existing = false,
  ) => {
    const reviewChoice = { current: false }
    const inspection = Promise.all(files.map((file) => inspectAudioBlob(file).catch(() => null)))
    // Preserve the order of separate drops even if their header reads finish out of order.
    incoming.current = incoming.current.then(async () => {
      const containers = await inspection
      const audioTurns = files.filter((_, index) => containers[index] === 'caf')
      const screenshots = files.filter(
        (file, index) => !containers[index] && IMAGE_EXTS.some((ext) => file.name.toLowerCase().endsWith(ext)),
      )
      const imports: QueuedImport[] = []
      const videoGroups = groupVideoFiles(
        files.filter((file) => !screenshots.includes(file) && !audioTurns.includes(file)),
      )
      for (const file of files) {
        if (screenshots.includes(file)) {
          if (file === screenshots[0]) imports.push({ files: screenshots, meeting: null, day: filingDay, existing })
          continue
        }
        if (audioTurns.includes(file)) {
          if (file === audioTurns[0])
            imports.push({ files: audioTurns, meeting: null, day: filingDay, conversation, existing })
          continue
        }
        const group = videoGroups.find((group) => group.includes(file)) ?? [file]
        if (file !== files.find((candidate) => group.includes(candidate))) continue
        imports.push({
          files: group,
          day: filingDay,
          existing,
          meeting:
            ['.vtt', '.txt', ...RECORDING_EXTS].some((ext) => file.name.toLowerCase().endsWith(ext)) ||
            file.type.startsWith('audio/')
              ? meeting
              : null,
        })
      }
      for (const queued of imports) queued.reviewChoice = reviewChoice
      setQueue((q) => [...q, ...imports])
    })
  }

  /** Text dragged onto the day is an import too: the dialog asks what it is. */
  const takeText = (text: string) => setQueue((q) => [...q, { files: [], text, meeting: null }])

  useEffect(() => {
    if (pending || again || queue.length === 0) return
    const [{ files, text, meeting, day, conversation, existing, reviewChoice }, ...rest] = queue
    setQueue(rest)
    const key = crypto.randomUUID()
    pendingKey.current = key
    setPending({
      key,
      files,
      text,
      meeting,
      day,
      conversation,
      existing,
      reviewChoice,
      fraction: 0,
      job: null,
      options: null,
      error: null,
    })
    const patch = (change: (p: Pending) => Pending) => setPending((p) => (p && p.key === key ? change(p) : p))
    void audioUploadCap(files)
      .then(async (audioCap) => {
        if (pendingKey.current !== key) return
        for (const file of files) {
          const reason = await refusedBeforeUpload(file, audioCap)
          if (reason) {
            patch((p) => ({ ...p, error: files.length > 1 ? `${file.name}: ${reason}` : reason }))
            return
          }
        }
        const uploaded = await uploadImport(
          files,
          (fraction) => patch((p) => ({ ...p, fraction })),
          text,
          day,
          existing,
        )
        if ('existing' in uploaded) {
          if (pendingKey.current !== key) return
          pendingKey.current = null
          setPending(null)
          onExisting(uploaded.existing)
          return
        }
        patch((p) => ({ ...p, fraction: 1, job: uploaded.job, options: uploaded.options }))
      })
      .catch((err: Error) => patch((p) => ({ ...p, error: err.message })))
  }, [queue, pending, again])

  const close = () => {
    pendingKey.current = null
    setPending(null)
    setAgain(null)
  }

  return {
    take,
    takeConversation: (files: File[], conversation: string, filingDay = day) =>
      take(files, null, filingDay, conversation),
    takeExisting: async (ymd: string, relative: string, name: string) => {
      const response = await fetch(dayFileHref(ymd, relative))
      if (!response.ok) throw new Error('The attachment could not be opened.')
      take([new File([await response.blob()], name)], null, ymd, undefined, true)
    },
    takeText,
    pending,
    again,
    /** Bring a failed import back to the dialog */
    startAgain: (job: ImportJob) => setAgain(job),
    onStarted: (job: ImportJob) => {
      if (isAttachmentNote(job.readback.source, job.fields?.kind)) {
        if (again) setAgain(job)
        else setPending((current) => (current ? { ...current, job } : current))
      } else close()
      onStarted(job)
    },
    onDismiss: close,
  }
}

type Fields = {
  kind: ImportKind
  when: string
  category: 'Professional' | 'Personal'
  /** Start over rather than pick up an earlier run of the file */
  fresh: boolean
  summary: string
  body: string
  tags: string[]
  acceptAllReviews: boolean
  trashSource: boolean
  trashSourcePaths: Record<string, string>
}

function Pills<T extends string>({
  label,
  options,
  value,
  onChange,
  inline = true,
  disabled = false,
}: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (next: T) => void
  inline?: boolean
  disabled?: boolean
}) {
  const pills = (
    <div className="sky-pills">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="sky-pill"
          data-on={o.value === value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
  return inline ? (
    <div className="sky-choice-inline">
      <span className="sky-choice-label">{label}</span>
      {pills}
    </div>
  ) : (
    <div className="sky-choice">
      <span className="sky-choice-label">{label}</span>
      {pills}
    </div>
  )
}

/** Under When: where the proposal came from and what wins, or that the person's own wins. */
function whenNote(
  source: ImportJob['readback']['source'],
  proposed: boolean,
  label: string,
  count: number,
  recorded: boolean,
): string {
  switch (source) {
    case 'audio':
      return proposed
        ? `when the memo was recorded · ${label} · a time you say in it wins`
        : 'yours · wins over what the memo says'
    case 'video':
      if (!proposed) return 'yours · used for these journals'
      // Without the phone's own date, the file's clock may be when the video was copied, not recorded.
      return recorded
        ? `when the video was recorded · ${label} · edit if needed`
        : `from the file's time · ${label} · edit if needed`
    case 'imessage-audio':
      return proposed
        ? `from the first audio file's saved time · ${label} · edit if needed`
        : 'yours · used for this conversation'
    case 'image':
      return proposed
        ? `when the ${count > 1 ? 'first screenshot' : 'screenshot'} was taken · ${label} · a time ${count > 1 ? 'they show' : 'it shows'} wins`
        : `yours · wins over what the ${count > 1 ? 'screenshots show' : 'screenshot shows'}`
    case 'selection':
      return proposed
        ? `when you dropped it · ${label} · a time it shows wins`
        : 'yours · wins over what the text shows'
    default:
      return proposed
        ? `from the file's time and length · ${label} · a time it states wins`
        : 'yours · wins over what the transcript states'
  }
}

/** `2026-09-01 09:31` reads as `Today 9:31` on today, else the date and time. */
function whenLabel(when: string, todayYmd: string | null): string {
  const [ymd, hhmm] = when.split(' ')
  const time = (hhmm ?? '').replace(/^0/, '')
  if (ymd === todayYmd) return `Today ${time}`
  return `${ymd} ${time}`
}

function nextLine(kind: ImportKind, source: ImportJob['readback']['source'], count: number): string {
  if (source === 'document')
    return 'Sky will save your note and attachment, summarize the document, and add tags. You can keep working while it runs.'
  if (source === 'imessage-audio')
    return 'Sky transcribes the audio, checks unsure names with you, and saves one iMessage Audio conversation with short paragraphs.'
  if (source === 'image') {
    if (kind === 'note')
      return `Sky saves your note and ${count > 1 ? 'images' : 'image'}, then reads the text, preserving its wording and structure. You can keep working while it reads.`
    if (count > 1)
      return `Sky reads all ${count} screenshots as one conversation, checks what it read with you, and files one message under the day.`
    return 'Sky reads the conversation off the screenshot, checks what it read with you, and files it as a message under the day.'
  }
  if (kind === 'message' && (source === 'text' || source === 'selection')) {
    return 'Sky reads the conversation out of the text, checks what it read with you, and files it as a message under the day.'
  }
  const heard =
    source === 'audio' || source === 'video'
      ? 'Sky transcribes it, checks unsure names with you'
      : 'Sky cleans the transcript, checks unsure names with you'
  switch (kind) {
    case 'meeting':
      return `${heard}, writes the meeting up, and files it under the day with its action items.`
    case 'journal':
      return `${heard}, then suggests journal types for you to choose. Each entry is named and saved with the original ${source === 'transcript' ? 'transcript' : 'recording'}.`
    case 'note':
      return `${heard}, and files it as a note under the day, transcript and all.`
    case 'message':
      return `${heard}, and files it as a message under the day.`
    case 'event':
      return `${heard}, and files it as an event under the day.`
    case 'video':
      if (source === 'video')
        return 'Sky transcribes the audio and saves the original video with its summary and transcript.'
      return `${heard}, writes the video up, and files it under the day with the transcript.`
  }
}

function ImportLinks({ job, onBusy }: { job: ImportJob; onBusy?: (busy: boolean) => void }) {
  const [values, setValues] = useState(job.links ?? [])
  const [linkError, setLinkError] = useState(job.linkError)
  const key = (job.links ?? []).join('\n')
  useEffect(() => {
    setValues(job.links ?? [])
    setLinkError(job.linkError)
  }, [job.id, key, job.linkError]) // eslint-disable-line react-hooks/exhaustive-deps -- links is represented by key
  const save = async (links: string[]) => {
    onBusy?.(true)
    try {
      const result = await post<{ job: ImportJob }>(`/import/${job.id}/links`, { links })
      setValues(result.job.links ?? [])
      setLinkError(result.job.linkError)
      if (result.job.linkError) throw new Error(result.job.linkError)
    } finally {
      onBusy?.(false)
    }
  }
  return (
    <section className="sky-import-links" aria-label="Import links">
      <h3>Links</h3>
      <LinksInput values={values} onChange={save} file={job.result?.file} />
      {linkError && (
        <p className="sky-rail-problem" role="alert">
          {linkError}{' '}
          <Button size="sm" onClick={() => void save(values).catch(() => {})}>
            Try saving links again
          </Button>
        </p>
      )}
    </section>
  )
}

function AudioSpeaker({
  file,
  value,
  names,
  disabled,
  onChange,
  label = "Who's speaking?",
  ariaLabel = `Who's speaking in ${file}?`,
}: {
  file: string
  value: string
  names: string[]
  disabled: boolean
  onChange: (name: string) => void
  label?: string
  ariaLabel?: string
}) {
  const people = useCompletions(disabled ? null : 'people', value, {})
  const data = [...new Set([...names, ...people.map((person) => person.value)].filter(Boolean))]
  return (
    <Autocomplete
      label={label}
      aria-label={ariaLabel}
      placeholder="Name"
      value={value}
      data={data}
      limit={8}
      maxLength={200}
      disabled={disabled}
      onChange={onChange}
      comboboxProps={{ withinPortal: true }}
    />
  )
}

function ConfirmBody({
  pending,
  job,
  todayYmd,
  onStart,
  onCancel,
  phone,
  fileOrder,
  setFileOrder,
  audioSpeakers,
  setAudioSpeakers,
  audioTo,
  setAudioTo,
  destination,
  setDestination,
}: {
  pending: Pending | null
  job: ImportJob | null
  options: ImportOptions | null
  todayYmd: string | null
  onStart: (job: ImportJob) => void
  onCancel: () => void
  phone: boolean
  fileOrder: string[] | null
  setFileOrder: (files: string[]) => void
  audioSpeakers: Record<string, string> | null
  setAudioSpeakers: (names: Record<string, string>) => void
  audioTo: string | null
  setAudioTo: (to: string) => void
  destination: string | null
  setDestination: (path: string) => void
}) {
  const feed = useImportFeed(job?.id ?? null)
  const live = feed.job ?? job
  const kinds = live?.readback.kinds ?? []
  const documentSource =
    live?.readback.source === 'document' || Boolean(pending?.files[0] && isNoteDocument(pending.files[0].name))
  const meeting = kinds.includes('meeting') ? pending?.meeting : null
  // A section drop chooses the day; the file supplies only the editable clock time.
  const proposedWhen = documentSource
    ? `${pending?.day ?? live?.day ?? live?.suggestedWhen.slice(0, 10) ?? todayYmd ?? ''} ${live?.captureWhen?.slice(11) ?? live?.suggestedWhen.slice(11) ?? ''}`
    : (meeting?.when ??
      (meeting?.day && live ? `${meeting.day} ${live.suggestedWhen.split(' ')[1]}` : live?.suggestedWhen))
  const dayStated = Boolean(meeting?.day || job?.fields?.dayStated)
  const [touched, setTouched] = useState(Boolean(job?.fields))
  const categoryTouched = useRef(job?.fields?.categoryStated ?? Boolean(job?.fields?.category))
  const whenTouched = useRef(Boolean(job?.fields?.when))
  const trashTouched = useRef(job?.fields?.trashSource !== undefined)
  const initialJobFiles = live ? (live.files ?? [live.file]) : []
  const initialTrashDefault =
    initialJobFiles.some((file) => Boolean(file.source)) &&
    !initialJobFiles.some((file) => !file.source && Boolean(file.ambiguousSources?.length))
  const [fields, setFields] = useState<Fields>({
    kind: meeting ? 'meeting' : (job?.fields?.kind ?? kinds[0] ?? 'meeting'),
    when: job?.fields?.when ?? proposedWhen ?? '',
    category: job?.fields?.category ?? live?.listen?.category ?? 'Professional',
    fresh: false,
    summary:
      job?.fields?.summary ?? (documentSource ? documentTitle(job?.file.name ?? pending?.files[0]?.name ?? '') : ''),
    body: job?.fields?.body ?? '',
    tags: [...TagSet.fromString(job?.fields?.tags ?? '')],
    acceptAllReviews: job?.fields?.acceptAllReviews ?? pending?.reviewChoice?.current ?? false,
    trashSource: job?.fields?.trashSource ?? initialTrashDefault,
    trashSourcePaths: job?.fields?.trashSourcePaths ?? {},
  })
  const [starting, setStarting] = useState(false)
  const [started, setStarted] = useState(false)
  const [linkBusy, setLinkBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const documentInput = documentSource || isAttachmentNote(live?.readback.source ?? '', fields.kind)
  const retryDocument = documentInput && Boolean(job?.fields)
  const [tagSearch, setTagSearch] = useState('')
  const tagOptions = useCompletions(documentInput && !retryDocument ? 'tags' : null, tagSearch, { dir: 'time' })
  const whenStated = documentInput || Boolean(meeting?.when || job?.fields?.whenStated)
  const imageTimes = useRef<Partial<Record<ImportKind, string>>>({})
  const changeKind = (kind: ImportKind) => {
    setTouched(true)
    if (live?.readback.source === 'image') {
      imageTimes.current[fields.kind] = fields.when
      const when =
        imageTimes.current[kind] ??
        (kind === 'note'
          ? `${pending?.day ?? job?.day ?? todayYmd ?? live.suggestedWhen.slice(0, 10)} ${live.captureWhen?.slice(11) ?? live.suggestedWhen.slice(11)}`
          : live.suggestedWhen)
      setFields((f) => ({
        ...f,
        kind,
        when,
        summary: f.summary || documentTitle(live.file.name),
      }))
    } else setFields((f) => ({ ...f, kind }))
  }

  // The read-back lands once the upload finishes; sky's guess a little later. Neither overrides a hand.
  // Until a hand chooses, the kind is the guess, else the read-back's first: the kind set while the
  // upload ran was only a placeholder.
  useEffect(() => {
    if (!live) return
    const liveFiles = live.files ?? [live.file]
    const liveTrashDefault =
      liveFiles.some((file) => Boolean(file.source)) &&
      !liveFiles.some((file) => !file.source && Boolean(file.ambiguousSources?.length))
    setFields((f) => ({
      ...f,
      when: !whenTouched.current && (documentSource || !f.when.trim()) ? (proposedWhen ?? live.suggestedWhen) : f.when,
      kind: touched ? f.kind : meeting ? 'meeting' : (live.listen?.kind ?? live.readback.kinds[0] ?? f.kind),
      category: categoryTouched.current ? f.category : (live.listen?.category ?? f.category),
      trashSource: trashTouched.current ? f.trashSource : (live.fields?.trashSource ?? liveTrashDefault),
    }))
  }, [live, touched, proposedWhen, meeting])

  const uploading = pending && !pending.job && !pending.error
  const refusal = live?.readback.refusal ?? pending?.error ?? null
  const receivedFiles = live ? (live.files ?? [live.file]) : (pending?.files ?? [])
  const files = fileOrder
    ? [...receivedFiles].sort((a, b) => fileOrder.indexOf(a.name) - fileOrder.indexOf(b.name))
    : receivedFiles
  const count = files.length
  const source = live?.readback.source ?? (pending?.text !== undefined ? 'selection' : 'audio')
  const liveFiles = live ? (live.files ?? [live.file]) : []
  const locatedFiles = liveFiles.filter((file) => Boolean(file.source) || Boolean(file.ambiguousSources?.length))
  const ambiguousFiles = liveFiles.filter((file) => !file.source && Boolean(file.ambiguousSources?.length))
  const copiesAttachment = copiesToDayAttachments(source, fields.kind)
  const offerTrashSource = Boolean(
    live && !refusal && canTrashSourceFile(source, fields.kind) && locatedFiles.length > 0,
  )
  const alreadyTrashedSource = Boolean(live?.sourceTrash?.trashed.length)
  const audioConversation = source === 'imessage-audio'
  const appendTo = destination ?? job?.fields?.appendTo ?? pending?.conversation ?? ''
  const conversationDay = job?.fields?.appendTo
    ? job.fields.when.slice(0, 10)
    : (pending?.day ?? job?.day ?? fields.when.slice(0, 10))
  const [conversations, setConversations] = useState<AudioConversation[]>([])
  const [conversationError, setConversationError] = useState<string | null>(null)
  const [conversationLoading, setConversationLoading] = useState(false)
  const [conversationReload, setConversationReload] = useState(0)
  useEffect(() => {
    if (!audioConversation || !conversationDay) return
    const controller = new AbortController()
    setConversationLoading(true)
    setConversationError(null)
    setConversations([])
    void fetch(`/import/audio-conversations?day=${encodeURIComponent(conversationDay)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.message ?? 'Could not load conversations.')
        if (!controller.signal.aborted) setConversations(result.conversations)
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setConversationError(error.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setConversationLoading(false)
      })
    return () => controller.abort()
  }, [audioConversation, conversationDay, conversationReload])
  const selectedConversation = conversations.find((conversation) => conversation.path === appendTo)
  const conversationPreview = useMemo(
    () => renderStatic(selectedConversation?.preview ?? ''),
    [selectedConversation?.preview],
  )
  const speakerChoices = [
    ...(selectedConversation?.participants ?? []),
    ...Object.values(audioSpeakers ?? job?.fields?.audioSpeakers ?? {}),
  ]
  const speakers = audioSpeakers ?? job?.fields?.audioSpeakers ?? {}
  const to = audioTo ?? job?.fields?.to ?? ''
  const moveTurn = (index: number, direction: number) => {
    const order = files.map((file) => file.name)
    const next = index + direction
    ;[order[index], order[next]] = [order[next], order[index]]
    setFileOrder(order)
  }
  let workDuration: string | null = null
  if (documentInput) {
    try {
      workDuration = workDurationLabel(documentWorkWhen(fields.when).durationMinutes)
    } catch {
      /* Incomplete input stays editable. */
    }
  }
  const selection = source === 'selection'
  const sourceWord =
    source === 'video'
      ? 'a video recording'
      : source === 'audio'
        ? 'a voice memo'
        : source === 'text'
          ? 'a text file'
          : source === 'selection'
            ? 'dropped text'
            : source === 'image'
              ? count > 1
                ? `${count} screenshots`
                : 'a screenshot'
              : 'a transcript'
  // The title says what this makes — "New meeting from a transcript" — and follows the choice below.
  const title = refusal
    ? `Sky cannot take ${selection ? 'this text' : count > 1 ? 'these files' : 'this file'}`
    : uploading
      ? `New from ${selection ? 'dropped text' : count > 1 ? `${count} files` : 'a file'}`
      : documentInput
        ? retryDocument
          ? 'Finish the note'
          : documentSource
            ? 'Capture document'
            : 'Capture note'
        : audioConversation
          ? appendTo
            ? 'Add audio to conversation'
            : 'New iMessage Audio conversation'
          : source === 'video' && fields.kind === 'video'
            ? 'Import video'
            : `New ${KIND_LABEL[fields.kind].toLowerCase()} from ${sourceWord}`

  const start = async () => {
    if (!live || starting || linkBusy) return
    setStarting(true)
    setError(null)
    try {
      if (documentInput) {
        documentWorkWhen(fields.when)
        if (!fields.summary.trim()) throw new Error('Enter a title in one line.')
      }
      if (audioConversation && files.some((file) => !speakers[file.name]?.trim())) {
        throw new Error("Enter who's speaking in each audio file.")
      }
      if (audioConversation && count === 1 && !appendTo && !to.trim()) throw new Error('Enter who the message is to.')
      if (offerTrashSource && fields.trashSource) {
        if (ambiguousFiles.some((file) => !fields.trashSourcePaths[file.name])) {
          throw new Error('Choose which original copy to move to Trash.')
        }
      }
      const calendarDurationMinutes =
        fields.kind === 'meeting'
          ? meeting?.when
            ? fields.when.trim() === meeting.when
              ? meeting.durationMinutes
              : undefined
            : job?.fields?.calendarDurationMinutes && fields.when.trim() === job.fields.when
              ? job.fields.calendarDurationMinutes
              : undefined
          : undefined
      const { job: started } = await post<{ job: ImportJob }>(`/import/${live.id}/start`, {
        kind: fields.kind,
        when: fields.when.trim(),
        whenStated,
        dayStated,
        ...(calendarDurationMinutes !== undefined ? { calendarDurationMinutes } : {}),
        category: fields.category,
        categoryStated: categoryTouched.current,
        fresh: fields.fresh,
        ...(offerTrashSource
          ? {
              trashSource: fields.trashSource,
              ...(fields.trashSource && Object.keys(fields.trashSourcePaths).length > 0
                ? { trashSourcePaths: fields.trashSourcePaths }
                : {}),
            }
          : {}),
        ...(fields.kind === 'video' ? { acceptAllReviews: fields.acceptAllReviews } : {}),
        ...(audioConversation
          ? {
              fileOrder: files.map((file) => file.name),
              audioSpeakers: speakers,
              ...(appendTo ? { appendTo } : count === 1 ? { to: to.trim() } : {}),
            }
          : {}),
        ...(documentInput
          ? {
              summary: fields.summary,
              body: fields.body,
              ...(fields.tags.length || tagSearch.trim()
                ? { tags: TagSet.fromArray([...fields.tags, ...tagSearch.split(/[;,\r\n]+/)]).toString() }
                : {}),
            }
          : {}),
      })
      if (documentInput) {
        setStarted(true)
        feed.refresh()
      }
      if (fields.kind === 'journal') expectJournalTabs(started.id)
      setStarting(false)
      onStart(started)
    } catch (err) {
      setError((err as Error).message)
      setStarting(false)
    }
  }

  const size =
    files.length > 0 ? files.reduce((total, file) => total + file.size, 0) : new Blob([pending?.text ?? '']).size
  // A video is not a meeting: a transcript filed as one has no calendar event to match.
  const calendar = meeting || fields.kind === 'video' ? null : live?.calendar

  if (documentInput && started && job)
    return (
      <div className={`sky-confirm${phone ? ' sky-sheet' : ''}`}>
        {phone && <div className="sky-sheet-handle" />}
        <DocumentSummaryDialog
          job={live?.state === 'new' ? job : (live ?? job)}
          onClose={onCancel}
          onRetry={() => setStarted(false)}
          onRefresh={feed.refresh}
        />
      </div>
    )

  return (
    <div className={`sky-confirm${phone ? ' sky-sheet' : ''}`}>
      {phone && <div className="sky-sheet-handle" />}
      <div className="sky-confirm-title">{title}</div>
      <div className="sky-confirm-file">
        {selection ? 'Dropped text' : count > 1 ? `${count} files` : files[0]?.name} · {sizeLabel(size)}
      </div>
      {count > 1 && !audioConversation && (
        <ul className="sky-confirm-files" aria-label="Images">
          {files.map((file, index) => (
            <li key={live ? file.name : index}>
              <span>{file.name}</span>
              <span>{sizeLabel(file.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {uploading && <div className="sky-confirm-read">Uploading · {Math.round((pending?.fraction ?? 0) * 100)}%</div>}
      {refusal && <div className="sky-confirm-read">{refusal}</div>}
      {live && !refusal && (
        <>
          <div className="sky-confirm-read">{live.readback.summary}</div>
          {live.readback.detail &&
            (selection ? (
              <div className="sky-confirm-opening">Starts: “{live.readback.detail}”</div>
            ) : (
              <div className="sky-lead">{live.readback.detail}</div>
            ))}
          {source === 'audio' && !live.listen && (
            <div className="sky-confirm-guess">Listening to the first minute…</div>
          )}
          {live.listen && (
            <>
              <div className="sky-confirm-opening">Starts: “{live.listen.opening}”</div>
              <div className="sky-confirm-guess">{live.listen.guess}</div>
            </>
          )}
          {audioConversation && (
            <div className="sky-audio-destination">
              {conversationLoading && <div className="sky-confirm-guess">Loading conversations…</div>}
              {conversationError && (
                <div role="alert">
                  {conversationError}{' '}
                  <Button size="compact-sm" onClick={() => setConversationReload((n) => n + 1)}>
                    Retry
                  </Button>
                </div>
              )}
              {(conversations.length > 0 || appendTo) && (
                <Select
                  label="Conversation"
                  aria-label="Conversation destination"
                  value={appendTo || 'new'}
                  disabled={starting}
                  allowDeselect={false}
                  data={[
                    { value: 'new', label: 'Create a new conversation' },
                    ...conversations.map((conversation) => ({
                      value: conversation.path,
                      label: `Add to ${conversation.when.slice(11)} · ${conversation.participants.join(', ')} — ${conversation.title}`,
                    })),
                    ...(appendTo && !selectedConversation
                      ? [
                          {
                            value: appendTo,
                            label: conversationLoading
                              ? 'Loading selected conversation…'
                              : 'Selected conversation is unavailable',
                          },
                        ]
                      : []),
                  ]}
                  onChange={(value) => setDestination(value === 'new' ? '' : (value ?? ''))}
                />
              )}
              {selectedConversation && (
                <div className="sky-audio-context">
                  <a href={fileHref(selectedConversation.path)} target="_blank" rel="noreferrer">
                    {selectedConversation.title}
                  </a>
                  <div className="sky-confirm-guess">
                    {selectedConversation.when} · {selectedConversation.participants.join(', ')}
                  </div>
                  {selectedConversation.preview && (
                    <RenderedHtml className="sky-audio-preview" html={conversationPreview} />
                  )}
                </div>
              )}
            </div>
          )}
          {audioConversation && (
            <ol className="sky-confirm-files sky-audio-files" aria-label="Audio messages">
              {files.map((file, index) => (
                <li key={file.name}>
                  {count > 1 && (
                    <div className="sky-audio-file">
                      <span>{file.name}</span>
                      <div className="sky-audio-turn-actions">
                        <Button
                          size="compact-sm"
                          aria-label={`Move ${file.name} up`}
                          disabled={index === 0 || starting}
                          onClick={() => moveTurn(index, -1)}
                        >
                          ↑
                        </Button>
                        <Button
                          size="compact-sm"
                          aria-label={`Move ${file.name} down`}
                          disabled={index === count - 1 || starting}
                          onClick={() => moveTurn(index, 1)}
                        >
                          ↓
                        </Button>
                      </div>
                    </div>
                  )}
                  {'opening' in file && file.opening && (
                    <div className="sky-confirm-opening sky-audio-opening">Starts: “{file.opening}”</div>
                  )}
                  <AudioSpeaker
                    file={file.name}
                    value={speakers[file.name] ?? ''}
                    names={speakerChoices}
                    disabled={starting}
                    onChange={(name) => setAudioSpeakers({ ...speakers, [file.name]: name })}
                  />
                  {count === 1 && !appendTo && (
                    <AudioSpeaker
                      file={file.name}
                      label="To"
                      ariaLabel="Who is it to?"
                      value={to}
                      names={Object.values(speakers)}
                      disabled={starting}
                      onChange={setAudioTo}
                    />
                  )}
                </li>
              ))}
            </ol>
          )}
          {source === 'image' && (
            <Pills
              label="What is it?"
              inline={false}
              options={kinds.map((kind) => ({ value: kind, label: kind === 'note' ? 'Notes' : KIND_LABEL[kind] }))}
              value={fields.kind}
              onChange={changeKind}
              disabled={starting || retryDocument}
            />
          )}
          {documentInput ? (
            <div className="sky-document-capture">
              <TextInput
                label="Title"
                description="Name the document, or describe what you did."
                value={fields.summary}
                disabled={retryDocument}
                onChange={(event) => {
                  const summary = event.currentTarget.value
                  setFields((f) => ({ ...f, summary }))
                }}
              />
              <div className="sky-document-when">
                <TextInput
                  label="Day"
                  type="date"
                  value={fields.when.slice(0, 10)}
                  disabled={retryDocument}
                  onChange={(event) => {
                    whenTouched.current = true
                    const day = event.currentTarget.value
                    setFields((f) => ({ ...f, when: `${day} ${f.when.slice(11)}` }))
                  }}
                />
                <TextInput
                  label="When"
                  inputWrapperOrder={['label', 'input', 'description', 'error']}
                  placeholder="15:30 - 16:30"
                  value={fields.when.slice(11)}
                  disabled={retryDocument}
                  description={
                    workDuration ??
                    'Current time by default. Add an end time to record a session; extended hours such as 25:30 work too.'
                  }
                  onChange={(event) => {
                    whenTouched.current = true
                    const time = event.currentTarget.value
                    setFields((f) => ({ ...f, when: `${f.when.slice(0, 10)} ${time}` }))
                  }}
                />
              </div>
              <Textarea
                label="Additional notes"
                description="Optional"
                autosize
                minRows={2}
                value={fields.body}
                disabled={retryDocument}
                onChange={(event) => {
                  const body = event.currentTarget.value
                  setFields((f) => ({ ...f, body }))
                }}
              />
              <TagsInput
                label="Tags"
                description="Optional · Choose existing tags, type new ones, or drop tags here."
                placeholder="Add tags"
                value={fields.tags}
                searchValue={tagSearch}
                onSearchChange={setTagSearch}
                data={[...new Set(tagOptions.map((tag) => tag.value))]}
                splitChars={[',', ';']}
                disabled={starting || retryDocument}
                onChange={(tags) => setFields((f) => ({ ...f, tags }))}
                onDrop={(event) => {
                  if (starting || retryDocument || event.dataTransfer.files.length) return
                  const text = event.dataTransfer.getData('text/plain')
                  if (!text || event.dataTransfer.types.includes('text/uri-list')) return
                  event.preventDefault()
                  event.stopPropagation()
                  setFields((f) => ({
                    ...f,
                    tags: [
                      ...TagSet.fromArray([...f.tags, ...tagSearch.split(/[;,\r\n]+/), ...text.split(/[;,\r\n]+/)]),
                    ],
                  }))
                  setTagSearch('')
                }}
              />
            </div>
          ) : appendTo && audioConversation ? null : (
            <>
              {source !== 'image' && (
                <Pills
                  label={kinds.length > 1 ? 'What is it?' : 'This becomes'}
                  inline={false}
                  options={kinds.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
                  value={fields.kind}
                  onChange={changeKind}
                />
              )}
              <div className="sky-choice-inline">
                <span className="sky-choice-label">When</span>
                <input
                  className="sky-when-input"
                  value={fields.when}
                  aria-label="When"
                  onChange={(e) => setFields((f) => ({ ...f, when: e.target.value }))}
                />
                <span className="sky-when-note">
                  {fields.kind === 'meeting' &&
                  dayStated &&
                  !whenStated &&
                  fields.when.split(' ')[1] === live.suggestedWhen.split(' ')[1]
                    ? 'Day chosen here; a meeting time stated in the file wins over the suggested time.'
                    : whenNote(
                        source,
                        !whenStated && fields.when === live.suggestedWhen,
                        whenLabel(live.suggestedWhen, todayYmd),
                        count,
                        Boolean(live.readback.recordedAt),
                      )}
                </span>
              </div>
            </>
          )}
          {meeting?.when && <div className="sky-when-cal">For “{meeting.title || '(untitled)'}” on your calendar</div>}
          {fields.kind === 'video' && (
            <Checkbox
              label="Accept all reviews for the selected videos"
              description="Apply suggested name and term corrections and accept the generated write-ups."
              checked={fields.acceptAllReviews}
              onChange={(event) => {
                const accepted = event.currentTarget.checked
                if (pending?.reviewChoice) pending.reviewChoice.current = accepted
                setFields((current) => ({ ...current, acceptAllReviews: accepted }))
              }}
            />
          )}
          {calendar && (
            <div className="sky-when-cal">
              {calendar.relation === 'matches' ? 'Matches' : 'Just after'} “{calendar.title}” on your calendar
              {calendar.relation === 'just-after'
                ? `, ${calendar.start.replace(/^0/, '')}${calendar.end ? ` – ${calendar.end.replace(/^0/, '')}` : ''}`
                : ''}
              {calendar.who.length > 0 ? ` · ${calendar.who.join(', ')}` : ''}
            </div>
          )}
          {retryDocument || (audioConversation && appendTo) || fields.kind === 'journal' ? null : (
            <Pills
              label="Category"
              options={[
                { value: 'Professional', label: 'Professional' },
                { value: 'Personal', label: 'Personal' },
              ]}
              value={fields.category}
              onChange={(category) => {
                categoryTouched.current = true
                setFields((f) => ({ ...f, category }))
              }}
            />
          )}
          {offerTrashSource && !alreadyTrashedSource && (
            <SourceTrashOption
              files={liveFiles}
              copiesAttachment={copiesAttachment}
              checked={fields.trashSource}
              disabled={starting || retryDocument}
              selectedPaths={fields.trashSourcePaths}
              onCheckedChange={(checked) => {
                trashTouched.current = true
                setFields((f) => ({ ...f, trashSource: checked }))
              }}
              onSelectPath={(fileName, chosenPath) =>
                setFields((f) => ({
                  ...f,
                  trashSourcePaths: { ...f.trashSourcePaths, [fileName]: chosenPath },
                }))
              }
            />
          )}
          <ImportLinks job={live} onBusy={setLinkBusy} />
          <div className="sky-confirm-next">
            {audioConversation && appendTo
              ? 'Sky transcribes the new clips, checks unsure names with you, and adds the messages at the end of this conversation.'
              : nextLine(fields.kind, source, count)}
          </div>
          {live.resume && !documentInput && (
            <div className="sky-confirm-resume">
              {fields.fresh
                ? `Starts over. The run from ${whenLabel(live.resume.started, todayYmd)} is forgotten.`
                : `Picks up where the run from ${whenLabel(live.resume.started, todayYmd)} stopped, at ${live.resume.step}.`}{' '}
              <button
                type="button"
                className="sky-confirm-link"
                onClick={() => setFields((f) => ({ ...f, fresh: !f.fresh }))}
              >
                {fields.fresh ? 'Pick up instead' : 'Start over'}
              </button>
            </div>
          )}
        </>
      )}
      {error && <div className="sky-confirm-read">{error}</div>}
      <div className="sky-dialog-actions">
        <Button onClick={onCancel}>{refusal ? 'Remove' : 'Cancel'}</Button>
        {!refusal && (
          <Button
            variant="primary"
            onClick={() => void start()}
            disabled={!live || starting || linkBusy || Boolean(audioConversation && appendTo && !selectedConversation)}
          >
            {starting
              ? 'Starting…'
              : audioConversation && appendTo
                ? 'Add to conversation'
                : documentInput
                  ? retryDocument
                    ? source === 'image'
                      ? 'Retry reading'
                      : 'Retry summary'
                    : 'Add to day'
                  : 'Start'}
          </Button>
        )}
      </div>
    </div>
  )
}

/** The confirm as a dialog on a desk and a sheet from the bottom on a phone. */
export function ImportDialog({
  pending,
  again,
  todayYmd,
  onStarted,
  onDismiss,
}: {
  pending: Pending | null
  again: ImportJob | null
  todayYmd: string | null
  onStarted: (job: ImportJob) => void
  onDismiss: () => void
}) {
  const phone = useMediaQuery('(max-width: 900px)') ?? false
  const job = again ?? pending?.job ?? null
  const options = pending?.options ?? null
  const [againOptions, setAgainOptions] = useState<ImportOptions | null>(null)
  const importKey = pending?.key ?? again?.id ?? 'none'
  // Keep order and identities when switching between the desktop dialog and phone sheet.
  const [turnOrder, setTurnOrder] = useState<{ key: string; files: string[] } | null>(null)
  const [speakerNames, setSpeakerNames] = useState<{ key: string; names: Record<string, string> } | null>(null)
  const [audioTo, setAudioToState] = useState<{ key: string; to: string } | null>(null)
  const [audioDestination, setAudioDestination] = useState<{ key: string; path: string } | null>(null)
  useEffect(() => {
    if (!again) return
    fetch(`/import/${again.id}`)
      .then((r) => r.json())
      .then((b) => setAgainOptions((b as { options: ImportOptions }).options))
      .catch(() => {})
  }, [again])
  const opened = pending !== null || again !== null
  useDialogTitle(opened ? `sky · Import ${job?.title ?? pending?.files[0]?.name ?? 'file'}` : null)

  const cancel = () => {
    // A file that never started, or was refused, leaves with the dialog.
    if (job && (job.state === 'new' || job.readback.refusal)) void post(`/import/${job.id}/remove`, {}).catch(() => {})
    onDismiss()
  }
  // Keyed by the file: the next one up starts with its own fields.
  const body = (
    <Fragment key={importKey}>
      <ConfirmBody
        pending={pending}
        job={job}
        options={options ?? againOptions}
        todayYmd={todayYmd}
        onStart={onStarted}
        onCancel={cancel}
        phone={phone}
        fileOrder={turnOrder?.key === importKey ? turnOrder.files : null}
        setFileOrder={(files) => setTurnOrder({ key: importKey, files })}
        audioSpeakers={speakerNames?.key === importKey ? speakerNames.names : null}
        setAudioSpeakers={(names) => setSpeakerNames({ key: importKey, names })}
        audioTo={audioTo?.key === importKey ? audioTo.to : null}
        setAudioTo={(to) => setAudioToState({ key: importKey, to })}
        destination={audioDestination?.key === importKey ? audioDestination.path : null}
        setDestination={(path) => setAudioDestination({ key: importKey, path })}
      />
    </Fragment>
  )

  if (phone) {
    return (
      <Drawer opened={opened} onClose={cancel} position="bottom" size="auto" withCloseButton={false}>
        {body}
      </Drawer>
    )
  }
  return (
    <Modal opened={opened} onClose={cancel} centered size={560} withCloseButton={false}>
      {body}
    </Modal>
  )
}

// -----------------------------------------------------------------------------
// The rows
// -----------------------------------------------------------------------------

export type RowTone = 'quiet' | 'live' | 'need' | 'done' | 'failed'

export function importTone(job: ImportJob): RowTone {
  switch (job.state) {
    case 'running':
      return 'live'
    case 'needs-you':
      return 'need'
    case 'done':
      return 'done'
    case 'failed':
      return 'failed'
    default:
      return 'quiet'
  }
}

/** What the sidebar says beside an import. */
export function importStateWord(job: ImportJob): string {
  switch (job.state) {
    case 'running':
      return job.stage ? job.stage.label.toLowerCase() : 'working'
    case 'needs-you':
      return 'needs you'
    case 'done':
      return 'done'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
    default:
      return ''
  }
}

export function ImportRow({ job, onOpen }: { job: ImportJob; onOpen: (id: string) => void }) {
  const tone = importTone(job)
  const line = job.state === 'needs-you' ? job.line : job.state === 'running' ? job.line : job.line
  return (
    <div className="sky-run">
      <span className="sky-run-dot">
        <span className="sky-dot" data-tone={tone} />
      </span>
      <span className="sky-run-txt">
        {job.title}
        {line && (
          <span className="sky-run-line" data-tone={tone === 'need' || tone === 'failed' ? tone : undefined}>
            {line}
          </span>
        )}
      </span>
      <span className="sky-run-at">{job.when}</span>
      {job.state === 'needs-you' ? (
        <Button variant="primary" onClick={() => onOpen(job.id)}>
          Review
        </Button>
      ) : (
        <Button onClick={() => onOpen(job.id)}>Open</Button>
      )}
    </div>
  )
}

/**
 * Imports waiting on the person, in the sidebar on every page. Today's rail alone was too easy to miss: a
 * question asked where no one looked waited for hours, and the file was dropped again.
 */
export function ImportsWaiting({ jobs, onOpen }: { jobs: ImportJob[]; onOpen: (id: string) => void }) {
  return (
    <>
      {jobs.map((job) => (
        <div key={job.id} className="sky-restart">
          <div role="status">
            <div className="sky-restart-label">{job.title}</div>
            <div className="sky-restart-waiting">{job.line ?? importStateWord(job)}</div>
          </div>
          <Button
            variant="primary-quiet"
            size="compact-sm"
            aria-label={`Review ${job.title}`}
            onClick={() => onOpen(job.id)}
          >
            Review
          </Button>
        </div>
      ))}
    </>
  )
}

// -----------------------------------------------------------------------------
// The import's own page
// -----------------------------------------------------------------------------

interface Derived {
  plan: PlanStep[] | null
  /** The step running now, as last reported */
  stage: Stage | null
  tick: Tick | null
  /** Streamed text, by the step it streamed under */
  text: Record<string, string>
  lines: string[]
  pending: PromptOnWire | null
  /** The last "Extracted Metadata" box the write-up printed */
  fields: { key: string; value: string }[]
  /** The action items as they were placed, once the question is answered */
  placed: { prompt: Extract<PromptOnWire, { kind: 'place' }>; answer: PlaceAnswer } | null
}

function derive(events: ImportEvent[]): Derived {
  let plan: PlanStep[] | null = null
  let stage: Stage | null = null
  let tick: Tick | null = null
  const text: Record<string, string> = {}
  const lines: string[] = []
  const answered = new Set<string>()
  let pending: PromptOnWire | null = null
  let box: string[] | null = null
  let fields: Derived['fields'] = []
  let placed: Derived['placed'] = null
  for (const event of events) {
    if (event.type === 'plan') {
      plan ??= event.steps
    } else if (event.type === 'stage') {
      // A step announced again is a new take on it (the write-up redone with a
      // fix from the check): what it streams replaces what it streamed before.
      delete text[event.stage.id]
      stage = event.stage
      tick = null
    } else if (event.type === 'tick') {
      tick = event.tick
    } else if (event.type === 'text') {
      const under = stage?.id ?? 'root'
      text[under] = (text[under] ?? '') + event.text
    } else if (event.type === 'line') {
      lines.push(event.text)
      const flat = event.text.trim()
      // The box a door prints before its check: "─── Extracted Metadata ───", "─── Extracted ───"
      if (/^─+ Extracted\b.*─+$/.test(flat)) box = []
      else if (box && /^─+$/.test(flat)) {
        fields = box
          .map((l) => l.match(/^([A-Za-z ]+):\s*(.*)$/))
          .filter((m): m is RegExpMatchArray => m !== null)
          .map((m) => ({ key: m[1].trim().toLowerCase(), value: m[2].trim() }))
        box = null
      } else if (box) box.push(flat)
    } else if (event.type === 'prompt') {
      pending = event.prompt
    } else if (event.type === 'answered') {
      answered.add(event.id)
      if (pending?.id === event.id) {
        if (pending.kind === 'place' && Array.isArray(event.answer)) {
          placed = { prompt: pending, answer: event.answer as PlaceAnswer }
        }
        pending = null
      }
    }
  }
  if (pending && answered.has(pending.id)) pending = null
  return { plan, stage, tick, text, lines, pending, fields, placed }
}

type StepState = 'done' | 'live' | 'need' | 'next'

/**
 * The ladder: Received, then the command's own plan. The step being
 * reported is live, or amber when a question is waiting; the ones before
 * it are done. A step the plan never named joins at its place in time.
 */
function ladder(job: ImportJob, d: Derived): { label: string; state: StepState }[] {
  const plan = d.plan ?? job.plan ?? []
  const current = d.stage ?? job.stage
  const settledDone = job.state === 'done'
  const steps: { id: string; label: string }[] = [...plan]
  if (current && !steps.some((s) => s.id === current.id)) steps.push({ id: current.id, label: current.label })
  const at = current ? steps.findIndex((s) => s.id === current.id) : -1
  const detail = current?.detail ? ` · ${current.detail}` : ''
  return [
    { label: 'Received', state: 'done' as StepState },
    ...steps.map((s, i) => {
      if (settledDone || i < at) return { label: s.label, state: 'done' as StepState }
      if (i === at) return { label: `${s.label}${detail}`, state: (d.pending ? 'need' : 'live') as StepState }
      return { label: s.label, state: 'next' as StepState }
    }),
  ]
}

function Ladder({ steps }: { steps: { label: string; state: StepState }[] }) {
  return (
    <div className="sky-ladder">
      {steps.map((s) => (
        <span key={s.label} className="sky-step" data-state={s.state}>
          <span
            className="sky-dot"
            data-tone={s.state === 'done' ? 'done' : s.state === 'live' ? 'live' : s.state === 'need' ? 'need' : 'next'}
          />
          {s.label}
        </span>
      ))}
    </div>
  )
}

function Block({ head, mini, children }: { head: string; mini?: ReactNode; children: ReactNode }) {
  return (
    <div className="sky-block">
      <div className="sky-block-head sky-bhead">
        {head}
        <span className="sky-spacer" />
        {mini && <span className="sky-count">{mini}</span>}
      </div>
      <div className="sky-block-pad">{children}</div>
    </div>
  )
}

/** Seconds since something last happened, ticking. */
function useElapsed(since: number | null): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return since ? Math.max(0, Math.floor((now - since) / 1000)) : 0
}

function clock(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function LiveBlock({ job, d, startedAt }: { job: ImportJob; d: Derived; startedAt: number | null }) {
  const elapsed = useElapsed(startedAt)
  const stage = d.stage ?? job.stage
  const tick = d.tick ?? job.tick
  const head = stage ? `${stage.label}${stage.detail ? ` · ${stage.detail}` : ''}` : 'Working'
  const streamed = stage ? d.text[stage.id] : undefined
  const length = job.readback.durationMinutes ? ` · ${Math.round(job.readback.durationMinutes)} min of audio` : ''
  const count = tick
    ? ` · ${tick.done}${tick.total !== null ? ` of ${tick.total}` : ''}${tick.unit ? ` ${tick.unit}` : ''}`
    : ''
  const [showLog, setShowLog] = useState(false)
  return (
    <>
      <Block head={head} mini={`${clock(elapsed)} elapsed${stage?.id === 'transcribe' ? length : ''}${count}`}>
        {streamed ? (
          <div className="sky-live">
            {streamed}
            <span className="sky-caret" />
          </div>
        ) : (
          <div className="sky-lead">{job.line ?? 'Starting…'}</div>
        )}
        {d.lines.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <button type="button" className="sky-showlink" onClick={() => setShowLog((v) => !v)}>
              {showLog ? 'Hide the log' : 'Show the log'}
            </button>
            {showLog && (
              <div className="sky-log" style={{ marginTop: 8 }}>
                {d.lines.join('\n')}
              </div>
            )}
          </div>
        )}
      </Block>
      <div className="sky-dim">
        Leave the page if you like — this keeps running. Sky asks when it isn't sure of something.
      </div>
    </>
  )
}

// --- the questions ----------------------------------------------------------

function markProblem(context: string, problem: string): ReactNode {
  const at = problem ? context.indexOf(problem) : -1
  if (at < 0) return context
  return (
    <>
      {context.slice(0, at)}
      <mark>{problem}</mark>
      {context.slice(at + problem.length)}
    </>
  )
}

function ReviewForm({
  prompt,
  onAnswer,
}: {
  prompt: Extract<PromptOnWire, { kind: 'form' }>
  onAnswer: (answer: unknown) => void
}) {
  const items = prompt.prompt.items
  const initial = useMemo(() => {
    const out: Record<string, FormAnswer> = {}
    for (const item of items)
      out[item.id] = item.suggestion ? { action: 'accept', value: item.suggestion } : { action: 'skip' }
    return out
  }, [items])
  const [answers, setAnswers] = useState<Record<string, FormAnswer>>(initial)
  const [custom, setCustom] = useState<Record<string, string>>({})
  const applied = (Object.values(answers) as FormAnswer[]).filter((a) => a.action !== 'skip').length
  const choose = (id: string, answer: FormAnswer) => setAnswers((a) => ({ ...a, [id]: answer }))
  const submit = () => {
    const out: Record<string, FormAnswer> = {}
    for (const item of items) {
      const a = answers[item.id]
      out[item.id] =
        a.action === 'custom'
          ? custom[item.id]?.trim()
            ? { action: 'custom', value: custom[item.id].trim() }
            : { action: 'skip' }
          : a
    }
    onAnswer(out)
  }
  return (
    <Block
      head={
        prompt.prompt.title === 'Interactive Review'
          ? `Check ${items.length} name${items.length === 1 ? '' : 's'} and terms`
          : prompt.prompt.title
      }
      mini="your answers are remembered"
    >
      <div className="sky-lead" style={{ marginBottom: 4 }}>
        Sky wasn't sure about these. Each one comes with the sentences around it. Pick the right one — next time it
        won't ask.
      </div>
      {items.map((item) => {
        const a = answers[item.id]
        const options = [item.suggestion, ...item.alternatives].filter(
          (v, i, all): v is string => Boolean(v) && all.indexOf(v) === i,
        )
        return (
          <div key={item.id} className="sky-issue">
            <div className="sky-issue-kind">
              {item.label} · heard{' '}
              {item.occurrences === 1 ? 'once' : item.occurrences === 2 ? 'twice' : `${item.occurrences} times`}
            </div>
            <div className="sky-issue-ctxs">
              {(item.contexts.length > 0 ? item.contexts : [item.problem]).map((c, i) => (
                <div key={i} className="sky-issue-ctx">
                  “{markProblem(c, item.problem)}”
                </div>
              ))}
            </div>
            <div className="sky-pills">
              {options.map((o) => (
                <button
                  key={o}
                  type="button"
                  className="sky-pill"
                  data-on={a.action === 'accept' && a.value === o}
                  onClick={() => choose(item.id, { action: 'accept', value: o })}
                >
                  {o}
                </button>
              ))}
              <button
                type="button"
                className="sky-pill"
                data-on={a.action === 'custom'}
                onClick={() => choose(item.id, { action: 'custom', value: custom[item.id] ?? '' })}
              >
                Type it…
              </button>
              {a.action === 'custom' && (
                <input
                  className="sky-issue-custom"
                  autoFocus
                  placeholder={item.suggestion ?? item.problem}
                  value={custom[item.id] ?? ''}
                  onChange={(e) => setCustom((c) => ({ ...c, [item.id]: e.target.value }))}
                />
              )}
              <button
                type="button"
                className="sky-pill"
                data-on={a.action === 'skip'}
                onClick={() => choose(item.id, { action: 'skip' })}
              >
                Leave as heard
              </button>
            </div>
          </div>
        )
      })}
      <div className="sky-form-foot">
        <Button variant="primary" onClick={submit}>
          Apply {applied}
        </Button>
        <Button onClick={() => onAnswer(Object.fromEntries(items.map((i) => [i.id, { action: 'skip' }])))}>
          Leave all as heard
        </Button>
        <span className="sky-dim">Skipped ones stay as heard.</span>
      </div>
    </Block>
  )
}

/** The write-up as a document once it has finished streaming; the raw text while it streams. */
function Markdown({ raw }: { raw: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => {
    try {
      return renderStatic(raw)
    } catch {
      return null
    }
  }, [raw])
  useLayoutEffect(() => {
    if (ref.current && html !== null) ref.current.innerHTML = html
  }, [html])
  if (html === null) return <div className="sky-live">{raw}</div>
  return <div className="sky-doc-body" ref={ref} />
}

function Fields({ fields }: { fields: Derived['fields'] }) {
  if (fields.length === 0) return null
  return (
    <div className="sky-fields">
      {fields.map((f) => (
        <div key={f.key} className="sky-field">
          <span className="sky-field-key">{f.key}</span>
          <span>{f.value}</span>
        </div>
      ))}
    </div>
  )
}

function CorrectionsExchange({
  prompt,
  d,
  job,
  history,
  onAnswer,
}: {
  prompt: Extract<PromptOnWire, { kind: 'text' }>
  d: Derived
  job: ImportJob
  history: { question: string; answer: string }[]
  onAnswer: (answer: string | null) => void
}) {
  const [value, setValue] = useState('')
  // What the door streamed under the step it is checking: the write-up, or the conversation read off a screenshot or out of text.
  const writeup = d.text[(d.stage ?? job.stage)?.id ?? 'writeup'] ?? d.text['writeup']
  const { source } = job.readback
  const conversation =
    source === 'image' || (job.fields?.kind === 'message' && (source === 'text' || source === 'selection'))
  // The clarifying questions after the check: the words above each question, three at most,
  // every one skippable. Skip the rest answers null, which ends them.
  const questions = (d.stage ?? job.stage)?.id === 'questions'
  const quote = questions ? (prompt.prompt.hint?.[0] ?? null) : null
  const message = questions ? prompt.prompt.message : prompt.prompt.message.replace(/\s*\(.*\)\s*$/, '')
  const send = (text: string) => onAnswer(text)
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send(value.trim())
    }
  }
  return (
    <>
      {questions ? (
        <Block head="A few questions" mini="to get the notes right">
          <div className="sky-lead" style={{ marginBottom: 8 }}>
            Each one is about something sky could not tell from the words. Answer in a phrase, or skip it.
          </div>
        </Block>
      ) : (
        <Block head={conversation ? 'Check the conversation' : 'Check the write-up'} mini="what sky read out of it">
          <div className="sky-lead" style={{ marginBottom: 8 }}>
            Read it over. Then say what's wrong, in your own words or by field.
          </div>
          <Fields fields={d.fields} />
          {writeup && (
            <div style={{ marginTop: 18 }}>
              <Markdown raw={writeup} />
            </div>
          )}
        </Block>
      )}
      <div className="sky-exchange">
        {history.map((h, i) => (
          <Fragment key={i}>
            <div>
              <div className="sky-say-who">sky</div>
              <div className="sky-say">{h.question}</div>
            </div>
            <div className="sky-say-user">{h.answer || (questions ? 'Skipped' : 'Looks right')}</div>
          </Fragment>
        ))}
        <div>
          <div className="sky-say-who">sky</div>
          {quote && <div className="sky-say-quote">{quote}</div>}
          <div className="sky-say">{message}</div>
          {!questions && prompt.prompt.hint && prompt.prompt.hint.length > 0 && (
            <div className="sky-say-ex">{prompt.prompt.hint.join(' · ')}</div>
          )}
        </div>
        <div className="sky-exchange-input">
          <div className="sky-input">
            <textarea
              className="sky-input-field"
              style={{
                width: '100%',
                background: 'transparent',
                border: 0,
                outline: 0,
                font: 'inherit',
                color: 'inherit',
                resize: 'none',
              }}
              rows={1}
              placeholder={prompt.prompt.placeholder ?? 'What to change…'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={onKeyDown}
              autoFocus
            />
          </div>
          <Button variant="primary" onClick={() => send(value.trim())}>
            {value.trim() ? (questions ? 'Answer' : 'Apply') : questions ? 'Skip' : 'Looks right'}
          </Button>
          {questions && <Button onClick={() => onAnswer(null)}>Skip the rest</Button>}
        </div>
      </div>
    </>
  )
}

function ActionItems({
  prompt,
  onAnswer,
}: {
  prompt: Extract<PromptOnWire, { kind: 'multiselect' }>
  onAnswer: (answer: string[]) => void
}) {
  const options = prompt.prompt.options
  const [picked, setPicked] = useState<Set<string>>(() => new Set(prompt.prompt.initial ?? []))
  const toggle = (value: string) =>
    setPicked((p) => {
      const next = new Set(p)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
  return (
    <Block head="Action items" mini={`${options.length} from the summary`}>
      <div className="sky-lead" style={{ marginBottom: 6 }}>
        {prompt.prompt.message.replace(/\s*\(.*\)\s*$/, '')}
      </div>
      {options.map((o) => {
        const on = picked.has(o.value)
        const [mine, dest] =
          (o.hint ?? '').split(' · ').length > 1 ? [true, (o.hint ?? '').split(' · ')[1]] : [false, o.hint ?? '']
        return (
          <div key={o.value} className="sky-action">
            <button
              type="button"
              className="sky-check"
              aria-label={on ? 'Accepted' : 'Accept'}
              onClick={() => toggle(o.value)}
            >
              <span className="sky-check-box" data-on={on}>
                {on && (
                  <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                    <path
                      d="M2.5 7.5L5.5 10.5L11.5 3.5"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </span>
            </button>
            <RenderedHtml className="sky-doc-body sky-action-text sky-action-markdown" html={renderStatic(o.label)} />
            {mine && <span className="sky-action-me">me</span>}
            {dest && <span className="sky-action-dest">{dest}</span>}
          </div>
        )
      })}
      <div className="sky-form-foot">
        <Button variant="primary" onClick={() => onAnswer([...picked])}>
          Accept {picked.size}
        </Button>
        <Button onClick={() => onAnswer([])}>None</Button>
      </div>
    </Block>
  )
}

// --- action items: accept and place ------------------------------------------------

const Tick = (
  <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path
      d="M2.5 7.5L5.5 10.5L11.5 3.5"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

function sameWhen(a: PlaceWhen, b: PlaceWhen): boolean {
  return a.date === b.date && a.time === b.time
}

function ActionSource({ source }: { source: PlacePrompt['source'] }) {
  if (!source) return null
  return (
    <div className="sky-action-source">
      <div className="sky-dim">From the meeting</div>
      <a href={fileHref(source.file)} target="_blank" rel="noreferrer">
        {source.title} <span aria-hidden="true">↗</span>
      </a>
      <div className="sky-action-source-detail">{[source.when, source.who].filter(Boolean).join(' · ')}</div>
    </div>
  )
}

/**
 * Every action item the summary found, the person's own ticked, each with a
 * chip saying when it happens. The chip in the lead sentence moves every
 * row that has not been set on its own; a row's own chip sets just that row.
 * A date or time the words named arrives set (it wins over the default).
 */
function PlaceItems({
  prompt,
  onAnswer,
}: {
  prompt: Extract<PromptOnWire, { kind: 'place' }>
  onAnswer: (answer: PlaceAnswer) => void
}) {
  const p = prompt.prompt
  const editable = p.editable === true
  const [items, setItems] = useState<PlaceItem[]>(p.items)
  const nextItem = useRef(0)
  const [picked, setPicked] = useState<Set<string>>(() => new Set(p.initial))
  const [fallback, setFallback] = useState<PlaceWhen>(p.fallback)
  const [chosen, setChosen] = useState<Map<string, PlaceWhen>>(() => {
    const set = new Map<string, PlaceWhen>()
    for (const item of p.items) if (!sameWhen(item.when, p.fallback)) set.set(item.value, item.when)
    return set
  })
  const whenOf = (item: PlaceItem) => chosen.get(item.value) ?? fallback
  const toggle = (value: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
  const choose = (value: string, when: PlaceWhen) => setChosen((prev) => new Map(prev).set(value, when))
  const add = () => {
    // Temporary form identity only; the saved content is a bullet in the meeting notes.
    const value = `new-${++nextItem.current}`
    setItems((prev) => [...prev, { value, label: '', mine: true, when: fallback }])
    setPicked((prev) => new Set(prev).add(value))
  }
  const remove = (value: string) => {
    setItems((prev) => prev.filter((item) => item.value !== value))
    setPicked((prev) => {
      const next = new Set(prev)
      next.delete(value)
      return next
    })
  }
  const validItems = items.filter((item) => item.label.trim())
  const invalid = items.some((item) => !item.label.trim() && !item.value.startsWith('new-'))
  const edited = items.some(
    (item) => item.label.trim() && item.label !== p.items.find((i) => i.value === item.value)?.label,
  )
  const submit = (accept: boolean) => {
    // An import already waiting on an older server still expects only ticked
    // values. Never send its unchecked rows as if they were accepted tasks.
    if (!editable) {
      onAnswer(accept ? ticked.map((item) => ({ value: item.value, when: whenOf(item) })) : [])
      return
    }
    onAnswer(
      validItems.map((item) => ({
        value: item.value,
        label: item.label.trim(),
        when: whenOf(item),
        accepted: accept && picked.has(item.value),
      })),
    )
  }

  const ticked = validItems.filter((item) => picked.has(item.value))
  const tally = new Map<string, { label: string; count: number }>()
  for (const item of ticked) {
    const when = whenOf(item)
    const key = when.date ?? '~'
    const label = when.date === null ? 'Next' : dayLabel(when.date, p.today)
    tally.set(key, { label, count: (tally.get(key)?.count ?? 0) + 1 })
  }
  const tallied = [...tally.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, t]) => t)
  const shared = { today: p.today, createdThrough: p.createdThrough, waiting: p.waiting }

  return (
    <Block
      head="Action items"
      mini={`${p.items.length} from the summary${items.length > p.items.length ? ` · ${items.length - p.items.length} added` : ''}`}
    >
      <ActionSource source={p.source} />
      <div
        className="sky-lead"
        style={{ marginBottom: 6, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 8px' }}
      >
        <span>Tick what you'll own. Ticked items go to</span>
        <WhenChip when={fallback} lead onChange={setFallback} {...shared} />
        <span>unless a row says otherwise.</span>
      </div>
      {editable && (
        <div className="sky-action-help">
          Edit any description or add an item. Changes save to the meeting notes, including items you leave unticked.
        </div>
      )}
      {items.length === 0 && (
        <p className="sky-lead">No action items were found. Add anything you want to follow up on.</p>
      )}
      {items.map((item, index) => {
        const on = picked.has(item.value)
        return (
          <div key={item.value} className="sky-action sky-action-place">
            <button
              type="button"
              className="sky-check"
              role="checkbox"
              aria-checked={on}
              aria-label={`Accept action item ${index + 1}`}
              onClick={() => toggle(item.value)}
            >
              <span className="sky-check-box" data-on={on}>
                {on && Tick}
              </span>
            </button>
            {editable ? (
              <ActionItemEditor
                label={`Action item ${index + 1}`}
                value={item.label}
                autoFocus={item.value.startsWith('new-')}
                onChange={(label) => {
                  setItems((prev) => prev.map((row) => (row.value === item.value ? { ...row, label } : row)))
                }}
                error={!item.label.trim() && !item.value.startsWith('new-') ? 'Add a description.' : undefined}
              />
            ) : (
              <RenderedHtml
                className="sky-doc-body sky-action-text sky-action-markdown"
                html={renderStatic(item.label)}
              />
            )}
            <div className="sky-action-controls">
              {item.mine && <span className="sky-action-me">me</span>}
              <WhenChip
                when={whenOf(item)}
                quiet={!chosen.has(item.value)}
                off={!on}
                itemText={item.label}
                onChange={(when) => choose(item.value, when)}
                {...shared}
              />
              {item.value.startsWith('new-') && (
                <ActionIcon aria-label={`Remove new action item ${index + 1}`} onClick={() => remove(item.value)}>
                  ×
                </ActionIcon>
              )}
            </div>
          </div>
        )
      })}
      {editable && (
        <Button variant="primary-quiet" onClick={add}>
          + Add action item
        </Button>
      )}
      <div className="sky-form-foot">
        <Button variant="primary" disabled={invalid} onClick={() => submit(true)}>
          {ticked.length > 0 ? `Accept ${ticked.length}` : edited ? 'Save changes' : 'Done'}
        </Button>
        {ticked.length > 0 && (
          <Button disabled={invalid} onClick={() => submit(false)}>
            {edited ? 'Save without adding tasks' : 'None'}
          </Button>
        )}
        {tallied.length > 0 && (
          <span className="sky-dim">{tallied.map((t) => `${t.label} ${t.count}`).join(' · ')}</span>
        )}
      </div>
    </Block>
  )
}

/** The chip that says when an item happens; a menu under it on a desk, a sheet on a phone. */
function WhenChip({
  when,
  today,
  createdThrough,
  waiting,
  quiet = false,
  off = false,
  lead = false,
  itemText,
  onChange,
}: {
  when: PlaceWhen
  today: string
  createdThrough: string | null
  waiting: number
  quiet?: boolean
  off?: boolean
  lead?: boolean
  itemText?: string
  onChange: (when: PlaceWhen) => void
}) {
  const [open, setOpen] = useState(false)
  const phone = useMediaQuery('(max-width: 900px)') ?? false
  const day = when.date === null ? 'Next' : dayLabel(when.date, today)
  const button = (
    <button
      type="button"
      className={`sky-place-chip${lead ? ' sky-place-chip-lead' : ''}`}
      data-quiet={quiet || undefined}
      data-off={off || undefined}
      data-open={open || undefined}
      aria-label={`When: ${placeLabel(when, today)}`}
      onClick={() => setOpen((o) => !o)}
    >
      {day}
      {when.time && <span className="sky-place-chip-sub">· {when.time}</span>}
      <svg className="sky-place-chip-chev" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M3 4.5L6 7.5L9 4.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  )
  const menu = (
    <WhenMenu
      when={when}
      today={today}
      createdThrough={createdThrough}
      waiting={waiting}
      onChange={onChange}
      onDone={() => setOpen(false)}
    />
  )
  if (phone) {
    return (
      <>
        {button}
        <Drawer
          opened={open}
          onClose={() => setOpen(false)}
          position="bottom"
          size="auto"
          withCloseButton={false}
          padding="var(--sky-space-3)"
        >
          <div className="sky-sheet">
            <div className="sky-sheet-handle" />
            {itemText && <div className="sky-sheet-for">{itemText}</div>}
            {menu}
          </div>
        </Drawer>
      </>
    )
  }
  return (
    <Popover
      opened={open}
      onChange={setOpen}
      position="bottom-end"
      offset={6}
      withinPortal
      shadow="none"
      styles={{
        dropdown: {
          padding: 0,
          border: '1px solid var(--sky-border-soft)',
          borderRadius: 11,
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.12)',
          background: 'var(--sky-card)',
        },
      }}
    >
      <Popover.Target>{button}</Popover.Target>
      <Popover.Dropdown>{menu}</Popover.Dropdown>
    </Popover>
  )
}

const MenuTick = (
  <svg className="sky-place-menu-tick" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 8.5L6.5 12L13 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

/**
 * Today, Tomorrow, the rest of this week by name, another day, a time, and
 * Next. Picking a day keeps the time the item had; a time makes the day a
 * Commitment; Next drops both.
 */
function WhenMenu({
  when,
  today,
  createdThrough,
  waiting,
  onChange,
  onDone,
}: {
  when: PlaceWhen
  today: string
  createdThrough: string | null
  waiting: number
  onChange: (when: PlaceWhen) => void
  onDone: () => void
}) {
  const tomorrow = new PlainDate(today).addDays(1).ymd
  const named = new Set([today, tomorrow, ...restOfWeek(today)])
  const [otherDay, setOtherDay] = useState(when.date !== null && !named.has(when.date))
  const [atTime, setAtTime] = useState(when.time !== null)
  const [timeText, setTimeText] = useState(when.time ?? '')
  const days = [
    { date: today, label: 'Today', sub: shortDate(today) },
    { date: tomorrow, label: 'Tomorrow', sub: shortDate(tomorrow) },
    ...restOfWeek(today).map((date) => ({ date, label: weekdayName(date), sub: shortDate(date).slice(4) })),
  ]
  const pickDay = (date: string) => {
    onChange({ date, time: when.time })
    onDone()
  }
  const commitTime = () => {
    const time = normalizeClock(timeText)
    if (time && when.date !== null) onChange({ date: when.date, time })
    else setTimeText(when.time ?? '')
  }
  const beyond = when.date !== null && (createdThrough === null || when.date > createdThrough)

  return (
    <div className="sky-place-menu">
      {days.map((d) => (
        <button
          key={d.date}
          type="button"
          className="sky-place-menu-row"
          data-on={when.date === d.date}
          onClick={() => pickDay(d.date)}
        >
          {d.label}
          {when.date === d.date && MenuTick}
          <span className="sky-place-menu-sub">{d.sub}</span>
        </button>
      ))}
      {otherDay ? (
        <div className="sky-place-menu-field">
          <span>On</span>
          <input
            type="date"
            className="sky-when-input"
            min={today}
            value={when.date ?? ''}
            onChange={(e) => e.target.value && onChange({ date: e.target.value, time: when.time })}
          />
          {beyond && (
            <span className="sky-place-menu-hint">Its week isn't created yet. It lands on the day when it is.</span>
          )}
        </div>
      ) : (
        <button type="button" className="sky-place-menu-row" onClick={() => setOtherDay(true)}>
          Another day…
        </button>
      )}
      {when.date !== null &&
        (atTime ? (
          <div className="sky-place-menu-field">
            <span>At</span>
            <input
              className="sky-when-input"
              placeholder="9:30"
              value={timeText}
              autoFocus={when.time === null}
              onChange={(e) => setTimeText(e.target.value)}
              onBlur={commitTime}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitTime()
                  onDone()
                }
              }}
            />
            <button
              type="button"
              className="sky-place-menu-clear"
              onClick={() => {
                onChange({ date: when.date, time: null })
                setTimeText('')
                setAtTime(false)
              }}
            >
              clear
            </button>
            <span className="sky-place-menu-hint">
              A time makes it a Commitment on that day. Without one it's a Todo.
            </span>
          </div>
        ) : (
          <button type="button" className="sky-place-menu-row" onClick={() => setAtTime(true)}>
            At a time…<span className="sky-place-menu-sub">makes it a Commitment</span>
          </button>
        ))}
      <div className="sky-place-menu-sep" />
      <button
        type="button"
        className="sky-place-menu-row"
        data-on={when.date === null}
        data-dim
        onClick={() => {
          onChange({ date: null, time: null })
          onDone()
        }}
      >
        Next
        {when.date === null && MenuTick}
        <span className="sky-place-menu-sub">the list · {waiting} waiting</span>
      </button>
    </div>
  )
}

/** Where the accepted items went, grouped by day, with the failures the ledger reported. */
function Placed({ placed, lines }: { placed: NonNullable<Derived['placed']>; lines: string[] }) {
  const p = placed.prompt.prompt
  const items = new Map(p.items.map((item) => [item.value, item]))
  const failed = new Map<string, string>()
  for (const line of lines) {
    const m = line.trim().match(/^✗ (.+?) — (.+)$/)
    if (m) failed.set(m[1], m[2])
  }
  interface Group {
    key: string
    when: PlaceWhen
    rows: { text: string; time: string | null; problem: string | null }[]
  }
  const groups = new Map<string, Group>()
  for (const a of placed.answer) {
    if (a.accepted === false) continue
    const item = items.get(a.value)
    const label = a.label ?? item?.label
    if (!label) continue
    const key = a.when.date ?? 'next'
    const group = groups.get(key) ?? { key, when: { date: a.when.date, time: null }, rows: [] }
    group.rows.push({ text: label, time: a.when.time, problem: failed.get(label) ?? null })
    groups.set(key, group)
  }
  const ordered = [...groups.values()].sort((a, b) => (a.when.date ?? '9').localeCompare(b.when.date ?? '9'))
  const nextCount = groups.get('next')?.rows.length ?? 0
  const acceptedCount = placed.answer.filter((a) => a.accepted !== false).length
  const total = new Set([...p.items.map((item) => item.value), ...placed.answer.map((a) => a.value)]).size
  const declined = total - acceptedCount

  const describe = (g: Group): { label: string; sub: string; href: string; open: string } => {
    if (g.when.date === null) {
      return {
        label: 'Next',
        sub: `the list · now ${p.waiting + nextCount} waiting`,
        href: fileHref('time/next-professional.md'),
        open: 'Open the list',
      }
    }
    const where = placeWhere({ date: g.when.date, time: g.rows[0]?.time ?? null }, p.createdThrough)
    if (where === 'schedule') {
      return {
        label: dayLabel(g.when.date, p.today),
        sub: "its week isn't created yet · lands on the day when it is",
        href: fileHref('time/schedule-professional.md'),
        open: 'See the schedule',
      }
    }
    const lists = new Set(g.rows.map((r) => (r.time ? 'Commitments' : 'Todos')))
    const which = lists.size === 2 ? 'Todos and Commitments' : [...lists][0]
    const label = dayLabel(g.when.date, p.today)
    return {
      label,
      // "Today · Wed 11 Mar · Todos"; a named day already says its date
      sub: label === 'Today' || label === 'Tomorrow' ? `${shortDate(g.when.date)} · ${which}` : which,
      href: g.when.date === p.today ? '/' : `/${g.when.date}`,
      open: g.when.date === p.today ? 'Open the day' : `Open ${weekdayName(g.when.date)}`,
    }
  }

  return (
    <Block head="Action items" mini={`${acceptedCount} accepted · ${declined} stay in the notes`}>
      <ActionSource source={p.source} />
      {acceptedCount === 0 && <p className="sky-lead">No tasks added.</p>}
      <div className="sky-placed">
        {ordered.map((g) => {
          const d = describe(g)
          return (
            <div key={g.key} className="sky-placed-group">
              <div className="sky-placed-head">
                {d.label}
                <span className="sky-placed-sub">{d.sub}</span>
                <a className="sky-placed-open" href={d.href}>
                  {d.open} ›
                </a>
              </div>
              {g.rows.map((row) => (
                <div key={row.text} className="sky-placed-item">
                  <span className="sky-check-box" data-on={row.problem === null}>
                    {row.problem === null && Tick}
                  </span>
                  <div className="sky-placed-description">
                    {row.time && <span className="sky-placed-time">{row.time} › </span>}
                    <RenderedHtml className="sky-doc-body sky-action-markdown" html={renderStatic(row.text)} />
                    {row.problem && <span className="sky-placed-fail"> · didn't land: {row.problem}</span>}
                  </div>
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </Block>
  )
}

function Choice({
  prompt,
  onAnswer,
}: {
  prompt: Extract<PromptOnWire, { kind: 'select' | 'confirm' }>
  onAnswer: (answer: unknown) => void
}) {
  return (
    <Block head={prompt.prompt.message}>
      <div className="sky-pills">
        {prompt.kind === 'confirm' ? (
          <>
            <Button variant="primary" onClick={() => onAnswer(true)}>
              Yes
            </Button>
            <Button onClick={() => onAnswer(false)}>No</Button>
          </>
        ) : (
          prompt.prompt.options.map((o) => (
            <Button key={o.value} onClick={() => onAnswer(o.value)}>
              {o.label}
            </Button>
          ))
        )}
      </div>
    </Block>
  )
}

// --- what was filed ------------------------------------------------------------

/** The filed document's front matter, editable through the explorer's own rail. */
function FiledDetails({ file }: { file: string }) {
  const [doc, setDoc] = useState<{ content: string; version: number } | null>(null)
  const docRef = useRef<{ content: string; version: number } | null>(null)
  const saveQueue = useRef<Promise<void>>(Promise.resolve())
  const [saveError, setSaveError] = useState<string | null>(null)
  const encoded = file.split('/').map(encodeURIComponent).join('/')
  const encodedRef = useRef(encoded)
  encodedRef.current = encoded
  useEffect(() => {
    let alive = true
    docRef.current = null
    setDoc(null)
    setSaveError(null)
    fetch(`/docs/_api/content/${encoded}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        if (!alive || !b) return
        const loaded = b as { content: string; version: number }
        docRef.current = loaded
        setDoc(loaded)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [encoded])
  const split = useMemo(() => splitFrontmatter(doc?.content ?? ''), [doc?.content])
  const save = (text: string | null) => {
    const target = encoded
    const task = saveQueue.current
      .catch(() => {})
      .then(async () => {
        const current = docRef.current
        if (!current || encodedRef.current !== target) return
        setSaveError(null)
        const content = joinFrontmatter(text, splitFrontmatter(current.content).body)
        const r = await fetch(`/docs/_api/content/${target}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content, version: current.version }),
        })
        const b = (await r.json().catch(() => ({}))) as { version?: number; message?: string }
        if (!r.ok || b.version === undefined)
          throw new Error(b.message ?? 'Could not save the changes. Open the record and try again.')
        if (encodedRef.current !== target) return
        const next = { content, version: b.version }
        docRef.current = next
        setDoc(next)
      })
    saveQueue.current = task
    return task
  }
  const state = useFrontmatter(
    doc ? split.frontmatter : null,
    file,
    doc ? (text) => void save(text).catch((error: Error) => setSaveError(error.message)) : undefined,
  )
  if (!doc) return null
  return (
    <Block head="Details" mini="the file's front matter">
      <div className="sky-lead" style={{ marginBottom: 8 }}>
        Edit the saved details. Changes write to the file.
      </div>
      <DocumentRail state={state} file={file} outline={[]} />
      {saveError && (
        <p role="alert" className="sky-rail-problem">
          {saveError}
        </p>
      )}
    </Block>
  )
}

/** The filed document, rendered the way the explorer renders it. */
function FiledDoc({ file }: { file: string }) {
  const [html, setHtml] = useState<string | null>(null)
  useEffect(() => {
    fetch(`/explorer/_api/doc?path=${encodeURIComponent(file)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => b && setHtml((b as { html: string }).html))
      .catch(() => {})
  }, [file])
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (ref.current && html !== null) ref.current.innerHTML = html
  }, [html])
  if (html === null) return null
  return (
    <div className="sky-filed-doc sky-doc">
      <div className="sky-doc-body" ref={ref} />
    </div>
  )
}

/** Why a drop opened this import: what was dropped, by a name the person knows, and what happened instead. */
function droppedAgainLine(job: ImportJob): string {
  const files = job.files ?? [job.file]
  const what = job.readback.source === 'selection' ? 'this text' : files.length > 1 ? 'these files' : files[0].name
  const was = files.length > 1 ? 'They were' : 'It was'
  return `You dropped ${what} again. ${was} already importing, so Sky opened this import instead of starting a second one.`
}

export function ImportMain({
  id,
  back,
  onStartAgain,
  droppedAgain = false,
}: {
  id: string
  back: { label: string; onClick: () => void }
  onStartAgain: (job: ImportJob) => void
  /** Its file was dropped again, and the page came here in place of a second import */
  droppedAgain?: boolean
}) {
  const { job, events, missing, refresh } = useImportFeed(id)
  useEffect(() => {
    document.title = `sky · ${job?.title ?? 'Import'}`
  }, [job?.title])
  const [undoing, setUndoing] = useState(false)
  const [undoError, setUndoError] = useState<string | null>(null)
  const [openingJournals, setOpeningJournals] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)
  const openJournals = async () => {
    setOpeningJournals(true)
    setOpenError(null)
    try {
      await openJournalTabs(id)
    } catch (error) {
      setOpenError((error as Error).message)
    } finally {
      setOpeningJournals(false)
    }
  }
  const undoAudio = async () => {
    setUndoing(true)
    setUndoError(null)
    try {
      await post(`/import/${id}/undo`, {})
      refresh()
    } catch (error) {
      setUndoError((error as Error).message)
    } finally {
      setUndoing(false)
    }
  }
  const d = useMemo(() => derive(events), [events])
  const [history, setHistory] = useState<{ question: string; answer: string }[]>([])
  const startedAt = useMemo(() => {
    const last = events.at(-1)
    return last ? Date.now() : null
    // The clock restarts with every event: it measures the current silence.
  }, [events])
  const scrollRef = useRef<HTMLDivElement>(null)

  const answer = async (prompt: PromptOnWire, value: unknown) => {
    if (prompt.kind === 'text') {
      setHistory((h) => [
        ...h,
        { question: prompt.prompt.message.replace(/\s*\(.*\)\s*$/, ''), answer: String(value ?? '') },
      ])
    }
    if (job?.stage?.id === 'journal-types') expectJournalTabs(id)
    await post(`/import/${id}/answer`, { promptId: prompt.id, answer: value })
  }
  const cancel = () => void post(`/import/${id}/cancel`, {}).catch(() => {})
  const remove = () =>
    void post(`/import/${id}/remove`, {})
      .then(() => back.onClick())
      .catch(() => {})

  if (missing) {
    return (
      <div className="sky-main sky-import">
        <header className="sky-head">
          <Button size="sm" onClick={back.onClick}>
            ‹ {back.label}
          </Button>
          <span className="sky-title">Import</span>
        </header>
        <div className="sky-scroll">
          <div className="sky-col">
            <div className="sky-blank" style={{ height: 'auto', padding: '24px 0' }}>
              <p>There is no import here any more.</p>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const steps = job && job.state !== 'new' ? ladder(job, d) : null
  const pending = job && job.state === 'needs-you' ? d.pending : null
  const journalFiles = job?.fields?.kind === 'journal' && job.result ? (job.result.files ?? [job.result.file]) : null
  const busy = job?.state === 'running' || job?.state === 'needs-you'

  return (
    <div className="sky-main sky-import">
      <header className="sky-head">
        <Button size="sm" onClick={back.onClick}>
          ‹ {back.label}
        </Button>
        <span className="sky-title">{job?.title ?? 'Import'}</span>
        <nav className="sky-tabs">
          {busy && (
            <Button size="sm" onClick={cancel}>
              Cancel
            </Button>
          )}
          {journalFiles ? (
            <Button size="sm" variant="primary" disabled={openingJournals} onClick={() => void openJournals()}>
              Open journals
            </Button>
          ) : (
            job?.result && (
              <Button size="sm" variant="primary" component="a" href={fileHref(job.result.file)}>
                {isAttachmentNote(job.readback.source, job.fields?.kind) ? 'Open note' : 'Open it'}
              </Button>
            )
          )}
          {(job?.state === 'failed' || job?.state === 'cancelled') && (
            <>
              {!job.readback.refusal && (
                <Button size="sm" variant="primary" onClick={() => onStartAgain(job)}>
                  {isAttachmentNote(job.readback.source, job.fields?.kind)
                    ? job.readback.source === 'image'
                      ? 'Retry reading'
                      : 'Retry summary'
                    : 'Start again'}
                </Button>
              )}
              <Button size="sm" onClick={remove}>
                Remove
              </Button>
            </>
          )}
        </nav>
      </header>
      <div className="sky-scroll" ref={scrollRef}>
        <div className="sky-col" style={{ gap: 26 }}>
          {droppedAgain && job && (
            <div className="sky-lead" role="status">
              {droppedAgainLine(job)}
            </div>
          )}
          {job && steps && <Ladder steps={steps} />}
          {job && !job.readback.refusal && (job.state !== 'done' || job.linkError) && <ImportLinks job={job} />}
          {job?.state === 'new' && (
            <Block head="Not started" mini={job.readback.summary}>
              <div className="sky-lead">This file is waiting for a Start.</div>
              <div className="sky-form-foot">
                <Button variant="primary" onClick={() => onStartAgain(job)}>
                  Start
                </Button>
                <Button onClick={remove}>Remove</Button>
              </div>
            </Block>
          )}
          {pending?.kind === 'form' && (
            <ReviewForm prompt={pending} onAnswer={(a) => void answer(pending, a).catch(() => refresh())} />
          )}
          {pending?.kind === 'text' && job && (
            <CorrectionsExchange
              prompt={pending}
              d={d}
              job={job}
              history={history}
              onAnswer={(a) => void answer(pending, a).catch(() => refresh())}
            />
          )}
          {pending?.kind === 'multiselect-at' && (
            <Fragment key={pending.id}>
              <JournalTypesReview prompt={pending.prompt} onAnswer={(choice) => answer(pending, choice)} />
            </Fragment>
          )}
          {pending?.kind === 'multiselect' && (
            <ActionItems prompt={pending} onAnswer={(a) => void answer(pending, a).catch(() => refresh())} />
          )}
          {pending?.kind === 'place' && (
            <Fragment key={pending.id}>
              <PlaceItems prompt={pending} onAnswer={(a) => void answer(pending, a).catch(() => refresh())} />
            </Fragment>
          )}
          {(pending?.kind === 'select' || pending?.kind === 'confirm') && (
            <Choice prompt={pending} onAnswer={(a) => void answer(pending, a).catch(() => refresh())} />
          )}
          {job && job.state === 'running' && <LiveBlock job={job} d={d} startedAt={startedAt} />}
          {job && job.state === 'needs-you' && !pending && <LiveBlock job={job} d={d} startedAt={startedAt} />}
          {job?.state === 'done' && (
            <>
              <div className="sky-condensed" data-tone="done">
                —{' '}
                {job.undone
                  ? 'audio addition undone'
                  : job.fields?.appendTo
                    ? job.audioAdded === 0
                      ? 'audio already in conversation'
                      : 'added to conversation'
                    : 'filed'}
                {job.result ? ` · ${job.result.file}` : ''} —
              </div>
              {job.canUndo && (
                <Button onClick={() => void undoAudio()} disabled={undoing}>
                  {undoing ? 'Undoing…' : 'Undo audio addition'}
                </Button>
              )}
              {undoError && <p role="alert">{undoError}</p>}
              {job.sourceTrash && (
                <SourceTrashNotice jobId={job.id} sourceTrash={job.sourceTrash} onRestored={refresh} />
              )}
              {d.placed && <Placed placed={d.placed} lines={d.lines} />}
              {journalFiles && (
                <Block head="Journals" mini={`${journalFiles.length} saved`}>
                  <ul className="sky-journal-results">
                    {journalFiles.map((file) => (
                      <li key={file}>
                        <a href={fileHref(file)} target="_blank" rel="noopener">
                          {file
                            .split('/')
                            .at(-1)
                            ?.replace(/\.md$/, '')
                            .replace(/^\d{4}-\d{2}-\d{2}_\d{6}_/, '')
                            .replaceAll('-', ' ')}{' '}
                          ↗
                        </a>
                      </li>
                    ))}
                  </ul>
                  <div className="sky-lead">Open journals opens each entry in a separate browser tab.</div>
                  {openError && <div role="alert">{openError}</div>}
                </Block>
              )}
              {job.result && !journalFiles && (
                <Fragment key={`file:${job.undone}`}>
                  <FiledDetails file={job.result.file} />
                  <FiledDoc file={job.result.file} />
                </Fragment>
              )}
              {!job.result && <div className="sky-lead">Filed. The day has it.</div>}
            </>
          )}
          {(job?.state === 'failed' || job?.state === 'cancelled') && (
            <Block head={job.state === 'failed' ? "It didn't finish" : 'Cancelled'}>
              <div className="sky-lead">{job.error ?? job.line}</div>
              {job.sourceTrash && (
                <SourceTrashNotice jobId={job.id} sourceTrash={job.sourceTrash} onRestored={refresh} />
              )}
              {d.lines.length > 0 && (
                <div className="sky-log" style={{ marginTop: 12 }}>
                  {d.lines.slice(-12).join('\n')}
                </div>
              )}
            </Block>
          )}
        </div>
      </div>
    </div>
  )
}
