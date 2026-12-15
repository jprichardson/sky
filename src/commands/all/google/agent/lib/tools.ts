import { readFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { generateText, jsonSchema } from 'ai'
import type { DocBatchResult } from '#lib/google/docs.ts'
import { docSnapshots } from '#lib/google/docSnapshots.ts'
import type { DocSnapshotStore } from '#lib/google/docSnapshots.ts'
import {
  MAX_IMAGE_BYTES,
  RESTYLE_ROLES,
  WORKSPACE_MIME,
  batchUpdateDoc,
  batchUpdateSlides,
  batchUpdateSpreadsheet,
  composeSlides,
  conversionTarget,
  copyFile,
  createComment,
  createReply,
  deleteComment,
  describeRestyleSpec,
  listComments,
  listDocSuggestionIds,
  listDocSuggestions,
  listDocTabs,
  shareFile,
  createDocFromMarkdown,
  createPresentation,
  createSpreadsheet,
  csvToValues,
  driveImageUrl,
  exportFileBytes,
  extractChartIds,
  getDocTabTexts,
  getElementAnchor,
  getFile,
  getPresentationOutline,
  getSpreadsheetOutline,
  getValues,
  parseGoogleUrl,
  presentationUrl,
  renameFile,
  replaceFileWithMarkdown,
  restyleDoc,
  searchFiles,
  setValues,
  sniffImageMime,
  spreadsheetUrl,
  twinProperties,
  uploadFile,
  uploadedSpreadsheetFormat,
  validateDocsRequests,
  validateRestyleSpec,
  validateSheetsRequests,
  validateSlidesRequests,
  workspaceKind,
} from '#lib/google/mod.ts'
import type {
  DeckSpec,
  DriveFile,
  GoogleClient,
  ParsedGoogleUrl,
  RestyleSpec,
  StyleSpec,
  WorkspaceKind,
} from '#lib/google/mod.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { RepetitionGuard, guardTools } from '#shared/models/Chat/ChatEngine/repetitionGuard.ts'
import { readComments, type CommentReadOptions } from '../../lib/readComments.ts'
import { readWorkspaceFile } from '../../lib/readWorkspaceFile.ts'
import type { WorkspaceReadRequest } from '../../lib/readWorkspaceFile.ts'
import {
  addDocsComment,
  addSheetsComment,
  addSlidesComment,
  normalizeCommentText,
  plainCommentNeedle,
} from './browserComments.ts'
import { suggestDocsEdit, suggestionAsListed, wrongSuggestion } from './browserSuggestions.ts'
import { applyCreationStyle } from './createDocStyle.ts'
import { DocumentCopies } from './documentCopies.ts'
import {
  SLIDE_REVIEW_CONCURRENCY,
  inspectListProblem,
  mapConcurrent,
  renderSlide,
  reviewSlide,
  reviewSlidesAfterWrite,
} from './slideReview.ts'
import type { SlideReview } from './slideReview.ts'
import { svgToPng, validateSvgSource } from './svgToPng.ts'

export interface MissionFile {
  id: string
  title: string
  url?: string
  kind?: WorkspaceKind
  action: 'created' | 'updated' | 'read'
}

/** restyle_doc input: the spec plus the document it applies to. */
type RestyleInput = RestyleSpec & { fileId: string }
type ReadFileInput = WorkspaceReadRequest & { includeOutline?: boolean }
type DocReadBack = 'content' | 'contentAndOutline'
type DocBatchInput = { fileId: string; requests: Array<Record<string, unknown>>; readBack?: DocReadBack }
type SlidesBatchInput = { presentationId: string; requests: Array<Record<string, unknown>>; inspect?: string[] }
/** compose_slides input: the described slides plus the deck they go into — a new one by title, or an existing one. */
type ComposeInput = DeckSpec & { title?: string; presentationId?: string }

/** What the mission touched — drives the notebook artifact and the command result. */
export interface MissionState {
  files: MissionFile[]
  documentCopies: DocumentCopies
  /** Images staged in Drive for placement; the command deletes them when the mission ends. */
  tempUploads: Array<{ id: string; name: string }>
  /** Fires once per newly-tracked file — the command uses it to open the file in the browser. */
  onFileTracked?: (file: MissionFile) => void
}

export function createMissionState(): MissionState {
  return { files: [], tempUploads: [], documentCopies: new DocumentCopies() }
}

function track(
  state: MissionState,
  action: MissionFile['action'],
  file: { id: string; name?: string; webViewLink?: string; mimeType?: string },
): void {
  const kind = file.mimeType ? workspaceKind(file.mimeType) : undefined
  const existing = state.files.find((f) => f.id === file.id)
  if (existing) {
    if (file.name) existing.title = file.name
    if (file.webViewLink) existing.url = file.webViewLink
    if (kind) existing.kind = kind
    return
  }
  const tracked: MissionFile = { id: file.id, title: file.name ?? file.id, url: file.webViewLink, kind, action }
  state.files.push(tracked)
  state.onFileTracked?.(tracked)
}

/** Ceiling for a doc's rendered PDF sent to the vision reviewer (Anthropic's request cap is 32MB). */
const MAX_DOC_PDF_BYTES = 15 * 1024 * 1024

function toolError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  if (message.includes('must not be an Office file')) {
    return `Error: ${message} — that id is an uploaded Office file Drive stores as-is; read_file converts it to a native Google twin and returns the twin id — use that id here`
  }
  return `Error: ${message}`
}

/**
 * Hard ceiling per tool call, comfortably above the slowest legitimate tool
 * (an anchored browser comment ≈ 90s). A wedged call must surface as a tool
 * error the agent can route around — never freeze the mission. The stream
 * watchdog in mod.ts relies on this: every tool call produces SOME result
 * within this window, so a longer silence can only mean a dead model stream.
 */
const TOOL_TIMEOUT_MS = 180_000

function withToolTimeouts<T extends Record<string, { execute: (...a: never[]) => unknown }>>(
  tools: T,
  log: (line: string) => void,
): T {
  for (const [name, tool] of Object.entries(tools)) {
    const execute = tool.execute as (...a: unknown[]) => Promise<unknown>
    tool.execute = (async (...a: unknown[]) => {
      const run = execute(...a)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          run,
          new Promise<string>((resolve) => {
            timer = setTimeout(() => {
              log(`${name} timed out after ${TOOL_TIMEOUT_MS / 60_000} minutes — continuing without it`)
              resolve(
                `Error: ${name} did not finish within ${TOOL_TIMEOUT_MS / 60_000} minutes (network stall). It may still have partially completed — verify its effect before retrying once, and if it stalls again fall back and continue the mission.`,
              )
            }, TOOL_TIMEOUT_MS)
          }),
        ])
      } finally {
        clearTimeout(timer)
        // The losing branch keeps running detached; keep its rejection quiet.
        void run.catch(() => undefined)
      }
    }) as typeof tool.execute
  }
  return tools
}

/**
 * The inner toolset of the workspace agent. Every tool logs a one-line
 * humanized status through `log` — the live progress feed the user watches.
 */
export function createAgentTools(deps: {
  client: GoogleClient
  target?: ParsedGoogleUrl
  log: (line: string) => void
  state: MissionState
  /** The mission's resolved model and options, shared by all visual reviews. */
  missionModel: ResolvedModel
  /** Vision reviewer instructions for inspect_slide_visually. */
  critiquePrompt: string
  /** Vision reviewer instructions for inspect_deck_visually (cross-slide consistency). */
  deckCritiquePrompt: string
  /** Vision reviewer instructions for inspect_doc_visually (PDF page review). */
  docCritiquePrompt: string
  snapshots?: DocSnapshotStore
  /** The editor flow behind suggest_doc_edit; tests stand in for the browser. */
  suggestEdit?: typeof suggestDocsEdit
}) {
  const { client, log, state, missionModel, critiquePrompt, deckCritiquePrompt, docCritiquePrompt } = deps

  const snapshots = deps.snapshots ?? docSnapshots
  const suggestEdit = deps.suggestEdit ?? suggestDocsEdit
  const docRevisions = new Map<string, { file: DriveFile; revisionId?: string }>()
  // A deck's styles and images are written once; later compose_slides calls on it reuse them.
  const deckLooks = new Map<string, { styles: Record<string, StyleSpec>; images: Record<string, string> }>()

  const readMissionFile = async ({ fileId, offset, tabId, version, pageToken, includeOutline }: ReadFileInput) => {
    try {
      const checkpoint = state.documentCopies.checkpoint()
      const ref = parseGoogleUrl(fileId) ?? { fileId }
      const resourceKey = ref.resourceKey ?? (ref.fileId === deps.target?.fileId ? deps.target.resourceKey : undefined)
      const outcome = await readWorkspaceFile(
        client,
        { ...ref, offset, tabId: tabId ?? ref.tabId, version, pageToken, resourceKey },
        {
          snapshots,
          forEditing: true,
          onConverted: (source, twin, created) => {
            if (created) track(state, 'created', twin)
            const kind = workspaceKind(twin.mimeType)
            log(
              created
                ? `Converted "${source.name}" to a native ${kind} — ${twin.webViewLink ?? twin.id}`
                : `Reading "${source.name}" through its native ${kind} twin — ${twin.webViewLink ?? twin.id}`,
            )
          },
        },
      )
      if (!outcome.ok) return `Error: ${outcome.message}`
      const { read } = outcome
      if (read.kind === 'folder') {
        log(`Listed "${read.name}" (${read.children.length} items${read.next ? ', more available' : ''})`)
        return read
      }
      if (read.snapshot) state.documentCopies.observe(read.snapshot, checkpoint)
      const { file, kind, page } = read
      if (kind === 'doc') docRevisions.set(file.id, { file, revisionId: read.revisionId })
      if (state.files.some((tracked) => tracked.id === file.id)) track(state, 'read', file)
      const result: Record<string, unknown> = { id: file.id, name: file.name, kind, content: read.content }
      const notes: string[] = []
      if (read.version) result.version = read.version
      if (includeOutline && read.snapshot) result.outline = read.snapshot.outline
      if (read.convertedFrom) {
        const source = read.convertedFrom
        result.sourceId = source.id
        result.twin = { id: file.id, name: file.name, url: file.webViewLink, created: read.twinCreated }
        notes.push(
          `"${source.name}" is an uploaded file Drive stores as-is; this content is its native Google ${kind} twin "${file.name}" (${read.twinCreated ? 'converted just now' : 'converted earlier from this same revision, reused'}${read.supersededTwin ? `; an older twin ${read.supersededTwin.webViewLink ?? read.supersededTwin.id} predates the source's latest change and was left in place` : ''}). Use the twin id ${file.id} for values, outlines and edits. To read the original file's Drive discussion, pass ${source.id} to list_comments. Report the twin's URL alongside the original.`,
        )
      }
      if (read.tabs) {
        result.tabs = read.tabs.map((tab) => ({ tabId: tab.tabId, title: tab.title }))
        notes.push(
          `This doc has ${read.tabs.length} tabs — the export includes all of them, each opening with its tab title as a # heading. Tab-targeted tools need the tabIds listed here.`,
        )
      }
      if (read.tab) {
        result.tabId = read.tab.tabId
        result.tabTitle = read.tab.title
      }
      if (notes.length) result.note = notes.join(' ')
      log(
        `Read "${file.name}"${read.tab ? ` tab "${read.tab.title ?? tabId}" (` : ` (${kind}, `}${page.start > 0 ? `chars ${page.start}-${page.end}` : `${page.end} chars`}${page.complete ? '' : ', more available'})`,
      )
      return result
    } catch (err) {
      return toolError(err)
    }
  }

  /** The slides a write just changed, looked at together; the feed says how they came out. */
  const reviewSlides = async (presentationId: string, slideObjectIds: string[]): Promise<SlideReview[]> => {
    const reviews = await reviewSlidesAfterWrite({
      client,
      model: missionModel,
      presentationId,
      slideObjectIds,
      instruction: critiquePrompt,
    })
    const clean = reviews.filter((review) => 'critique' in review && review.critique === 'OK').length
    const unseen = reviews.filter((review) => 'notReviewed' in review).length
    const flagged = reviews.length - clean - unseen
    log(
      `Looked at ${reviews.length} slide(s): ${clean} OK${flagged ? `, ${flagged} with issues` : ''}${unseen ? `, ${unseen} not reviewed` : ''}`,
    )
    return reviews
  }

  const tools = {
    find_files: {
      description:
        'Find Google Docs/Sheets/Slides — and uploaded Office/csv files (listed with their format as kind; read_file converts them to a native twin) — in Drive by name or content, most recently modified first. Omit query to list recent files.',
      inputSchema: jsonSchema<{ query?: string; kind?: WorkspaceKind; limit?: number }>({
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text matched against file names and content' },
          kind: { type: 'string', enum: ['doc', 'sheet', 'slides'] },
          limit: { type: 'number' },
        },
      }),
      execute: async ({ query, kind, limit }: { query?: string; kind?: WorkspaceKind; limit?: number }) => {
        try {
          const files = await searchFiles(client, { text: query, kind, limit: limit ?? 10 })
          log(`Searched Drive for ${query ? `"${query}"` : 'recent files'} — ${files.length} match(es)`)
          return files.map((f) => ({
            id: f.id,
            name: f.name,
            kind: workspaceKind(f.mimeType) ?? uploadedSpreadsheetFormat(f.mimeType) ?? f.mimeType,
            modified: f.modifiedTime,
            url: f.webViewLink,
          }))
        } catch (err) {
          return toolError(err)
        }
      },
    },

    read_file: {
      description:
        'List a Drive folder by id or URL. Follow next.pageToken with the same fileId and read relevant children by URL or id. ' +
        'Read a file from Drive: Docs as markdown, Sheets as csv (first tab), Slides as text. For Docs, includeOutline also returns headings and editing indexes from the SAME snapshot, avoiding a separate get_doc_outline call. An uploaded Office/csv/pdf file (.xlsx/.docx/.pptx…, stored as-is by Drive) is read through its native Google twin — converted on first read, reused after — and the result carries the twin id for native Workspace operations and the source id for the original Drive discussion. Long files return 40k chars per call — when the content ends with a [Truncated …] marker, call again with the offset and version it names until you have read everything the mission needs. A Doc holding several tabs exports ALL of them in order, each opening with its tab title as a # heading, and returns a tabs list mapping those titles to tabIds (needed for tab-targeted edits); pass tabId to re-read just one tab (returned as plain text, not markdown).',
      inputSchema: jsonSchema<ReadFileInput>({
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'File or folder id or Google URL' },
          pageToken: { type: 'string', description: 'Folders only: next.pageToken from the previous listing' },
          offset: { type: 'number', description: 'Character offset a truncated read told you to continue from' },
          version: {
            type: 'string',
            description: 'Docs: version from the previous page; required when continuing with offset',
          },
          tabId: { type: 'string', description: 'Docs only: read just this tab (plain text, not markdown)' },
          includeOutline: {
            type: 'boolean',
            description:
              'Docs only: include the complete document outline (all tabs) for heading indexes or structural verification. Omit on content-only reads and continuation pages.',
          },
        },
        required: ['fileId'],
      }),
      execute: (input: ReadFileInput) => readMissionFile(input),
    },

    create_doc: {
      description:
        'Create a new Google Doc from markdown and apply its starting style in the same call. The default standard preset uses Arial, 11pt body text, a heading size hierarchy, consistent heading spacing, and 36pt top/bottom and 48pt side margins. Choose none when the mission needs custom typography or margins. Returns the created id and URL even if subsequent styling fails; recover on that document instead of creating another. Still verify final content and rendered layout.',
      inputSchema: jsonSchema<{ title: string; markdown: string; stylePreset?: 'standard' | 'none' }>({
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Document title (file name in Drive)' },
          markdown: { type: 'string', description: 'Full document content as markdown' },
          stylePreset: {
            type: 'string',
            enum: ['standard', 'none'],
            description:
              'Default standard applies readable typography and margins before returning. none keeps the Drive import styles for a custom-formatting mission.',
          },
        },
        required: ['title', 'markdown'],
      }),
      execute: async ({
        title,
        markdown,
        stylePreset = 'standard',
      }: {
        title: string
        markdown: string
        stylePreset?: 'standard' | 'none'
      }) => {
        if (stylePreset !== 'standard' && stylePreset !== 'none') return 'Error: stylePreset must be standard or none'
        try {
          const file = await createDocFromMarkdown(client, { title, markdown })
          track(state, 'created', file)
          log(`Created "${file.name ?? title}" — ${file.webViewLink ?? file.id}`)
          const created = { id: file.id, name: file.name, url: file.webViewLink }
          if (stylePreset === 'none') return { ...created, style: { preset: 'none', status: 'skipped' } }
          const finishWrite = state.documentCopies.beginWrite(file.id)
          try {
            const styled = await applyCreationStyle(client, file.id, log)
            if (styled.revisionId) docRevisions.set(file.id, { file, revisionId: styled.revisionId })
            log(`Applied the standard style to "${file.name ?? title}"`)
            return { ...created, style: { preset: 'standard', status: 'applied', requests: styled.applied } }
          } catch (err) {
            docRevisions.delete(file.id)
            const warning = `The document was created, but preset styling did not finish: ${toolError(err)}. Some styling may have applied. Read and finish this document (${file.id}); do not create another copy.`
            log(warning)
            return { ...created, style: { preset: 'standard', status: 'incomplete' }, warning }
          } finally {
            finishWrite()
            await snapshots.invalidate(client, file.id)
          }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    replace_doc_content: {
      description:
        'Replace the ENTIRE content of an existing Google Doc with new markdown. Destructive — prior content remains only in Drive version history. Use solely on the mission-target document. Refuses docs with several tabs (the replacement would overwrite ALL of them) — edit those per tab with batch_update_doc instead.',
      inputSchema: jsonSchema<{ fileId: string; markdown: string }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          markdown: { type: 'string', description: 'Full replacement content as markdown' },
        },
        required: ['fileId', 'markdown'],
      }),
      execute: async ({ fileId, markdown }: { fileId: string; markdown: string }) => {
        let finishWrite: (() => void) | undefined
        try {
          const tabs = await listDocTabs(client, fileId)
          if (tabs.length > 1) {
            return `Error: this doc has ${tabs.length} tabs — replacing the whole file would overwrite ALL of them. Edit the target tab with batch_update_doc (tabId from get_doc_outline) or suggest_doc_edit instead.`
          }
          docRevisions.delete(fileId)
          finishWrite = state.documentCopies.beginWrite(fileId)
          await snapshots.invalidate(client, fileId)
          const file = await replaceFileWithMarkdown(client, fileId, markdown)
          track(state, 'updated', file)
          log(`Rewrote "${file.name ?? fileId}" — ${file.webViewLink ?? file.id}`)
          return { id: file.id, name: file.name, url: file.webViewLink }
        } catch (err) {
          return toolError(err)
        } finally {
          finishWrite?.()
        }
      },
    },

    batch_update_doc: {
      description:
        "Apply Google Docs API batchUpdate requests to a document (styling, replaceAllText, tables, headers). On the final batch, request readBack: content or contentAndOutline to receive the current content/version and optional outline in this result, avoiding a separate read_file turn. Check that readBack for correctness; a readBackError means the edit applied but its read failed — retry only the read. Range-based requests need current indexes from read_file with includeOutline or get_doc_outline. Docs with several tabs: indexes are tab-local, so set the tab's tabId inside each location/range object (requests without one hit the FIRST tab) — and replaceAllText hits ALL tabs unless scoped with tabsCriteria: {tabIds: [...]}. Tabs themselves are managed here too: addDocumentTab creates one (tabProperties: title, index), updateDocumentTabProperties renames/moves one (tabProperties + fields mask), deleteTab removes one — nonempty replies include the new tabId. Read the document before preparing edits; writes are guarded against changes since that read. Batch related changes and finish planned writing and styling before verification.",
      inputSchema: jsonSchema<DocBatchInput>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          requests: {
            type: 'array',
            items: { type: 'object' },
            description: 'Docs API request objects, one kind-key each',
          },
          readBack: {
            type: 'string',
            enum: ['content', 'contentAndOutline'],
            description:
              'Read the result after this batch completes. Use on the final batch, or when the next batch needs fresh positions. Long content is paginated with offsets/version for read_file continuation.',
          },
        },
        required: ['fileId', 'requests'],
      }),
      execute: async ({ fileId, requests, readBack }: DocBatchInput) => {
        const problem = validateDocsRequests(requests)
        if (problem) return `Error: ${problem}`
        if (readBack !== undefined && readBack !== 'content' && readBack !== 'contentAndOutline')
          return 'Error: readBack must be content or contentAndOutline'
        const observed = docRevisions.get(fileId)
        if (!observed)
          return `Error: read_file or get_doc_outline for document ${fileId} before preparing edits; no current document revision is available.`
        if (!observed.revisionId)
          return `Error: Google did not provide an editable revision for document ${fileId}. Check that ${client.email} has edit access, then read it again before editing.`
        let result: DocBatchResult
        const finishWrite = state.documentCopies.beginWrite(fileId)
        try {
          result = await batchUpdateDoc(client, fileId, requests, observed.revisionId)
          if (result.revisionId) docRevisions.set(fileId, { file: observed.file, revisionId: result.revisionId })
          else docRevisions.delete(fileId)
        } catch (err) {
          docRevisions.delete(fileId)
          return `${toolError(err)} — re-read document ${fileId} and check its current contents before preparing another batch; the document may have changed.`
        } finally {
          finishWrite()
          await snapshots.invalidate(client, fileId)
        }
        // Record the acknowledged write even if metadata or read-back fails.
        track(state, 'updated', observed.file)
        log(`Applied ${result.applied} update(s) to "${observed.file.name}"`)
        const response = {
          applied: result.applied,
          replies: result.replies.filter(
            (reply) => reply && typeof reply === 'object' && Object.keys(reply).length > 0,
          ),
        }
        if (readBack) {
          // Finish invalidation before the read so it can preserve the final
          // copy and revision instead of being discarded as overlapping a write.
          const read = await readMissionFile({ fileId, includeOutline: readBack === 'contentAndOutline' })
          if (typeof read === 'string') {
            docRevisions.delete(fileId)
            const readBackError = `The updates to "${observed.file.name}" (${fileId}) were applied, but read-back failed: ${read}. Retry read_file to verify; do not resend this batch.`
            log(readBackError)
            return { ...response, readBackError }
          }
          return { ...response, readBack: read }
        }
        try {
          track(state, 'updated', await getFile(client, fileId))
          return response
        } catch (err) {
          const warning = `The updates to "${observed.file.name}" (${fileId}) were applied, but its metadata could not be refreshed: ${toolError(err)}. Read the document to verify; do not resend this batch.`
          log(warning)
          return { ...response, warning }
        }
      },
    },

    inspect_doc_visually: {
      description:
        'Render a Google Doc to PDF and review its pages for layout/typography defects. Use for new documents and changes that may affect layout, after ALL planned writing and styling is complete. Small text/number fixes with no likely layout impact need only a read_file check. Review the completed document once; review again after fixing a visual defect or another change that could affect layout. With purpose: answers that instruction instead, including explicit visual review or diagnosis missions.',
      inputSchema: jsonSchema<{ fileId: string; purpose?: string }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          purpose: {
            type: 'string',
            description: 'Optional instruction for the look — replaces the default QA entirely',
          },
        },
        required: ['fileId'],
      }),
      execute: async ({ fileId, purpose }: { fileId: string; purpose?: string }) => {
        try {
          const file = await getFile(client, fileId)
          if (workspaceKind(file.mimeType) !== 'doc') {
            return `Error: "${file.name}" is not a Google Doc — decks are inspected via inspect_slide_visually / inspect_deck_visually`
          }
          const pdf = await exportFileBytes(client, file.id, 'application/pdf')
          if (pdf.length > MAX_DOC_PDF_BYTES) {
            return `Error: the rendered PDF is too large to review (${pdf.length} bytes) — use read_file with includeOutline to check content and structure, and report that visual verification was unavailable`
          }
          const instruction = purpose?.trim()
            ? `You are shown a document rendered as PDF pages.\n\n${purpose.trim()}`
            : docCritiquePrompt
          const { text } = await generateText({
            ...missionModel,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'file', data: pdf, mediaType: 'application/pdf' },
                  { type: 'text', text: instruction },
                ],
              },
            ],
          })
          const critique = text.trim()
          log(
            purpose?.trim()
              ? `Looked at "${file.name}" as rendered pages`
              : `Looked at "${file.name}" as rendered pages: ${critique === 'OK' ? 'OK' : 'issues found'}`,
          )
          return { critique }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    create_presentation: {
      description:
        'Create a new EMPTY Google Slides presentation, for a deck built request by request with batch_update_slides. A deck built with compose_slides needs no separate creation: pass title there.',
      inputSchema: jsonSchema<{ title: string }>({
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      }),
      execute: async ({ title }: { title: string }) => {
        try {
          const presentation = await createPresentation(client, title)
          const url = presentationUrl(presentation.presentationId)
          track(state, 'created', {
            id: presentation.presentationId,
            name: presentation.title ?? title,
            webViewLink: url,
            mimeType: WORKSPACE_MIME.slides,
          })
          log(`Created "${presentation.title ?? title}" — ${url}`)
          return { presentationId: presentation.presentationId, url }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    compose_slides: {
      description:
        'Build or rebuild slides from a short description of each one: where every element sits (points on a 720 x 405 page), its style, its words. Writes the Google requests for you, adds speaker notes, then looks at every slide it built and returns each review. Pass title to start a new deck or presentationId to work in an existing one. A slide whose id is already in the deck replaces that slide where it sits; a new id is added at the end, or right after the slide named in after. styles and images given once are remembered for later calls on the same deck. See "The slide description" in your instructions for the format.',
      inputSchema: jsonSchema<ComposeInput>({
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Start a NEW deck with this title' },
          presentationId: { type: 'string', description: 'Work in this existing deck' },
          styles: {
            type: 'object',
            description: 'Named styles, written once',
            additionalProperties: { type: 'object' },
          },
          images: {
            type: 'object',
            description: 'Image names → URLs from render_svg / upload_image',
            additionalProperties: { type: 'string' },
          },
          slides: {
            type: 'array',
            description: 'The slides, in deck order',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                bg: { type: 'string' },
                notes: { type: 'string' },
                after: { type: 'string' },
                els: { type: 'array', items: { type: 'object' } },
              },
              required: ['id', 'els'],
            },
          },
        },
        required: ['slides'],
      }),
      execute: async (input: ComposeInput) => {
        if ((input.title === undefined) === (input.presentationId === undefined)) {
          return 'Error: pass exactly one of title (a new deck) or presentationId (an existing deck)'
        }
        try {
          let presentationId: string
          let deckTitle: string | undefined
          let existing: string[]
          // The blank slide a new deck comes with goes once real slides exist.
          let removeAfterwards: string[] = []
          if (input.presentationId !== undefined) {
            presentationId = input.presentationId
            const outline = await getPresentationOutline(client, presentationId)
            deckTitle = outline.title
            existing = outline.slides.map((slide) => slide.objectId)
          } else {
            const presentation = await createPresentation(client, input.title!)
            presentationId = presentation.presentationId
            deckTitle = presentation.title ?? input.title
            existing = (presentation.slides ?? []).flatMap((slide) => (slide.objectId ? [slide.objectId] : []))
            removeAfterwards = existing
            log(`Created "${deckTitle}" — ${presentationUrl(presentationId)}`)
          }
          const url = presentationUrl(presentationId)
          track(state, input.presentationId === undefined ? 'created' : 'updated', {
            id: presentationId,
            name: deckTitle,
            webViewLink: url,
            mimeType: WORKSPACE_MIME.slides,
          })
          const look = deckLooks.get(presentationId) ?? { styles: {}, images: {} }
          const spec: DeckSpec = {
            styles: { ...look.styles, ...input.styles },
            images: { ...look.images, ...input.images },
            slides: input.slides,
          }
          const composed = await composeSlides(client, presentationId, spec, { existing, removeAfterwards })
          if (composed.deckProblems.length) {
            return {
              presentationId,
              url,
              error: 'Nothing was built — fix these and send the call again',
              problems: composed.deckProblems,
            }
          }
          deckLooks.set(presentationId, { styles: spec.styles ?? {}, images: spec.images ?? {} })
          log(
            `Composed ${composed.built.length} slide(s) in "${deckTitle ?? presentationId}"${composed.failed.length ? `, ${composed.failed.length} not built` : ''}`,
          )
          const reviews = composed.built.length
            ? await reviewSlides(
                presentationId,
                composed.built.map((slide) => slide.objectId),
              )
            : []
          const result: Record<string, unknown> = {
            presentationId,
            url,
            slides: composed.built.map((slide, index) => {
              const review = reviews[index]!
              return {
                id: slide.id,
                objectId: slide.objectId,
                review: 'critique' in review ? review.critique : `not reviewed: ${review.notReviewed}`,
              }
            }),
          }
          if (composed.failed.length) {
            result.notBuilt = composed.failed.map((slide) => ({
              id: slide.id,
              problems: slide.problems,
              ...(slide.after ? { resend: `send this slide again with after: "${slide.after}"` } : {}),
            }))
          }
          return result
        } catch (err) {
          return toolError(err)
        }
      },
    },

    get_presentation_outline: {
      description:
        'Inspect a presentation: slide objectIds in order, each element objectId with type and text excerpt. Use to target batch_update_slides requests and verify structure.',
      inputSchema: jsonSchema<{ presentationId: string }>({
        type: 'object',
        properties: { presentationId: { type: 'string' } },
        required: ['presentationId'],
      }),
      execute: async ({ presentationId }: { presentationId: string }) => {
        try {
          const outline = await getPresentationOutline(client, presentationId)
          log(`Inspected "${outline.title ?? presentationId}" — ${outline.slideCount} slide(s)`)
          return outline
        } catch (err) {
          return toolError(err)
        }
      },
    },

    batch_update_slides: {
      description:
        'Apply Google Slides API batchUpdate requests (createSlide, createShape, insertText, updateTextStyle, ...). Assign your own objectIds in createSlide/createShape so later requests can target them without re-inspection. Pass inspect with slide objectIds to have those slides rendered and reviewed for layout defects once the write has landed: they are all looked at at the same time and each review comes back in this result, so no inspect_slide_visually call follows a write.',
      inputSchema: jsonSchema<SlidesBatchInput>({
        type: 'object',
        properties: {
          presentationId: { type: 'string' },
          requests: {
            type: 'array',
            items: { type: 'object' },
            description: 'Slides API request objects, one kind-key each',
          },
          inspect: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Slide objectIds to render and review after this batch applies — every slide on the batch that completes the deck, then only the slides a fix touched',
          },
        },
        required: ['presentationId', 'requests'],
      }),
      execute: async ({ presentationId, requests, inspect }: SlidesBatchInput) => {
        const problem = validateSlidesRequests(requests) ?? inspectListProblem(inspect)
        if (problem) return `Error: ${problem}`
        let applied: number
        try {
          applied = await batchUpdateSlides(client, presentationId, requests)
          const file = await getFile(client, presentationId)
          track(state, 'updated', file)
          log(`Applied ${applied} update(s) to "${file.name}"`)
        } catch (err) {
          return toolError(err)
        }
        const slideObjectIds = [...new Set(inspect ?? [])]
        if (slideObjectIds.length === 0) return { applied }
        return { applied, reviews: await reviewSlides(presentationId, slideObjectIds) }
      },
    },

    inspect_slide_visually: {
      description:
        'Render one slide to an image and look at it. Without purpose: strict layout-defect QA (overflow, overlap, cramped spacing, misalignment) — after a write, pass inspect to batch_update_slides instead of calling this. With purpose: answers that instruction instead (describe an image, holistic feedback, any visual question from the mission).',
      inputSchema: jsonSchema<{ presentationId: string; slideObjectId: string; purpose?: string }>({
        type: 'object',
        properties: {
          presentationId: { type: 'string' },
          slideObjectId: { type: 'string' },
          purpose: {
            type: 'string',
            description: 'Optional instruction for the look — replaces the default layout QA entirely',
          },
        },
        required: ['presentationId', 'slideObjectId'],
      }),
      execute: async ({
        presentationId,
        slideObjectId,
        purpose,
      }: {
        presentationId: string
        slideObjectId: string
        purpose?: string
      }) => {
        try {
          const instruction = purpose?.trim()
            ? `You are shown one rendered slide from a presentation.\n\n${purpose.trim()}`
            : critiquePrompt
          const critique = await reviewSlide({
            client,
            model: missionModel,
            presentationId,
            slideObjectId,
            instruction,
          })
          log(
            purpose?.trim()
              ? `Looked at slide ${slideObjectId}`
              : `Looked at slide ${slideObjectId}: ${critique === 'OK' ? 'OK' : 'issues found'}`,
          )
          return { critique }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    inspect_deck_visually: {
      description:
        'Render every slide (up to 12) and look at the deck as a whole. Without purpose: cross-slide consistency QA (title drift, palette/typography drift, monotony, uneven density) — use ONCE after composing all slides. With purpose: answers that instruction across the whole deck instead (e.g. per-slide feedback for a review mission).',
      inputSchema: jsonSchema<{ presentationId: string; purpose?: string }>({
        type: 'object',
        properties: {
          presentationId: { type: 'string' },
          purpose: {
            type: 'string',
            description: 'Optional instruction for the look — replaces the default consistency QA entirely',
          },
        },
        required: ['presentationId'],
      }),
      execute: async ({ presentationId, purpose }: { presentationId: string; purpose?: string }) => {
        try {
          const outline = await getPresentationOutline(client, presentationId)
          const slides = outline.slides.slice(0, 12)
          if (slides.length === 0) return 'Error: the presentation has no slides'
          const images = await mapConcurrent(slides, SLIDE_REVIEW_CONCURRENCY, (slide) =>
            renderSlide(client, presentationId, slide.objectId),
          )
          const instruction = purpose?.trim()
            ? `You are shown the slides of one presentation, numbered in order.\n\n${purpose.trim()}`
            : deckCritiquePrompt
          const closing =
            outline.slides.length > slides.length
              ? `${instruction}\n\n(Only the first ${slides.length} of ${outline.slides.length} slides are shown.)`
              : instruction
          const { text } = await generateText({
            ...missionModel,
            messages: [
              {
                role: 'user',
                content: [
                  ...images.flatMap((png, i) => [
                    { type: 'text' as const, text: `Slide ${i + 1} (${slides[i].objectId}):` },
                    { type: 'file' as const, data: png, mediaType: 'image/png' as const },
                  ]),
                  { type: 'text' as const, text: closing },
                ],
              },
            ],
          })
          const critique = text.trim()
          log(
            purpose?.trim()
              ? `Reviewed the whole deck (${slides.length} slides)`
              : `Reviewed the whole deck (${slides.length} slides): ${critique === 'OK' ? 'OK' : 'findings'}`,
          )
          return { critique, slidesReviewed: slides.map((s) => s.objectId) }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    upload_image: {
      description:
        'Stage a local image file (PNG/JPEG/GIF) from a path the mission provides, returning a public URL for createImage (Slides) or insertInlineImage (Docs). The staged Drive copy is deleted when the mission ends — place the image before finishing; Google stores its own copy at insert time, and one upload can be placed many times.',
      inputSchema: jsonSchema<{ path: string }>({
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Local file path from the mission (absolute or ~/)' },
        },
        required: ['path'],
      }),
      execute: async ({ path: imagePath }: { path: string }) => {
        const resolved = imagePath.startsWith('~/') ? path.join(os.homedir(), imagePath.slice(2)) : imagePath
        let data: Uint8Array
        try {
          data = new Uint8Array(await readFile(resolved))
        } catch {
          return `Error: could not read image file: ${imagePath}`
        }
        if (data.length > MAX_IMAGE_BYTES) {
          return `Error: image is too large (${data.length} bytes > ${MAX_IMAGE_BYTES})`
        }
        const mime = sniffImageMime(data)
        if (!mime) return `Error: ${imagePath} is not a PNG, JPEG or GIF file`
        try {
          const name = path.basename(resolved)
          const file = await uploadFile(client, { name, mimeType: mime, data })
          state.tempUploads.push({ id: file.id, name })
          await shareFile(client, file.id, { role: 'reader', anyoneWithLink: true })
          log(`Staged image "${name}" (${mime}, ${Math.round(data.length / 1024)} KB)`)
          return { imageUrl: driveImageUrl(file.id), name }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    render_svg: {
      description:
        'Render self-contained SVG markup you author into a staged PNG — the way to create designed background art (gradients, glows, geometric patterns) that the Slides API cannot draw natively. Returns a public URL for stretchedPictureFill backgrounds or createImage. Same lifecycle as upload_image: the staged copy is deleted when the mission ends, so place it before finishing.',
      inputSchema: jsonSchema<{ svg: string; name: string; width?: number; height?: number }>({
        type: 'object',
        properties: {
          svg: {
            type: 'string',
            description: 'Complete SVG document with width/height attributes; no scripts or external URLs',
          },
          name: { type: 'string', description: 'Short slug naming the artwork (e.g. "bg-title")' },
          width: { type: 'number', description: 'Output pixel width (default 1920)' },
          height: { type: 'number', description: 'Output pixel height (default 1080)' },
        },
        required: ['svg', 'name'],
      }),
      execute: async ({ svg, name, width, height }: { svg: string; name: string; width?: number; height?: number }) => {
        const problem = validateSvgSource(svg)
        if (problem) return `Error: ${problem}`
        try {
          const png = await svgToPng(svg, { width: width ?? 1920, height: height ?? 1080 })
          const fileName = `${name.trim() || 'background'}.png`
          const file = await uploadFile(client, { name: fileName, mimeType: 'image/png', data: png })
          state.tempUploads.push({ id: file.id, name: fileName })
          await shareFile(client, file.id, { role: 'reader', anyoneWithLink: true })
          log(`Rendered background "${fileName}" (${width ?? 1920}x${height ?? 1080})`)
          return { imageUrl: driveImageUrl(file.id), name: fileName }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    copy_file: {
      description:
        'Copy an existing file under a new name — e.g. duplicate a branded template deck to populate, or snapshot before heavy edits. Returns the copy (never the original). convert: true turns an uploaded Office/csv/pdf file into its native Google twin (Sheet/Doc/Slides) under this title, stamped so later read_file calls reuse it; without it an uploaded file copies as-is, still refused by every Docs/Sheets tool. read_file already converts on its own — use this only when the mission wants the twin under a specific name.',
      inputSchema: jsonSchema<{ fileId: string; title: string; convert?: boolean }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          title: { type: 'string', description: 'Name for the copy' },
          convert: {
            type: 'boolean',
            description: 'Convert an uploaded .xlsx/.csv/.docx/.pptx/.pdf into its native Google type on the way',
          },
        },
        required: ['fileId', 'title'],
      }),
      execute: async ({ fileId, title, convert }: { fileId: string; title: string; convert?: boolean }) => {
        try {
          let mimeType: string | undefined
          let appProperties: Record<string, string> | undefined
          if (convert) {
            const source = await getFile(client, fileId)
            const target = conversionTarget(source.mimeType)
            if (!target && !workspaceKind(source.mimeType)) {
              return `Error: Drive has no Google conversion for "${source.name}" (${source.mimeType})`
            }
            if (target) {
              mimeType = WORKSPACE_MIME[target]
              appProperties = twinProperties(source)
            }
          }
          const copy = await copyFile(client, fileId, title, { mimeType, appProperties })
          track(state, 'created', copy)
          log(`${mimeType ? 'Converted' : 'Copied'} to "${copy.name ?? title}" — ${copy.webViewLink ?? copy.id}`)
          return {
            id: copy.id,
            name: copy.name,
            kind: workspaceKind(copy.mimeType) ?? uploadedSpreadsheetFormat(copy.mimeType) ?? copy.mimeType,
            url: copy.webViewLink,
          }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    rename_file: {
      description:
        'Rename an existing file in Drive — e.g. replace a default "Copy of …" title. Only the name changes; content, sharing, and URL stay put.',
      inputSchema: jsonSchema<{ fileId: string; name: string }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          name: { type: 'string', description: 'The new file name' },
        },
        required: ['fileId', 'name'],
      }),
      execute: async ({ fileId, name }: { fileId: string; name: string }) => {
        const finishWrite = state.documentCopies.beginWrite(fileId)
        try {
          const file = await renameFile(client, fileId, name)
          track(state, 'updated', file)
          log(`Renamed to "${file.name ?? name}" — ${file.webViewLink ?? file.id}`)
          return { id: file.id, name: file.name, url: file.webViewLink }
        } catch (err) {
          return toolError(err)
        } finally {
          finishWrite()
        }
      },
    },

    share_file: {
      description:
        'Grant access to a file — ONLY when the mission explicitly asks to share. Either to one email (they get a notification) or via anyone-with-link. Default role commenter unless the mission says otherwise.',
      inputSchema: jsonSchema<{
        fileId: string
        email?: string
        anyoneWithLink?: boolean
        role?: 'reader' | 'commenter' | 'writer'
      }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          email: { type: 'string', description: 'Recipient email (exactly one of email / anyoneWithLink)' },
          anyoneWithLink: { type: 'boolean', description: 'Open link access instead of a specific person' },
          role: { type: 'string', enum: ['reader', 'commenter', 'writer'] },
        },
        required: ['fileId'],
      }),
      execute: async ({
        fileId,
        email,
        anyoneWithLink,
        role,
      }: {
        fileId: string
        email?: string
        anyoneWithLink?: boolean
        role?: 'reader' | 'commenter' | 'writer'
      }) => {
        if ((email === undefined) === (anyoneWithLink !== true)) {
          return 'Error: pass exactly one of email or anyoneWithLink'
        }
        try {
          await shareFile(client, fileId, {
            role: role ?? 'commenter',
            emailAddress: email,
            anyoneWithLink,
          })
          const file = await getFile(client, fileId)
          track(state, 'updated', file)
          log(`Shared "${file.name}" with ${email ?? 'anyone with the link'} (${role ?? 'commenter'})`)
          return { shared: true }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    add_comment: {
      description:
        'Leave a comment on a file (Doc/Sheet/Slides) that collaborators see and can reply to. Comments are file-level and appear in the 💬 comments panel, NOT pinned to content (Google forbids third-party anchoring): BEGIN the content with the location it concerns ("Slide 3:", "Section Outlook:") and pass the exact text it refers to as quote — the panel shows the quote with the comment. One comment per issue.',
      inputSchema: jsonSchema<{ fileId: string; content: string; quote?: string }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          content: { type: 'string', description: 'The comment text, starting with the location it concerns' },
          quote: {
            type: 'string',
            description: 'Verbatim text from the file this comment refers to — displayed alongside the comment',
          },
        },
        required: ['fileId', 'content'],
      }),
      execute: async ({ fileId, content, quote }: { fileId: string; content: string; quote?: string }) => {
        if (!content.trim()) return 'Error: comment content is empty'
        try {
          const comment = await createComment(client, fileId, normalizeCommentText(content), { quoted: quote })
          const file = await getFile(client, fileId)
          track(state, 'updated', file)
          const location = content.trim().split(':')[0]
          log(`Commented on "${file.name}" (${location})`)
          return { commentId: comment.id }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    list_comments: {
      description:
        'Read the Drive comment threads on this exact file. Reviews include open and resolved threads, quoted passages, and chronological replies with author, time, text and resolve/reopen actions. Follow next with the same file and filters until complete. repliesReturned counts the replies delivered on this page. For duplicate or anchor checks, countsOnly returns opening previews and reply counts. anchored: true identifies a native highlight.',
      inputSchema: jsonSchema<CommentReadOptions & { fileId: string }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          includeResolved: {
            type: 'boolean',
            description: 'Include resolved threads (default true for reviews, false for countsOnly)',
          },
          countsOnly: { type: 'boolean', description: 'Return opening previews and reply counts for quick checks' },
          pageToken: { type: 'string', description: 'Drive page token from next' },
          offset: { type: 'integer', minimum: 0, description: 'Message offset from next' },
          version: { type: 'string', description: 'Comment page version from next, required with offset' },
        },
        required: ['fileId'],
      }),
      execute: async ({ fileId, ...options }: CommentReadOptions & { fileId: string }) => {
        try {
          const page = await readComments(client, fileId, options)
          log(
            `Read ${page.comments.length} comment thread(s), ${page.countsOnly ? 'reply counts only' : `${page.repliesReturned} replies`}${page.complete ? '' : ' (more available)'}`,
          )
          return page
        } catch (err) {
          return toolError(err)
        }
      },
    },

    add_anchored_comment: {
      description:
        'Leave a REAL inline/highlighted comment by driving Sky’s shared browser connection (connected Brave background tab or Sky’s persistent browser): anchored to one slide or one element on it (Slides — pass slideObjectId, plus elementObjectId to pin the marker to that element), one cell (Sheets, pass sheetId + range), or a text passage (Docs — pass searchText, a VERBATIM single-paragraph snippet from the doc with no markdown syntax, distinctive enough to be unique; the comment binds to its first occurrence, and on a multi-tab doc also pass tabId). Format comment as a concise, scannable margin note (~40–70 words max so it fits above Google’s "Show more" fold): open with a 1-line *bold* takeaway, then a blank line (\\n\\n), then 1–2 short sentences or "- " bullets, and NEVER prepend a location label ("Opening paragraph:", "Section 2:") since the highlighted anchor already shows where it applies. When the mission asks for comments on passages, slides, or cells, use this tool rather than add_comment. If the browser connection is unavailable or signed out, stop and report that exact browser error instead of silently downgrading to unanchored panel comments (unless the mission explicitly asks for file-level panel comments).',
      inputSchema: jsonSchema<{
        fileId: string
        comment: string
        slideObjectId?: string
        elementObjectId?: string
        sheetId?: number
        range?: string
        searchText?: string
        tabId?: string
      }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          comment: {
            type: 'string',
            description:
              'Concise margin note (~40–70 words): 1-line *bold* takeaway, blank line (\\n\\n), then 1–2 short sentences or "- " bullets; no location prefix',
          },
          slideObjectId: { type: 'string', description: 'Slides: the slide to anchor to (from the outline)' },
          elementObjectId: {
            type: 'string',
            description: 'Slides: element on that slide to pin the marker to (from the outline)',
          },
          sheetId: { type: 'number', description: 'Sheets: numeric sheetId (from the outline)' },
          range: { type: 'string', description: 'Sheets: A1 cell to anchor to, e.g. "B12"' },
          searchText: {
            type: 'string',
            description: 'Docs: verbatim unique text from the document the comment anchors to',
          },
          tabId: {
            type: 'string',
            description: 'Docs with several tabs: the tab holding searchText (from get_doc_outline or read_file)',
          },
        },
        required: ['fileId', 'comment'],
      }),
      execute: async ({
        fileId,
        comment,
        slideObjectId,
        elementObjectId,
        sheetId,
        range,
        searchText,
        tabId,
      }: {
        fileId: string
        comment: string
        slideObjectId?: string
        elementObjectId?: string
        sheetId?: number
        range?: string
        searchText?: string
        tabId?: string
      }) => {
        if (!comment.trim()) return 'Error: comment content is empty'
        try {
          const file = await getFile(client, fileId)
          const kind = workspaceKind(file.mimeType)
          let where: string
          if (kind === 'slides') {
            if (!slideObjectId) return 'Error: pass slideObjectId for a Slides anchored comment'
            const anchor = elementObjectId ? await getElementAnchor(client, fileId, elementObjectId) : null
            const { level } = await addSlidesComment({
              presentationId: fileId,
              slideObjectId,
              comment: comment.trim(),
              anchor: anchor ?? undefined,
              account: client.email,
            })
            where = level === 'element' ? `element ${elementObjectId} on ${slideObjectId}` : `slide ${slideObjectId}`
          } else if (kind === 'sheet') {
            if (sheetId === undefined || !range) return 'Error: pass sheetId and range for a Sheets anchored comment'
            await addSheetsComment({
              spreadsheetId: fileId,
              sheetId,
              range,
              comment: comment.trim(),
              account: client.email,
            })
            where = `cell ${range}`
          } else if (kind === 'doc') {
            const snippet = searchText?.trim() ?? ''
            if (!snippet) return 'Error: pass searchText (verbatim doc text) for a Docs anchored comment'
            if (/[\n\r\t]/.test(snippet)) {
              return 'Error: searchText cannot span paragraphs or contain tabs — pass a distinctive verbatim phrase within a single paragraph (such as its heading or opening sentence)'
            }
            const tabs = await getDocTabTexts(client, fileId)
            const knownTabs = tabs.map((t) => `${t.tabId} ("${t.tabTitle ?? 'untitled'}")`).join(', ')
            if (tabId === undefined && tabs.length > 1) {
              return `Error: "${file.name}" has ${tabs.length} tabs — pass the tabId holding searchText: ${knownTabs}`
            }
            const tab = tabId === undefined ? tabs[0] : tabs.find((t) => t.tabId === tabId)
            if (!tab) return `Error: no tab ${tabId} in "${file.name}" — its tabs: ${knownTabs}`
            if (!tab.text.includes(snippet)) {
              return `Error: searchText does not occur verbatim in ${tabId !== undefined ? `tab ${tabId}` : 'the document'} — pass exact plain text as it appears in the Doc (drop markdown syntax and list prefixes)`
            }
            await addDocsComment({
              documentId: fileId,
              searchText: snippet,
              comment: comment.trim(),
              tabId,
              account: client.email,
            })
            where = `text "${snippet.slice(0, 40)}"${tabId ? ` (tab ${tabId})` : ''}`
          } else {
            return `Error: "${file.name}" is not a Doc/Sheet/Slides file`
          }
          // The UI flow is blind; the API is the witness. UI-created comments
          // list through the Drive API with a non-empty native anchor; Google
          // strips *bold*/*_italic_* delimiters from plain-text `content`.
          const needle = plainCommentNeedle(comment)
          const found = (await listComments(client, fileId)).some(
            (c) => Boolean(c.anchor) && (!needle || (c.content ?? '').replace(/[*_]/g, '').includes(needle)),
          )
          track(state, 'updated', file)
          log(`Anchored a comment on "${file.name}" (${where})${found ? '' : ' — not yet visible via API'}`)
          return found
            ? { anchored: true }
            : { anchored: true, warning: 'submitted, but not yet listed via the API — verify before relying on it' }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    suggest_doc_edit: {
      description:
        'Propose a SUGGESTED edit in a Google Doc — a tracked change collaborators Accept or Reject — by driving the local browser session (invisibly, headless) in Suggesting mode. Docs only; when the mission wants changes APPLIED, use replace_doc_content/batch_update_doc instead. searchText is VERBATIM text as it reads in the document (no markdown syntax), distinctive enough to be unique — the first occurrence is edited unless you pass occurrence (1-based, reading order). Docs with several tabs require tabId (from get_doc_outline or read_file); searchText and occurrence then count within that tab. replacement is the full text that should stand in its place: "" proposes deleting the anchor; for an insertion, include unchanged neighboring text in BOTH fields (only the difference is typed). Slower than API edits (~25s each); on any browser error (missing, signed out), leave the proposal as an anchored/panel comment instead. Pending suggestions do NOT appear in read_file output — success is verified against the Docs API here, so never re-check by reading or retry because the text looks unchanged. Issue browser-driven calls ONE AT A TIME (they share one browser); a timed-out call usually still lands — check list_doc_suggestions before any re-issue.',
      inputSchema: jsonSchema<{
        fileId: string
        searchText: string
        replacement: string
        occurrence?: number
        tabId?: string
      }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          searchText: {
            type: 'string',
            description: 'Verbatim unique text from the document that the suggestion replaces',
          },
          replacement: {
            type: 'string',
            description: 'Text to stand in its place — "" to propose deletion',
          },
          occurrence: {
            type: 'number',
            description: 'When searchText repeats: which match to edit, 1-based in reading order (default 1)',
          },
          tabId: {
            type: 'string',
            description: 'The tab holding searchText — required on docs with several tabs',
          },
        },
        required: ['fileId', 'searchText', 'replacement'],
      }),
      execute: async ({
        fileId,
        searchText,
        replacement,
        occurrence,
        tabId,
      }: {
        fileId: string
        searchText: string
        replacement: string
        occurrence?: number
        tabId?: string
      }) => {
        if (!searchText.trim()) return 'Error: searchText is empty'
        if (occurrence !== undefined && (!Number.isInteger(occurrence) || occurrence < 1)) {
          return 'Error: occurrence must be a positive integer (1-based)'
        }
        if (/[\n\r\t]/.test(searchText)) {
          return 'Error: searchText cannot span paragraphs or contain tabs — anchor on a snippet within one paragraph'
        }
        if (searchText === replacement) return 'Error: replacement equals searchText — nothing to suggest'
        if (searchText.length > 300) {
          return 'Error: searchText is too long (max 300 chars) — anchor on a shorter distinctive snippet'
        }
        if (replacement.length > 1500) {
          return 'Error: replacement is too long (max 1500 chars) — suggest passage-sized changes; a full rewrite belongs in a comment or a direct edit'
        }
        let finishWrite: (() => void) | undefined
        try {
          const file = await getFile(client, fileId)
          if (workspaceKind(file.mimeType) !== 'doc') return `Error: "${file.name}" is not a Google Doc`
          // On a find miss the browser flow would type at an unanchored caret —
          // prove the anchor exists in the target tab's base text before
          // launching (the editor opens on that tab; without a tabId, on the
          // first — so the anchor must be verified against the same tab).
          const tabs = await getDocTabTexts(client, fileId)
          const knownTabs = tabs.map((t) => `${t.tabId} ("${t.tabTitle ?? 'untitled'}")`).join(', ')
          if (tabId === undefined && tabs.length > 1) {
            return `Error: "${file.name}" has ${tabs.length} tabs — pass the tabId holding searchText: ${knownTabs}`
          }
          const tab = tabId === undefined ? tabs[0] : tabs.find((t) => t.tabId === tabId)
          if (!tab) return `Error: no tab ${tabId} in "${file.name}" — its tabs: ${knownTabs}`
          const text = tab.text
          const occurrences = text.split(searchText).length - 1
          if (occurrences === 0) {
            return `Error: searchText does not occur in ${tabId !== undefined ? `tab ${tabId}` : 'the document'} — pass text exactly as it reads there (read_file shows markdown; drop its syntax)`
          }
          const target = occurrence ?? 1
          if (target > occurrences) {
            return `Error: searchText occurs ${occurrences} time(s) — occurrence ${target} does not exist`
          }
          const before = new Set(await listDocSuggestionIds(client, fileId))
          finishWrite = state.documentCopies.beginWrite(fileId)
          await suggestEdit({
            documentId: fileId,
            searchText,
            replacement,
            occurrence: target,
            tabId,
            account: client.email,
          })
          // The UI flow is blind; the API is the witness — a landed suggestion
          // is a new pending id that strikes and adds exactly what was asked.
          const appeared = (await listDocSuggestions(client, fileId)).filter((s) => !before.has(s.id))
          track(state, 'updated', file)
          const wrong = wrongSuggestion(suggestionAsListed(searchText, replacement), appeared)
          if (wrong) {
            log(`A suggested edit on "${file.name}" landed wrong (text "${searchText.slice(0, 40)}")`)
            return `Error: the suggested edit did not land as written — ${wrong}. It is pending in the document as it landed. Do not re-issue it and make no further suggested edits in this document; name this suggestion in your report so the owner can reject it, and leave the remaining changes as anchored comments.`
          }
          log(`Suggested an edit on "${file.name}" (text "${searchText.slice(0, 40)}")`)
          const result: Record<string, unknown> =
            appeared.length > 0
              ? { suggested: true }
              : {
                  suggested: true,
                  warning:
                    'submitted, but no new pending suggestion is visible via the API yet — verify before relying on it',
                }
          if (occurrences > 1) result.note = `searchText occurs ${occurrences} times — occurrence ${target} was edited`
          return result
        } catch (err) {
          return toolError(err)
        } finally {
          finishWrite?.()
        }
      },
    },

    list_doc_suggestions: {
      description:
        'Read the pending suggested text edits on a Google Doc (Docs only): per suggestion its id, the text it deletes, the text it inserts, and the base text just before it for locating — on docs with several tabs, also the tabId/tabTitle it lives in. Check before a suggest pass so you never duplicate a pending suggestion (including one whose suggest_doc_edit call timed out), and use it to verify at the end of a suggest mission; also the work list for missions about existing suggestions. Read-only — accepting or rejecting stays with the doc owner in the editor. The API carries no author per suggestion.',
      inputSchema: jsonSchema<{ fileId: string }>({
        type: 'object',
        properties: { fileId: { type: 'string' } },
        required: ['fileId'],
      }),
      execute: async ({ fileId }: { fileId: string }) => {
        try {
          const file = await getFile(client, fileId)
          if (workspaceKind(file.mimeType) !== 'doc') return `Error: "${file.name}" is not a Google Doc`
          const suggestions = await listDocSuggestions(client, fileId)
          log(`Read ${suggestions.length} pending suggestion(s)`)
          return {
            suggestions: suggestions.map((s) => ({
              id: s.id,
              tabId: s.tabId,
              tabTitle: s.tabTitle,
              deletes: s.deletes.slice(0, 300),
              inserts: s.inserts.slice(0, 300),
              context: s.context,
            })),
          }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    delete_comment: {
      description:
        'Delete one comment thread entirely (including replies) — ONLY when the mission explicitly asks for comments to be removed. For addressed feedback prefer reply_to_comment with resolve, which keeps the history.',
      inputSchema: jsonSchema<{ fileId: string; commentId: string }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          commentId: { type: 'string', description: 'Thread to delete (from list_comments)' },
        },
        required: ['fileId', 'commentId'],
      }),
      execute: async ({ fileId, commentId }: { fileId: string; commentId: string }) => {
        try {
          await deleteComment(client, fileId, commentId)
          const file = await getFile(client, fileId)
          track(state, 'updated', file)
          log(`Deleted a comment thread on "${file.name}"`)
          return { deleted: true }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    reply_to_comment: {
      description:
        'Reply on an existing comment thread (id from list_comments), optionally resolving it. For missions that address reviewer feedback: state what changed, and resolve only when the fix fully settles the thread.',
      inputSchema: jsonSchema<{ fileId: string; commentId: string; reply: string; resolve?: boolean }>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          commentId: { type: 'string' },
          reply: { type: 'string', description: 'The reply text collaborators will see' },
          resolve: { type: 'boolean', description: 'Also close the thread (default false)' },
        },
        required: ['fileId', 'commentId', 'reply'],
      }),
      execute: async ({
        fileId,
        commentId,
        reply,
        resolve,
      }: {
        fileId: string
        commentId: string
        reply: string
        resolve?: boolean
      }) => {
        if (!reply.trim()) return 'Error: reply content is empty'
        try {
          await createReply(client, fileId, commentId, { content: reply.trim(), resolve })
          const file = await getFile(client, fileId)
          track(state, 'updated', file)
          log(`Replied on "${file.name}"${resolve ? ' and resolved the thread' : ''}`)
          return { replied: true, resolved: resolve === true }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    create_spreadsheet: {
      description:
        'Create a new Google Sheets spreadsheet (one empty tab). Returns id, URL and the initial sheet — fill it with set_values, then style/chart via batch_update_spreadsheet.',
      inputSchema: jsonSchema<{ title: string }>({
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      }),
      execute: async ({ title }: { title: string }) => {
        try {
          const spreadsheet = await createSpreadsheet(client, title)
          const url = spreadsheet.spreadsheetUrl ?? spreadsheetUrl(spreadsheet.spreadsheetId)
          track(state, 'created', {
            id: spreadsheet.spreadsheetId,
            name: title,
            webViewLink: url,
            mimeType: WORKSPACE_MIME.sheet,
          })
          log(`Created "${title}" — ${url}`)
          return { spreadsheetId: spreadsheet.spreadsheetId, url, sheets: spreadsheet.sheets }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    set_values: {
      description:
        'Write data into a range (A1 notation with sheet name, e.g. "Sheet1!A1:C13"). Pass EITHER values (2D array) OR csv (raw CSV text verbatim — preferred for table data from the mission; never hand-transcribe CSV into arrays). USER_ENTERED semantics: numbers as numbers, strings starting with = become live formulas.',
      inputSchema: jsonSchema<{ spreadsheetId: string; range: string; values?: unknown[][]; csv?: string }>({
        type: 'object',
        properties: {
          spreadsheetId: { type: 'string' },
          range: { type: 'string', description: 'Anchor or full range; the top-left cell is enough (e.g. "Data!A1")' },
          values: { type: 'array', items: { type: 'array' }, description: 'Rows of cell values' },
          csv: { type: 'string', description: 'Raw CSV text, passed through verbatim' },
        },
        required: ['spreadsheetId', 'range'],
      }),
      execute: async ({
        spreadsheetId,
        range,
        values,
        csv,
      }: {
        spreadsheetId: string
        range: string
        values?: unknown[][]
        csv?: string
      }) => {
        if ((values === undefined) === (csv === undefined)) {
          return 'Error: pass exactly one of values or csv'
        }
        const rows = csv !== undefined ? csvToValues(csv) : (values as unknown[][])
        if (rows.length === 0) return 'Error: no rows to write'
        try {
          const updated = await setValues(client, spreadsheetId, range, rows)
          const file = await getFile(client, spreadsheetId)
          track(state, 'updated', file)
          log(`Wrote ${rows.length} row(s) to ${range}`)
          return updated
        } catch (err) {
          return toolError(err)
        }
      },
    },

    get_values: {
      description:
        'Read cell values from a range (A1 notation with sheet name). Use to verify written data or read any tab.',
      inputSchema: jsonSchema<{ spreadsheetId: string; range: string }>({
        type: 'object',
        properties: { spreadsheetId: { type: 'string' }, range: { type: 'string' } },
        required: ['spreadsheetId', 'range'],
      }),
      execute: async ({ spreadsheetId, range }: { spreadsheetId: string; range: string }) => {
        try {
          const values = await getValues(client, spreadsheetId, range)
          log(`Read ${values.length} row(s) from ${range}`)
          if (values.length > 200) {
            return { values: values.slice(0, 200), note: `truncated to 200 of ${values.length} rows` }
          }
          return { values }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    batch_update_spreadsheet: {
      description:
        'Apply Sheets API batchUpdate requests (repeatCell styling, frozen rows, banding, addChart, ...). GridRanges need the numeric sheetId from get_spreadsheet_outline. addChart replies return chartIds — required to embed charts into Slides via createSheetsChart.',
      inputSchema: jsonSchema<{ spreadsheetId: string; requests: Array<Record<string, unknown>> }>({
        type: 'object',
        properties: {
          spreadsheetId: { type: 'string' },
          requests: {
            type: 'array',
            items: { type: 'object' },
            description: 'Sheets API request objects, one kind-key each',
          },
        },
        required: ['spreadsheetId', 'requests'],
      }),
      execute: async ({
        spreadsheetId,
        requests,
      }: {
        spreadsheetId: string
        requests: Array<Record<string, unknown>>
      }) => {
        const problem = validateSheetsRequests(requests)
        if (problem) return `Error: ${problem}`
        try {
          const replies = await batchUpdateSpreadsheet(client, spreadsheetId, requests)
          const chartIds = extractChartIds(replies)
          const file = await getFile(client, spreadsheetId)
          track(state, 'updated', file)
          log(
            `Applied ${requests.length} update(s) to "${file.name}"${chartIds.length ? ` — chart(s) ${chartIds.join(', ')}` : ''}`,
          )
          return { applied: replies.length, chartIds }
        } catch (err) {
          return toolError(err)
        }
      },
    },

    get_spreadsheet_outline: {
      description:
        'Inspect a spreadsheet: tabs with numeric sheetId, title, size, and existing charts with chartIds. sheetIds are required by batch_update_spreadsheet GridRanges.',
      inputSchema: jsonSchema<{ spreadsheetId: string }>({
        type: 'object',
        properties: { spreadsheetId: { type: 'string' } },
        required: ['spreadsheetId'],
      }),
      execute: async ({ spreadsheetId }: { spreadsheetId: string }) => {
        try {
          const outline = await getSpreadsheetOutline(client, spreadsheetId)
          log(`Inspected "${outline.title ?? spreadsheetId}" — ${outline.sheets.length} tab(s)`)
          return outline
        } catch (err) {
          return toolError(err)
        }
      },
    },

    restyle_doc: {
      description:
        'Put one typography on a Google Doc deterministically, by paragraph role, across every tab at once, verified by read-back. fontFamily sets ONE font on all text; sizes are points per role: title, subtitle, heading1…heading6, body, tableHeader (rows flagged as header, else the first row of each table) and tableCell (the other rows; table roles fall back to body). Only what you pass changes — bold, italic, colors, cell fills, alignment, spacing and content stay as they are. Use this INSTEAD of hand-built updateTextStyle batches whenever a mission is about fonts or sizes; the result says how many text runs match and lists those that do not. Headers, footers and footnotes are not touched. tabIds limits the pass to those tabs (default: all).',
      inputSchema: jsonSchema<RestyleInput>({
        type: 'object',
        properties: {
          fileId: { type: 'string' },
          fontFamily: {
            type: 'string',
            description: 'One font for every text run, e.g. "Inter" — any Google Fonts name',
          },
          sizes: {
            type: 'object',
            description: 'Point sizes by role; roles you leave out keep their size',
            properties: Object.fromEntries(RESTYLE_ROLES.map((role) => [role, { type: 'number' as const }])),
            additionalProperties: false,
          },
          tabIds: { type: 'array', items: { type: 'string' }, description: 'Only these tabs (default: every tab)' },
        },
        required: ['fileId'],
      }),
      execute: async ({ fileId, ...spec }: RestyleInput) => {
        const problem = validateRestyleSpec(spec)
        if (problem) return `Error: ${problem}`
        let finishWrite: (() => void) | undefined
        try {
          const file = await getFile(client, fileId)
          if (workspaceKind(file.mimeType) !== 'doc') {
            return `Error: "${file.name}" is not a Google Doc — restyle_doc styles Docs only`
          }
          docRevisions.delete(fileId)
          finishWrite = state.documentCopies.beginWrite(fileId)
          await snapshots.invalidate(client, fileId)
          const result = await restyleDoc(client, fileId, spec, log)
          track(state, 'updated', file)
          const { check } = result
          const verdict =
            check.runs === 0
              ? 'no text to check'
              : check.off.length === 0
                ? `all ${check.runs} text runs match`
                : `${check.runs - check.matching} of ${check.runs} text runs differ`
          log(
            `Restyled "${file.name}" — ${describeRestyleSpec(spec)}: ${result.tabs.length} tab(s), ${result.applied} request(s); read-back: ${verdict}`,
          )
          return {
            file: file.name,
            restyled: describeRestyleSpec(spec),
            tabs: result.tabs,
            applied: result.applied,
            readBack: check,
            untouched: 'headers, footers and footnotes',
          }
        } catch (err) {
          return toolError(err)
        } finally {
          finishWrite?.()
        }
      },
    },

    get_doc_outline: {
      description:
        'Read only a Google Doc outline: title, headings with startIndex/endIndex (for range-based styling), paragraph count, end index. A doc holding several tabs returns one outline per tab under `tabs` (tabId, tabTitle, headings) — indexes are LOCAL to each tab. When you also need content, use read_file with includeOutline instead to get both from one snapshot. Do not repeat an outline already returned by that read unless an intervening change requires fresh indexes.',
      inputSchema: jsonSchema<{ fileId: string }>({
        type: 'object',
        properties: { fileId: { type: 'string' } },
        required: ['fileId'],
      }),
      execute: async ({ fileId }: { fileId: string }) => {
        try {
          const checkpoint = state.documentCopies.checkpoint()
          const snapshot = await snapshots.read(client, fileId, { forEditing: true, includeMarkdown: false })
          state.documentCopies.observe(snapshot, checkpoint)
          docRevisions.set(fileId, {
            file: snapshot.file,
            revisionId:
              snapshot.document.suggestionsViewMode === 'SUGGESTIONS_INLINE' ? snapshot.document.revisionId : undefined,
          })
          const outline = snapshot.outline
          const headingCount = outline.tabs
            ? outline.tabs.reduce((n, tab) => n + tab.headings.length, 0)
            : (outline.headings?.length ?? 0)
          log(
            `Inspected "${outline.title ?? fileId}" — ${
              outline.tabs ? `${outline.tabs.length} tab(s), ` : ''
            }${headingCount} heading(s)`,
          )
          return { ...outline, version: snapshot.file.version }
        } catch (err) {
          return toolError(err)
        }
      },
    },
  }

  // Outermost: the repetition guard answers before a timed call starts.
  const guard = new RepetitionGuard({
    onRefusal: (tool) => log(`Refused a repeated ${tool} call — same input, same result twice already`),
  })
  return guardTools(withToolTimeouts(tools, log), guard)
}
