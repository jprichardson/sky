import { Buffer } from 'node:buffer'
import * as path from 'node:path'
import { slackSourceUrl } from '#shared/models/Message/slack/files.ts'
import { slackConnection } from '../../lib/agentSlack.ts'
import { SlackConnectionError, type SlackCredentials } from '../../lib/connection.ts'
import { requestSlackApi, SlackApiError } from '../../lib/slack-api.ts'

const SLACK_FILE_ID = /^F[A-Z0-9]{6,}$/
const FILES_PATH_ID = /^[A-Z0-9]+-(F[A-Z0-9]{6,})(?:-|$)/
const MAX_REDIRECTS = 2
const DOWNLOAD_TIMEOUT_MS = 30_000
const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024

const SUPPORTED_RASTER_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const FILETYPE_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
}
const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}
const PREVIEW_THUMB_KEYS = ['thumb_1024', 'thumb_960', 'thumb_800', 'thumb_720', 'thumb_480'] as const

export type SlackImageReadInput = {
  slackFile: string
  workspace?: string
}

export type SlackReadAttachment = {
  id?: string
  name: string
  title?: string
  mediaType?: string
  bytes?: number
  width?: number
  height?: number
  link?: string
  read_image?: SlackImageReadInput
}

export type SlackImageTarget = {
  fileId?: string
  directUrl?: string
  workspace?: string
  linkWorkspace?: string
  label: string
}

export type FetchedSlackImage = {
  data: Uint8Array
  mediaType: string
  ext: string
  name: string
  title?: string
  fileId?: string
  link?: string
  workspace: string
  preview?: boolean
}

export class SlackImageReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SlackImageReadError'
  }
}

export function isSlackFileDownloadHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === 'files.slack.com' || host === 'files.slack-gov.com'
}

function isSlackWorkspaceHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'app.slack.com' || isSlackFileDownloadHost(host)) return false
  return host.endsWith('.slack.com') || host.endsWith('.slack-gov.com')
}

function parseTrustedHttpsUrl(value: string): URL | undefined {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  return url
}

export function isSlackFileDownloadUrl(value: string): boolean {
  const url = parseTrustedHttpsUrl(value)
  return Boolean(url && isSlackFileDownloadHost(url.hostname))
}

/** Extract a Slack file ID (F…) from a files.slack.com download URL or Slack file permalink. */
export function extractSlackFileId(value: string): string | undefined {
  const trimmed = value.trim()
  if (SLACK_FILE_ID.test(trimmed)) return trimmed
  const url = parseTrustedHttpsUrl(trimmed)
  if (!url) return undefined
  const segments = url.pathname.split('/').filter(Boolean)
  if (isSlackFileDownloadHost(url.hostname)) {
    if ((segments[0] === 'files-pri' || segments[0] === 'files-tmb') && segments[1]) {
      const match = FILES_PATH_ID.exec(segments[1])
      if (match) return match[1]
    }
    return undefined
  }
  const host = url.hostname.toLowerCase()
  if (host === 'app.slack.com' || isSlackWorkspaceHost(host)) {
    if (segments[0] === 'files') {
      if (segments[1] && SLACK_FILE_ID.test(segments[1])) return segments[1]
      if (segments[2] && SLACK_FILE_ID.test(segments[2])) return segments[2]
    }
  }
  return undefined
}

/** True when a path string is an HTTPS Slack file permalink or files.slack.com URL. */
export function isSlackFileUrl(value: string): boolean {
  const url = parseTrustedHttpsUrl(value)
  if (!url) return false
  if (isSlackFileDownloadHost(url.hostname)) return true
  return Boolean(extractSlackFileId(url.href))
}

/** Parse a Slack file ID, file permalink, or files.slack.com URL into a fetch target. */
export function parseSlackImageTarget(input: {
  slackFile?: string
  path?: string
  workspace?: string
}): SlackImageTarget | undefined {
  const explicit = input.slackFile?.trim()
  const raw = explicit || input.path?.trim()
  if (!raw) return undefined
  const workspace = input.workspace?.trim() || undefined

  if (explicit && SLACK_FILE_ID.test(explicit)) {
    return { fileId: explicit, workspace, label: explicit }
  }

  const url = parseTrustedHttpsUrl(raw)
  if (!url) return undefined

  if (isSlackFileDownloadHost(url.hostname)) {
    const fileId = extractSlackFileId(url.href)
    const name = urlFileName(url.href)
    return {
      ...(fileId ? { fileId } : {}),
      directUrl: url.href,
      workspace,
      label: name ?? fileId ?? url.href,
    }
  }

  const fileId = extractSlackFileId(url.href)
  if (!fileId) return undefined
  const linkWorkspace = isSlackWorkspaceHost(url.hostname) ? url.origin : undefined
  return {
    fileId,
    ...(workspace ? { workspace } : {}),
    ...(linkWorkspace ? { linkWorkspace } : {}),
    label: urlFileName(url.href) ?? fileId,
  }
}

export async function readSlackCredentials(
  explicitWorkspace?: string,
  linkWorkspace?: string,
): Promise<SlackCredentials> {
  try {
    return await slackConnection.credentials(explicitWorkspace ?? linkWorkspace)
  } catch (error) {
    // An Enterprise Grid session can read a team link even when only the org is saved in Sky.
    if (
      !explicitWorkspace &&
      linkWorkspace &&
      error instanceof SlackConnectionError &&
      error.issue.reason === 'missing' &&
      !error.issue.workspace
    ) {
      return slackConnection.credentials()
    }
    throw error
  }
}

/** Sniff inert raster image formats from magic bytes so HTML login redirects never pass as images. */
export function detectRasterImageType(data: Uint8Array): { mediaType: string; ext: string } | undefined {
  if (data.byteLength < 12) return undefined
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => data[index] === byte)) {
    return { mediaType: 'image/png', ext: '.png' }
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { mediaType: 'image/jpeg', ext: '.jpg' }
  }
  const header = Buffer.from(data.subarray(0, 12)).toString('ascii')
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') {
    return { mediaType: 'image/webp', ext: '.webp' }
  }
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) {
    return { mediaType: 'image/gif', ext: '.gif' }
  }
  return undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function urlFileName(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined
  const url = parseTrustedHttpsUrl(rawUrl)
  if (!url) return undefined
  const last = url.pathname.split('/').filter(Boolean).at(-1)
  if (!last || SLACK_FILE_ID.test(last)) return undefined
  let decoded = last
  try {
    decoded = decodeURIComponent(last)
  } catch {
    /* keep raw segment */
  }
  const cleaned = decoded.trim()
  if (!cleaned || cleaned === 'download') return undefined
  return cleaned
}

function inferImageMediaType(name?: string, filetype?: string, url?: string): string | undefined {
  const ft = filetype?.trim().toLowerCase()
  if (ft && FILETYPE_TO_MIME[ft]) return FILETYPE_TO_MIME[ft]
  for (const candidate of [name, urlFileName(url)]) {
    if (!candidate) continue
    const ext = path.extname(candidate).toLowerCase()
    if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext]
  }
  return undefined
}

function extractTitleText(value: unknown): string | undefined {
  const direct = asNonEmptyString(value)
  if (direct) return direct
  const record = asRecord(value)
  return asNonEmptyString(record?.text)
}

function cleanLabel(label: string | undefined, name: string): string | undefined {
  if (!label || label === name) return undefined
  if (label.toLowerCase() === 'image' && path.extname(name)) return undefined
  return label
}

function isReadableImageMime(mediaType: string | undefined): boolean {
  if (!mediaType) return false
  return mediaType === 'image/*' || mediaType.toLowerCase().startsWith('image/')
}

function attachmentFromSlackFile(raw: unknown, workspace: string): SlackReadAttachment | undefined {
  const file = asRecord(raw)
  if (!file) return undefined
  const explicitId = asNonEmptyString(file.id)
  const id = explicitId && SLACK_FILE_ID.test(explicitId) ? explicitId : undefined
  const rawName = asNonEmptyString(file.name)
  const rawTitle = asNonEmptyString(file.title)
  const permalink = slackSourceUrl(asNonEmptyString(file.permalink))
  const privateUrl = slackSourceUrl(asNonEmptyString(file.url_private) ?? asNonEmptyString(file.url_private_download))
  const link = permalink ?? privateUrl
  const mode = asNonEmptyString(file.mode)?.toLowerCase()
  const fileAccess = asNonEmptyString(file.file_access)?.toLowerCase()
  const isExternal = file.is_external === true || mode === 'external'
  const mimetype = asNonEmptyString(file.mimetype)?.toLowerCase()
  const filetype = asNonEmptyString(file.filetype)?.toLowerCase()
  const name = rawName ?? rawTitle ?? urlFileName(link) ?? 'Slack attachment'
  const title = cleanLabel(rawTitle, name)
  const inferredMime = mimetype ?? inferImageMediaType(rawName ?? name, filetype, privateUrl ?? permalink)
  const image = isReadableImageMime(inferredMime)
  const resolvedId = id ?? (image && link ? extractSlackFileId(link) : undefined)
  const downloadUrl = privateUrl && isSlackFileDownloadUrl(privateUrl) ? privateUrl : undefined
  const unavailable = mode === 'tombstone' || fileAccess === 'file_not_found' || fileAccess === 'access_denied'
  const readImageTarget = image && !isExternal && !unavailable ? (resolvedId ?? downloadUrl) : undefined
  const bytes = asPositiveInt(file.size)
  const width = asPositiveInt(file.original_w)
  const height = asPositiveInt(file.original_h)

  return {
    ...(resolvedId ? { id: resolvedId } : {}),
    name,
    ...(title ? { title } : {}),
    ...(inferredMime ? { mediaType: inferredMime } : {}),
    ...(bytes ? { bytes } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(link ? { link } : {}),
    ...(readImageTarget ? { read_image: { slackFile: readImageTarget, workspace } } : {}),
  }
}

function attachmentFromImageBlock(raw: unknown, workspace: string): SlackReadAttachment | undefined {
  const block = asRecord(raw)
  if (!block || asNonEmptyString(block.type) !== 'image') return undefined
  const slackFile = asRecord(block.slack_file)
  const slackFileId = asNonEmptyString(slackFile?.id)
  const slackFileUrl = slackSourceUrl(asNonEmptyString(slackFile?.url))
  const imageUrl = slackSourceUrl(asNonEmptyString(block.image_url))
  const link = slackFileUrl ?? imageUrl
  const id =
    (slackFileId && SLACK_FILE_ID.test(slackFileId) ? slackFileId : undefined) ??
    (link ? extractSlackFileId(link) : undefined)
  const urlName = urlFileName(link)
  const label = extractTitleText(block.title) ?? asNonEmptyString(block.alt_text)
  const name = urlName ?? label ?? (id ? `${id}.png` : 'Slack image')
  const title = cleanLabel(label, name)
  const mediaType = inferImageMediaType(urlName ?? name, undefined, link) ?? 'image/*'
  const bytes = asPositiveInt(block.image_bytes)
  const width = asPositiveInt(block.image_width)
  const height = asPositiveInt(block.image_height)
  const slackDownloadUrl =
    (slackFileUrl && isSlackFileDownloadUrl(slackFileUrl) ? slackFileUrl : undefined) ??
    (imageUrl && isSlackFileDownloadUrl(imageUrl) ? imageUrl : undefined)
  const readImageTarget = id ?? slackDownloadUrl
  if (!link && !readImageTarget) return undefined

  return {
    ...(id ? { id } : {}),
    name,
    ...(title ? { title } : {}),
    mediaType,
    ...(bytes ? { bytes } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(link ? { link } : {}),
    ...(readImageTarget ? { read_image: { slackFile: readImageTarget, workspace } } : {}),
  }
}

function extractBlockAttachments(blocks: unknown, workspace: string, out: SlackReadAttachment[]): void {
  if (!Array.isArray(blocks)) return
  for (const raw of blocks) {
    const block = asRecord(raw)
    if (!block) continue
    const type = asNonEmptyString(block.type)
    if (type === 'image') {
      const entry = attachmentFromImageBlock(block, workspace)
      if (entry) out.push(entry)
    } else if (type === 'section') {
      const entry = attachmentFromImageBlock(block.accessory, workspace)
      if (entry) out.push(entry)
    } else if (type === 'context' && Array.isArray(block.elements)) {
      for (const element of block.elements) {
        const record = asRecord(element)
        // Only surface context images backed by a Slack file; ignore decorative tiny footer icons.
        if (record && asNonEmptyString(record.type) === 'image' && asRecord(record.slack_file)) {
          const entry = attachmentFromImageBlock(record, workspace)
          if (entry) out.push(entry)
        }
      }
    }
  }
}

function extractLegacyAttachments(attachments: unknown, workspace: string, out: SlackReadAttachment[]): void {
  if (!Array.isArray(attachments)) return
  for (const raw of attachments) {
    const item = asRecord(raw)
    if (!item) continue
    if (Array.isArray(item.files)) {
      for (const file of item.files) {
        const entry = attachmentFromSlackFile(file, workspace)
        if (entry) out.push(entry)
      }
    }
    if (Array.isArray(item.blocks)) {
      extractBlockAttachments(item.blocks, workspace, out)
    }
    const imageUrl = slackSourceUrl(asNonEmptyString(item.image_url))
    if (imageUrl) {
      const id = extractSlackFileId(imageUrl)
      const urlName = urlFileName(imageUrl)
      const label = asNonEmptyString(item.title) ?? asNonEmptyString(item.fallback)
      const name = urlName ?? label ?? 'Slack image'
      const title = cleanLabel(label, name)
      const mediaType = inferImageMediaType(urlName ?? name, undefined, imageUrl) ?? 'image/*'
      const bytes = asPositiveInt(item.image_bytes)
      const width = asPositiveInt(item.image_width)
      const height = asPositiveInt(item.image_height)
      const readImageTarget = id ?? (isSlackFileDownloadUrl(imageUrl) ? imageUrl : undefined)
      out.push({
        ...(id ? { id } : {}),
        name,
        ...(title ? { title } : {}),
        mediaType,
        ...(bytes ? { bytes } : {}),
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        link: imageUrl,
        ...(readImageTarget ? { read_image: { slackFile: readImageTarget, workspace } } : {}),
      })
    }
  }
}

function mergeAttachment(base: SlackReadAttachment, extra: SlackReadAttachment): SlackReadAttachment {
  return {
    ...((base.id ?? extra.id) ? { id: base.id ?? extra.id } : {}),
    name: base.name || extra.name,
    ...((base.title ?? extra.title) ? { title: base.title ?? extra.title } : {}),
    ...(base.mediaType && base.mediaType !== 'image/*'
      ? { mediaType: base.mediaType }
      : extra.mediaType
        ? { mediaType: extra.mediaType }
        : base.mediaType
          ? { mediaType: base.mediaType }
          : {}),
    ...((base.bytes ?? extra.bytes) ? { bytes: base.bytes ?? extra.bytes } : {}),
    ...((base.width ?? extra.width) ? { width: base.width ?? extra.width } : {}),
    ...((base.height ?? extra.height) ? { height: base.height ?? extra.height } : {}),
    ...((base.link ?? extra.link) ? { link: base.link ?? extra.link } : {}),
    ...((base.read_image ?? extra.read_image) ? { read_image: base.read_image ?? extra.read_image } : {}),
  }
}

/**
 * Extract all files and image attachments from a raw Slack message row (`files[]`,
 * Block Kit `blocks[]`, and legacy/shared `attachments[]`), deduplicating by Slack file ID
 * or URL while keeping the richest metadata.
 */
export function extractSlackMessageAttachments(
  row: { files?: unknown[] | null; blocks?: unknown[] | null; attachments?: unknown[] | null },
  workspace: string,
): SlackReadAttachment[] {
  const found: SlackReadAttachment[] = []
  if (Array.isArray(row.files)) {
    for (const file of row.files) {
      const entry = attachmentFromSlackFile(file, workspace)
      if (entry) found.push(entry)
    }
  }
  extractBlockAttachments(row.blocks, workspace, found)
  extractLegacyAttachments(row.attachments, workspace, found)

  const deduped: SlackReadAttachment[] = []
  const byKey = new Map<string, number>()
  for (const item of found) {
    const key = item.id ? `id:${item.id}` : item.link ? `link:${item.link}` : undefined
    if (key && byKey.has(key)) {
      const idx = byKey.get(key)!
      deduped[idx] = mergeAttachment(deduped[idx]!, item)
      continue
    }
    if (key) byKey.set(key, deduped.length)
    deduped.push(item)
  }
  return deduped
}

function formatByteCount(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new SlackImageReadError(
      `Slack image is ${formatByteCount(contentLength)}; the largest image Sky can read is ${formatByteCount(maxBytes)}.`,
    )
  }
  if (!response.body) {
    const data = new Uint8Array(await response.arrayBuffer())
    if (data.byteLength > maxBytes) {
      throw new SlackImageReadError(
        `Slack image is ${formatByteCount(data.byteLength)}; the largest image Sky can read is ${formatByteCount(maxBytes)}.`,
      )
    }
    return data
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new SlackImageReadError(
          `Slack image exceeds the ${formatByteCount(maxBytes)} limit and could not be read.`,
        )
      }
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

async function downloadSlackFileBytes(
  downloadUrl: string,
  credentials: SlackCredentials,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let currentUrl = parseTrustedHttpsUrl(downloadUrl)
  if (!currentUrl || !isSlackFileDownloadHost(currentUrl.hostname)) {
    throw new SlackImageReadError('Refused to send Slack credentials to a non-Slack file host.')
  }

  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    signal?.throwIfAborted()
    let response: Response
    try {
      response = await fetch(currentUrl.href, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${credentials.token}`,
          ...(credentials.cookie
            ? { Cookie: `d=${encodeURIComponent(credentials.cookie)}`, Referer: 'https://app.slack.com/' }
            : {}),
        },
        redirect: 'manual',
        signal: requestSignal,
      })
    } catch (error) {
      signal?.throwIfAborted()
      await slackConnection.reportFailure(credentials, 'network').catch(() => {})
      throw new SlackImageReadError(
        `Could not download the Slack image (${error instanceof Error ? error.message : 'network error'}).`,
      )
    }
    signal?.throwIfAborted()

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (!location || redirects === MAX_REDIRECTS) {
        throw new SlackImageReadError(
          'Slack redirected the image download instead of returning image bytes. Check your connection in Settings → Connections → Slack.',
        )
      }
      let nextUrl: URL
      try {
        nextUrl = new URL(location, currentUrl)
      } catch {
        throw new SlackImageReadError('Slack returned an invalid redirect for this image.')
      }
      if (
        nextUrl.protocol !== 'https:' ||
        nextUrl.username ||
        nextUrl.password ||
        nextUrl.port ||
        !isSlackFileDownloadHost(nextUrl.hostname)
      ) {
        throw new SlackImageReadError(
          'Slack rejected access to this image (sign-in redirect). Check your connection in Settings → Connections → Slack.',
        )
      }
      currentUrl = nextUrl
      continue
    }

    if (response.status === 429) {
      await response.body?.cancel().catch(() => {})
      await slackConnection.reportFailure(credentials, 'network').catch(() => {})
      throw new SlackImageReadError('Slack is limiting requests. Try again shortly.')
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {})
      throw new SlackImageReadError(
        'Slack rejected access to this image. Check your connection in Settings → Connections → Slack.',
      )
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {})
      throw new SlackImageReadError('Slack could not find this image for the connected account.')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new SlackImageReadError(`Slack returned HTTP ${response.status} while downloading this image.`)
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (contentType.includes('text/html')) {
      await response.body?.cancel().catch(() => {})
      throw new SlackImageReadError(
        'Slack returned an HTML page instead of image bytes. Check your connection in Settings → Connections → Slack.',
      )
    }

    return readResponseBytesWithLimit(response, maxBytes, signal)
  }

  throw new SlackImageReadError('Slack redirected the image download too many times.')
}

function formatSlackFileApiError(error: unknown, label: string): string {
  if (error instanceof SlackImageReadError) return error.message
  if (error instanceof SlackConnectionError) return error.message
  if (!(error instanceof SlackApiError)) return 'Check your connection in Settings → Connections → Slack.'
  switch (error.code) {
    case 'file_not_found':
    case 'file_deleted':
      return `Slack could not find ${label} for the connected account.`
    case 'access_denied':
    case 'not_in_channel':
    case 'missing_scope':
      return `The connected Slack account lacks permission to read ${label}. Check channel access and Slack file permissions.`
    case 'ratelimited':
      return 'Slack is limiting requests. Try again shortly.'
    default:
      return error.message
  }
}

function ensureRasterExtension(name: string, ext: string): string {
  const existing = path.extname(name).toLowerCase()
  if (EXT_TO_MIME[existing]) return name
  const cleaned = name.replace(/\.+$/, '') || 'slack-image'
  return `${cleaned}${ext}`
}

/**
 * Fetch a Slack-hosted image using Sky's saved Slack session.
 * Verifies metadata through `files.info` when a Slack file ID is known, enforces
 * strict host checks and byte caps, and verifies actual raster magic bytes.
 */
export async function fetchSlackImage(
  target: SlackImageTarget,
  options: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<FetchedSlackImage> {
  const { maxBytes = DEFAULT_MAX_IMAGE_BYTES, signal } = options
  signal?.throwIfAborted()

  const credentials = await readSlackCredentials(target.workspace, target.linkWorkspace)
  const { workspace } = credentials

  let downloadUrl: string | undefined
  let name = target.label
  let title: string | undefined
  let link = target.directUrl
  let preview = false

  if (target.fileId) {
    let infoPayload: Record<string, unknown>
    try {
      infoPayload = await requestSlackApi(credentials, 'files.info', { file: target.fileId }, signal)
    } catch (error) {
      signal?.throwIfAborted()
      throw new SlackImageReadError(formatSlackFileApiError(error, target.label))
    }
    const file = asRecord(infoPayload.file)
    if (!file) throw new SlackImageReadError(`Slack returned incomplete metadata for ${target.label}.`)

    const rawName = asNonEmptyString(file.name)
    const rawTitle = asNonEmptyString(file.title)
    name = rawName ?? rawTitle ?? target.label
    title = cleanLabel(rawTitle, name)
    link =
      slackSourceUrl(asNonEmptyString(file.permalink)) ?? slackSourceUrl(asNonEmptyString(file.url_private)) ?? link

    const mode = asNonEmptyString(file.mode)?.toLowerCase()
    const fileAccess = asNonEmptyString(file.file_access)?.toLowerCase()
    if (mode === 'tombstone' || fileAccess === 'file_not_found') {
      throw new SlackImageReadError(`Slack file "${name}" is no longer available.`)
    }
    if (fileAccess === 'access_denied') {
      throw new SlackImageReadError(`The connected Slack account does not have access to "${name}".`)
    }
    if (file.is_external === true || mode === 'external') {
      const externalUrl = slackSourceUrl(asNonEmptyString(file.external_url))
      throw new SlackImageReadError(
        `"${name}" is an external Slack link${externalUrl ? ` (${externalUrl})` : ''}, not a Slack-hosted image.`,
      )
    }

    const mimetype = asNonEmptyString(file.mimetype)?.toLowerCase()
    const filetype = asNonEmptyString(file.filetype)?.toLowerCase()
    const resolvedMime = mimetype ?? inferImageMediaType(name, filetype, link)
    if (resolvedMime && !resolvedMime.startsWith('image/')) {
      throw new SlackImageReadError(
        `"${name}" is a Slack ${resolvedMime} file, not a supported image (PNG, JPEG, GIF, WebP).`,
      )
    }

    const privateUrl =
      asNonEmptyString(file.url_private) ?? asNonEmptyString(file.url_private_download) ?? target.directUrl
    if (resolvedMime && !SUPPORTED_RASTER_MIME.has(resolvedMime)) {
      const thumbUrl = PREVIEW_THUMB_KEYS.map((key) => asNonEmptyString(file[key])).find(
        (candidate) => candidate && isSlackFileDownloadUrl(candidate),
      )
      if (!thumbUrl) {
        throw new SlackImageReadError(
          `"${name}" (${resolvedMime}) is not a supported image format (PNG, JPEG, GIF, WebP).`,
        )
      }
      downloadUrl = thumbUrl
      preview = true
    } else {
      const size = asPositiveInt(file.size)
      if (size && size > maxBytes) {
        throw new SlackImageReadError(
          `"${name}" is ${formatByteCount(size)}; the largest image Sky can read is ${formatByteCount(maxBytes)}.`,
        )
      }
      downloadUrl = privateUrl
    }
  } else {
    downloadUrl = target.directUrl
  }

  if (!downloadUrl || !isSlackFileDownloadUrl(downloadUrl)) {
    throw new SlackImageReadError(`Slack did not provide a downloadable private image URL for "${name}".`)
  }

  const data = await downloadSlackFileBytes(downloadUrl, credentials, maxBytes, signal)
  const detected = detectRasterImageType(data)
  if (!detected) {
    throw new SlackImageReadError(`"${name}" is not a supported raster image (PNG, JPEG, GIF, WebP).`)
  }

  return {
    data,
    mediaType: detected.mediaType,
    ext: detected.ext,
    name: ensureRasterExtension(name, detected.ext),
    ...(title ? { title } : {}),
    ...(target.fileId ? { fileId: target.fileId } : {}),
    ...(link ? { link } : {}),
    workspace,
    ...(preview ? { preview: true } : {}),
  }
}
