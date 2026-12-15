import type { GoogleClient } from './client.ts'

export const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files'
export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder'

/**
 * A file living on a shared drive 404s on every files/permissions request
 * that doesn't opt in via supportsAllDrives — being shared with the account
 * is not enough. Every files/permissions URL is built here so the opt-in is
 * universal; files.export and comments have no such switch and need none.
 */
function driveApiUrl(endpoint: string): URL {
  const url = new URL(endpoint)
  url.searchParams.set('supportsAllDrives', 'true')
  return url
}

export type WorkspaceKind = 'doc' | 'sheet' | 'slides'

export const WORKSPACE_MIME: Record<WorkspaceKind, string> = {
  doc: 'application/vnd.google-apps.document',
  sheet: 'application/vnd.google-apps.spreadsheet',
  slides: 'application/vnd.google-apps.presentation',
}

const KIND_BY_MIME = new Map<string, WorkspaceKind>(
  (Object.entries(WORKSPACE_MIME) as Array<[WorkspaceKind, string]>).map(([kind, mime]) => [mime, kind]),
)

/** Plain-text export target per kind: docs speak markdown, sheets CSV (first tab), slides text. */
export const EXPORT_MIME: Record<WorkspaceKind, string> = {
  doc: 'text/markdown',
  sheet: 'text/csv',
  slides: 'text/plain',
}

/**
 * Spreadsheet formats Drive keeps as uploaded — never converted — so
 * files.export and the whole Sheets API refuse them ("must not be an Office
 * file"). They are read through a native twin (convertedTwin.ts) made by
 * copyFile with a Workspace target mimeType. Values are the short format
 * labels callers show in place of a workspace kind.
 */
export const UPLOADED_SPREADSHEET_FORMATS: Record<string, string> = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-excel.sheet.macroenabled.12': 'xlsm',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'text/csv': 'csv',
}

export function uploadedSpreadsheetFormat(mimeType: string): string | undefined {
  return UPLOADED_SPREADSHEET_FORMATS[mimeType]
}

const CONVERTS_TO_DOC = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.oasis.opendocument.text',
  'application/rtf',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/html',
])

const CONVERTS_TO_SLIDES = new Set([
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/vnd.oasis.opendocument.presentation',
])

/**
 * The Workspace kind Drive's import conversion turns an uploaded file into
 * (the target mimeType for copyFile / an upload); undefined for native files
 * and formats Drive cannot convert.
 */
export function conversionTarget(mimeType: string): WorkspaceKind | undefined {
  if (UPLOADED_SPREADSHEET_FORMATS[mimeType]) return 'sheet'
  if (CONVERTS_TO_DOC.has(mimeType)) return 'doc'
  if (CONVERTS_TO_SLIDES.has(mimeType)) return 'slides'
  return undefined
}

export interface DriveFile {
  id: string
  name: string
  mimeType: string
  modifiedTime?: string
  /** Drive's monotonically increasing file version, including metadata changes. */
  version?: string
  capabilities?: { canEdit?: boolean; canComment?: boolean; canListChildren?: boolean }
  webViewLink?: string
  /** App-private key/values (e.g. the source a converted twin was made from). */
  appProperties?: Record<string, string>
}

export function workspaceKind(mimeType: string): WorkspaceKind | undefined {
  return KIND_BY_MIME.get(mimeType)
}

/** Escape a value for a Drive `q` string literal (backslash first, then quote). */
export function escapeDriveQueryValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")
}

/** Every mime a kind covers — `sheet` spans native Sheets and uploaded workbooks alike. */
function mimesForKind(kind: WorkspaceKind): string[] {
  return kind === 'sheet'
    ? [WORKSPACE_MIME.sheet, ...Object.keys(UPLOADED_SPREADSHEET_FORMATS)]
    : [WORKSPACE_MIME[kind]]
}

export function buildFilesQuery(options: { text?: string; kind?: WorkspaceKind } = {}): string {
  const clauses = ['trashed = false']
  const kinds = options.kind ? [options.kind] : (Object.keys(WORKSPACE_MIME) as WorkspaceKind[])
  const mimes = kinds.flatMap(mimesForKind).map((mime) => `mimeType = '${mime}'`)
  clauses.push(mimes.length === 1 ? mimes[0] : `(${mimes.join(' or ')})`)
  if (options.text) {
    const value = escapeDriveQueryValue(options.text)
    clauses.push(`(name contains '${value}' or fullText contains '${value}')`)
  }
  return clauses.join(' and ')
}

const FILE_FIELDS =
  'id, name, mimeType, modifiedTime, version, capabilities(canEdit,canComment,canListChildren), webViewLink, appProperties'

function resourceKeyHeaders(id: string, key?: string): Record<string, string> | undefined {
  if (!key || !/^[\w-]+$/.test(key) || !/^[\w-]+$/.test(id)) return undefined
  return { 'X-Goog-Drive-Resource-Keys': `${id}/${key}` }
}

function filesListUrl(q: string, pageSize: number, orderBy: string): URL {
  const url = driveApiUrl(DRIVE_FILES_URL)
  // Listing needs its own shared-drive opt-in on top of supportsAllDrives.
  url.searchParams.set('includeItemsFromAllDrives', 'true')
  url.searchParams.set('q', q)
  url.searchParams.set('orderBy', orderBy)
  url.searchParams.set('pageSize', String(pageSize))
  return url
}

/** files.list with a raw Drive query. */
export async function listFiles(
  client: GoogleClient,
  options: { q: string; orderBy?: string; limit?: number },
): Promise<DriveFile[]> {
  const url = filesListUrl(options.q, options.limit ?? 10, options.orderBy ?? 'modifiedTime desc')
  url.searchParams.set('fields', `files(${FILE_FIELDS})`)
  const body = await client.getJson<{ files?: DriveFile[] }>(url.toString())
  return body.files ?? []
}

interface FolderListing {
  files?: Array<DriveFile & { shortcutDetails?: { targetId: string; targetMimeType?: string } }>
  nextPageToken?: string
  incompleteSearch?: boolean
}

/** A folder can contain subfolders and arbitrary uploads. Drive search's Workspace filter would hide them. */
export async function listFolderPage(
  client: GoogleClient,
  folderId: string,
  options: { pageToken?: string; resourceKey?: string } = {},
): Promise<FolderListing> {
  const url = filesListUrl(`'${escapeDriveQueryValue(folderId)}' in parents and trashed = false`, 50, 'name_natural')
  url.searchParams.set(
    'fields',
    'nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,webViewLink,shortcutDetails(targetId,targetMimeType))',
  )
  if (options.pageToken) url.searchParams.set('pageToken', options.pageToken)
  return client.getJson<FolderListing>(url.toString(), resourceKeyHeaders(folderId, options.resourceKey))
}

export async function searchFiles(
  client: GoogleClient,
  options: { text?: string; kind?: WorkspaceKind; limit?: number } = {},
): Promise<DriveFile[]> {
  return await listFiles(client, { q: buildFilesQuery(options), limit: options.limit })
}

export async function getFile(client: GoogleClient, fileId: string, resourceKey?: string): Promise<DriveFile> {
  const url = driveApiUrl(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`)
  url.searchParams.set('fields', FILE_FIELDS)
  return await client.getJson<DriveFile>(url.toString(), resourceKeyHeaders(fileId, resourceKey))
}

export async function exportFile(client: GoogleClient, fileId: string, mimeType: string): Promise<string> {
  const url = new URL(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}/export`)
  url.searchParams.set('mimeType', mimeType)
  return await client.getText(url.toString())
}

/** Binary export — e.g. a Doc as application/pdf for visual review. */
export async function exportFileBytes(client: GoogleClient, fileId: string, mimeType: string): Promise<Uint8Array> {
  const url = new URL(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}/export`)
  url.searchParams.set('mimeType', mimeType)
  return await client.getBytes(url.toString())
}

/** Permanently delete a file (bypasses trash). Used to clean up staged uploads. */
export async function deleteFile(client: GoogleClient, fileId: string): Promise<void> {
  await client.request(driveApiUrl(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`).toString(), {
    method: 'DELETE',
  })
}

/**
 * Copy a file (e.g. a branded template deck) under a new name. A Workspace
 * `mimeType` makes Drive convert on the way — an uploaded .xlsx copies into
 * a native Sheet; without it an uploaded file copies as-is, still an Office
 * file every Docs/Sheets API refuses. `appProperties` are stamped on the
 * copy (how a converted twin remembers its source).
 */
export async function copyFile(
  client: GoogleClient,
  fileId: string,
  title: string,
  options: { mimeType?: string; appProperties?: Record<string, string> } = {},
): Promise<DriveFile> {
  const url = driveApiUrl(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}/copy`)
  url.searchParams.set('fields', FILE_FIELDS)
  const body: Record<string, unknown> = { name: title }
  if (options.mimeType) body.mimeType = options.mimeType
  if (options.appProperties) body.appProperties = options.appProperties
  return await client.postJson<DriveFile>(url.toString(), body)
}

/** Rename a file in place — e.g. replace a default "Copy of …" title. Nothing else changes. */
export async function renameFile(client: GoogleClient, fileId: string, name: string): Promise<DriveFile> {
  const url = driveApiUrl(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`)
  url.searchParams.set('fields', FILE_FIELDS)
  const res = await client.request(url.toString(), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
  return (await res.json()) as DriveFile
}

export type ShareRole = 'reader' | 'commenter' | 'writer'

/**
 * Grant access: either to one account by email (with notification), or via
 * anyone-with-link. Outward-facing — callers gate it behind explicit intent.
 */
export async function shareFile(
  client: GoogleClient,
  fileId: string,
  options: { role: ShareRole; emailAddress?: string; anyoneWithLink?: boolean },
): Promise<{ id: string }> {
  const url = driveApiUrl(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}/permissions`)
  url.searchParams.set('fields', 'id')
  if (options.emailAddress) url.searchParams.set('sendNotificationEmail', 'true')
  const body = options.anyoneWithLink
    ? { type: 'anyone', role: options.role }
    : { type: 'user', role: options.role, emailAddress: options.emailAddress }
  return await client.postJson<{ id: string }>(url.toString(), body)
}

// ── Upload with conversion (markdown → Google Doc) ─────────────────────

export const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files'

/** RFC 2387 multipart/related body: JSON metadata part + content part. */
export function buildMultipartBody(metadata: unknown, content: string, contentType: string, boundary: string): string {
  return [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${contentType}`,
    '',
    content,
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

/** Binary variant of buildMultipartBody — byte-identical framing, raw content bytes. */
export function buildBinaryMultipartBody(
  metadata: unknown,
  content: Uint8Array,
  contentType: string,
  boundary: string,
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder()
  const head = encoder.encode(
    [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify(metadata),
      `--${boundary}`,
      `Content-Type: ${contentType}`,
      '',
      '',
    ].join('\r\n'),
  )
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`)
  const body = new Uint8Array(head.length + content.length + tail.length)
  body.set(head, 0)
  body.set(content, head.length)
  body.set(tail, head.length + content.length)
  return body
}

function multipartInit(metadata: unknown, content: string, contentType: string): RequestInit {
  const boundary = `sky-multipart-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`
  return {
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: buildMultipartBody(metadata, content, contentType, boundary),
  }
}

/** Upload raw bytes as a plain Drive file (no conversion) — e.g. staging an image for placement. */
export async function uploadFile(
  client: GoogleClient,
  options: { name: string; mimeType: string; data: Uint8Array },
): Promise<DriveFile> {
  const url = driveApiUrl(DRIVE_UPLOAD_URL)
  url.searchParams.set('uploadType', 'multipart')
  url.searchParams.set('fields', FILE_FIELDS)
  const boundary = `sky-multipart-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`
  const res = await client.request(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: buildBinaryMultipartBody(
      { name: options.name, mimeType: options.mimeType },
      options.data,
      options.mimeType,
      boundary,
    ),
  })
  return (await res.json()) as DriveFile
}

/** Create a Google Doc from markdown via Drive's import conversion. */
export async function createDocFromMarkdown(
  client: GoogleClient,
  options: { title: string; markdown: string },
): Promise<DriveFile> {
  const url = driveApiUrl(DRIVE_UPLOAD_URL)
  url.searchParams.set('uploadType', 'multipart')
  url.searchParams.set('fields', FILE_FIELDS)
  const init = multipartInit({ name: options.title, mimeType: WORKSPACE_MIME.doc }, options.markdown, 'text/markdown')
  const res = await client.request(url.toString(), { ...init, method: 'POST' })
  return (await res.json()) as DriveFile
}

/**
 * Upload local document bytes (PDF, docx, …) converted to a Google Doc via
 * Drive's import conversion — the only commentable/editable surface for a
 * PDF's text, since Drive renders API comments on PDF files nowhere.
 * Image-only pages are OCRed automatically; ocrLanguage (BCP 47) hints it.
 */
export async function importFileAsDoc(
  client: GoogleClient,
  options: { title: string; data: Uint8Array; contentType: string; ocrLanguage?: string },
): Promise<DriveFile> {
  const url = driveApiUrl(DRIVE_UPLOAD_URL)
  url.searchParams.set('uploadType', 'multipart')
  url.searchParams.set('fields', FILE_FIELDS)
  if (options.ocrLanguage) url.searchParams.set('ocrLanguage', options.ocrLanguage)
  const boundary = `sky-multipart-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`
  const res = await client.request(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: buildBinaryMultipartBody(
      { name: options.title, mimeType: WORKSPACE_MIME.doc },
      options.data,
      options.contentType,
      boundary,
    ),
  })
  return (await res.json()) as DriveFile
}

/**
 * Replace a Google Doc's entire content by re-importing markdown.
 * Destructive by design; prior content stays in Drive version history.
 */
export async function replaceFileWithMarkdown(
  client: GoogleClient,
  fileId: string,
  markdown: string,
): Promise<DriveFile> {
  const url = driveApiUrl(`${DRIVE_UPLOAD_URL}/${encodeURIComponent(fileId)}`)
  url.searchParams.set('uploadType', 'multipart')
  url.searchParams.set('fields', FILE_FIELDS)
  const init = multipartInit({}, markdown, 'text/markdown')
  const res = await client.request(url.toString(), { ...init, method: 'PATCH' })
  return (await res.json()) as DriveFile
}
