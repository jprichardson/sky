/**
 * Chat and the Workspace agent read one page of folder entries or file content.
 * Uploads go through a native Google twin, converted once and reused.
 * Document reads surface tab structure so callers can target follow-ups.
 */

import { paginateRead, type ReadPage } from '#commands/lib/chat/readPage.ts'
import { docSnapshots } from '#lib/google/docSnapshots.ts'
import type { DocSnapshot, DocSnapshotStore } from '#lib/google/docSnapshots.ts'
import {
  AccountResolutionError,
  DRIVE_FOLDER_MIME,
  EXPORT_MIME,
  GoogleApiError,
  conversionTarget,
  ensureConvertedTwin,
  exportFile,
  getFile,
  listFolderPage,
  uploadedSpreadsheetFormat,
  workspaceKind,
} from '#lib/google/mod.ts'
import type { DocTabInfo, DriveFile, GoogleClient, ParsedGoogleUrl, WorkspaceKind } from '#lib/google/mod.ts'

export { paginateRead, READ_LIMIT_CHARS } from '#commands/lib/chat/readPage.ts'
export type { ReadPage } from '#commands/lib/chat/readPage.ts'

export interface WorkspaceReadRequest extends ParsedGoogleUrl {
  /** Drive folder continuation. */
  pageToken?: string
  /** Character offset a truncated read named to continue from. */
  offset?: number
  /** A Docs continuation must use the version returned with the previous page. */
  version?: string
}

export interface WorkspaceRead {
  /** Internal complete read-back for notebook preservation; never sent to the model. */
  snapshot?: DocSnapshot
  /** The file the content came from — the native twin when the source is an uploaded Office file. */
  file: DriveFile
  kind: WorkspaceKind
  /** One page of content, ending with a continuation marker when truncated. */
  content: string
  page: ReadPage
  version?: string
  revisionId?: string
  /** Docs with more than one tab: the tab map, in document order. */
  tabs?: DocTabInfo[]
  /** The tab that was read, when the request named one. */
  tab?: { tabId?: string; title?: string }
  /** The uploaded source, when reading went through a converted twin. */
  convertedFrom?: DriveFile
  /** True when this call minted the twin rather than reusing one. */
  twinCreated: boolean
  supersededTwin?: DriveFile
}

export interface FolderPage {
  kind: 'folder'
  id: string
  name: string
  url: string
  children: Array<{
    id: string
    name: string
    kind: string
    url?: string
    modifiedTime?: string
    shortcutDetails?: { targetId: string; targetMimeType?: string }
  }>
  complete: boolean
  next?: { pageToken: string }
  warning?: string
}

export type WorkspaceReadOutcome = { ok: true; read: WorkspaceRead | FolderPage } | { ok: false; message: string }

/** An account may see the folder itself without access to its contents. Let account lookup keep trying. */
export async function getReadTarget(client: GoogleClient, ref: ParsedGoogleUrl): Promise<DriveFile> {
  const file = await getFile(client, ref.fileId, ref.resourceKey)
  if (ref.kind === 'folder' && file.mimeType !== DRIVE_FOLDER_MIME) {
    throw new AccountResolutionError(
      `The folder link points to the file "${file.name}". Check the link or use the file URL.`,
    )
  }
  if (file.mimeType === DRIVE_FOLDER_MIME && file.capabilities?.canListChildren === false) {
    throw new AccountResolutionError(
      `${client.email} cannot list the contents of "${file.name}" (${file.id}). Request folder access or connect an account that can open it.`,
    )
  }
  return file
}

async function readFolder(
  client: GoogleClient,
  folder: DriveFile,
  request: WorkspaceReadRequest,
): Promise<WorkspaceReadOutcome> {
  if (request.tabId || request.offset || request.version) {
    return {
      ok: false,
      message: `"${folder.name}" is a folder. Omit tabId, offset and version. Use pageToken to continue a listing.`,
    }
  }
  let listing
  try {
    listing = await listFolderPage(client, folder.id, request)
  } catch (err) {
    if (request.pageToken && err instanceof GoogleApiError && err.status === 400) {
      return { ok: false, message: `Drive could not continue listing "${folder.name}". Restart without pageToken.` }
    }
    throw err
  }
  const { files = [], nextPageToken, incompleteSearch } = listing
  return {
    ok: true,
    read: {
      kind: 'folder',
      id: folder.id,
      name: folder.name,
      url: folder.webViewLink ?? `https://drive.google.com/drive/folders/${folder.id}`,
      children: files.map(({ id, name, mimeType, webViewLink, modifiedTime, shortcutDetails }) => ({
        id,
        name,
        kind:
          mimeType === DRIVE_FOLDER_MIME
            ? 'folder'
            : (workspaceKind(mimeType) ?? uploadedSpreadsheetFormat(mimeType) ?? mimeType),
        ...(webViewLink && { url: webViewLink }),
        ...(modifiedTime && { modifiedTime }),
        ...(shortcutDetails && { shortcutDetails }),
      })),
      complete: !nextPageToken && !incompleteSearch,
      ...(nextPageToken && { next: { pageToken: nextPageToken } }),
      ...(incompleteSearch && { warning: 'Drive returned a partial listing. Some items may be missing.' }),
    },
  }
}

/** Domain misses come back as plain sentences for the caller to relay; API failures throw. */
export async function readWorkspaceFile(
  client: GoogleClient,
  request: WorkspaceReadRequest,
  options: {
    snapshots?: DocSnapshotStore
    forEditing?: boolean
    /** Report the conversion immediately, even if the subsequent read fails. */
    onConverted?: (source: DriveFile, twin: DriveFile, created: boolean) => void
  } = {},
): Promise<WorkspaceReadOutcome> {
  const source = await getReadTarget(client, request)
  if (source.mimeType === DRIVE_FOLDER_MIME) return readFolder(client, source, request)
  if (request.pageToken) {
    return { ok: false, message: 'Use pageToken only with a Drive folder or with --comments for a file discussion.' }
  }
  let file = source
  let kind = workspaceKind(source.mimeType)
  let convertedFrom: DriveFile | undefined
  let twinCreated = false
  let supersededTwin: DriveFile | undefined
  if (!kind) {
    if (!conversionTarget(source.mimeType)) {
      return {
        ok: false,
        message: `"${source.name}" is not a Doc/Sheet/Slides file or an upload Drive can convert (${source.mimeType})`,
      }
    }
    // Drive's "Save as Google Docs/Sheets/Slides", done once and reused — the source itself stays untouched.
    const converted = await ensureConvertedTwin(client, source)
    file = converted.twin
    kind = converted.kind
    convertedFrom = source
    twinCreated = converted.created
    supersededTwin = converted.superseded
    options.onConverted?.(source, file, twinCreated)
  }

  const continuationProblem = () => ({
    ok: false as const,
    message: `"${file.name}" needs a matching document version to continue reading. It may have changed since the previous page; restart at offset 0 and pass the returned version with subsequent offsets.`,
  })
  if (kind === 'doc' && (request.offset ?? 0) > 0 && request.version !== file.version) return continuationProblem()
  const snapshot =
    kind === 'doc'
      ? await (options.snapshots ?? docSnapshots).read(client, file.id, {
          file,
          forEditing: options.forEditing,
          includeMarkdown: request.tabId === undefined,
        })
      : undefined
  if (snapshot) {
    file = snapshot.file
    if ((request.offset ?? 0) > 0 && request.version !== file.version) return continuationProblem()
  }

  if (request.tabId !== undefined) {
    if (kind !== 'doc') return { ok: false, message: `tabId applies only to Docs — "${file.name}" is a ${kind}` }
    const tabs = snapshot!.tabs
    const tab = tabs.find((t) => t.tabId === request.tabId)
    if (!tab) {
      const known = tabs.map((t) => `${t.tabId} ("${t.tabTitle ?? 'untitled'}")`).join(', ')
      return { ok: false, message: `No tab ${request.tabId} in "${file.name}" — its tabs: ${known}` }
    }
    const page = paginateRead(tab.text, request.offset, snapshot!.file.version)
    if (!page) {
      return { ok: false, message: `Offset ${request.offset} is past the end — the tab is ${tab.text.length} chars` }
    }
    return {
      ok: true,
      read: {
        snapshot,
        file,
        kind,
        content: page.content,
        page,
        version: snapshot!.file.version,
        revisionId:
          snapshot!.document.suggestionsViewMode === 'SUGGESTIONS_INLINE' ? snapshot!.document.revisionId : undefined,
        tab: { tabId: tab.tabId, title: tab.tabTitle },
        convertedFrom,
        twinCreated,
        supersededTwin,
      },
    }
  }

  const full = snapshot?.markdown ?? (await exportFile(client, file.id, EXPORT_MIME[kind]))
  const docTabs =
    snapshot?.tabs.map((tab) => ({ tabId: tab.tabId, title: tab.tabTitle, nestingLevel: tab.nestingLevel })) ?? []
  const page = paginateRead(full, request.offset, snapshot?.file.version)
  if (!page) {
    return { ok: false, message: `Offset ${request.offset} is past the end — "${file.name}" is ${full.length} chars` }
  }
  return {
    ok: true,
    read: {
      snapshot,
      file,
      kind,
      content: page.content,
      page,
      version: snapshot?.file.version,
      revisionId:
        snapshot?.document.suggestionsViewMode === 'SUGGESTIONS_INLINE' ? snapshot.document.revisionId : undefined,
      tabs: docTabs.length > 1 ? docTabs : undefined,
      convertedFrom,
      twinCreated,
      supersededTwin,
    },
  }
}
