// Google Workspace integration: BYO-client OAuth with everything stored in the
// OS keychain, a thin authenticated fetch client, and Drive search/read
// primitives. No googleapis dependency — the API surface we use is small.

export {
  GOOGLE_SCOPES,
  GoogleAuthError,
  buildAuthUrl,
  exchangeCode,
  fetchAccountEmail,
  generatePkce,
  randomState,
  refreshAccessToken,
} from './oauth.ts'
export type { OAuthClient, PkcePair, TokenResponse } from './oauth.ts'

export { startLoopback } from './loopback.ts'
export type { LoopbackServer } from './loopback.ts'

export {
  APP_NAME,
  GOOGLE_APIS,
  GOOGLE_CLOUD_SETUP,
  GOOGLE_CLOUD_SETUP_STEPS,
  GOOGLE_CONSOLE_URL,
  GOOGLE_UNVERIFIED_APP_NOTE,
  enableApisUrl,
} from './setup.ts'
export type { SetupStep, SetupStepKey } from './setup.ts'

export {
  CLIENT_ENTRY_NAME,
  GOOGLE_SECRETS_CATEGORY,
  deleteAccountTokens,
  hasAnyOAuthClient,
  isClientEntryName,
  listAccountEmails,
  loadAccountClient,
  loadAccountTokens,
  loadDefaultClient,
  loadOAuthClient,
  loadProjectClient,
  parseStoredTokens,
  projectClientEntryName,
  saveAccountTokens,
  saveOAuthClient,
  saveProjectClient,
  serializeStoredTokens,
} from './tokens.ts'
export type { StoredTokens } from './tokens.ts'

export {
  startCloudSetup,
  WINDOW_CLOSED_MESSAGE,
  initialState as initialSetupState,
  leftoverProjects,
} from './cloudSetup/mod.ts'
export type {
  CloudSetupOptions,
  CloudSetupRun,
  CloudSetupState,
  NeedsYou,
  SetupPhaseKey,
  SetupPhaseView,
} from './cloudSetup/mod.ts'

export {
  AccountResolutionError,
  AmbiguousAccountError,
  accountLookupOrder,
  accountOrg,
  defaultAccountEmail,
  resolveAccountEmail,
  resolveNewItemAccountEmail,
} from './accounts.ts'

export { accountCategory } from './accountCategory.ts'

export { listOwnAddresses } from './ownAddresses.ts'

export { GoogleApiError, GoogleClient } from './client.ts'
export type { GoogleClientOptions } from './client.ts'

export {
  DRIVE_FILES_URL,
  DRIVE_FOLDER_MIME,
  DRIVE_UPLOAD_URL,
  EXPORT_MIME,
  UPLOADED_SPREADSHEET_FORMATS,
  WORKSPACE_MIME,
  buildBinaryMultipartBody,
  buildFilesQuery,
  buildMultipartBody,
  conversionTarget,
  copyFile,
  createDocFromMarkdown,
  deleteFile,
  escapeDriveQueryValue,
  exportFile,
  exportFileBytes,
  getFile,
  importFileAsDoc,
  listFiles,
  listFolderPage,
  renameFile,
  replaceFileWithMarkdown,
  searchFiles,
  shareFile,
  uploadFile,
  uploadedSpreadsheetFormat,
  workspaceKind,
} from './drive.ts'
export type { DriveFile, ShareRole, WorkspaceKind } from './drive.ts'

export {
  TWIN_SOURCE_KEY,
  TWIN_SOURCE_MODIFIED_KEY,
  ensureConvertedTwin,
  findConvertedTwin,
  twinName,
  twinProperties,
} from './convertedTwin.ts'
export type { ConvertedTwin } from './convertedTwin.ts'

export {
  DOCS_ALLOWED_REQUESTS,
  DOCS_API_URL,
  batchUpdateDoc,
  getDocOutline,
  getDocTabTexts,
  listDocSuggestionIds,
  listDocSuggestions,
  listDocTabs,
  summarizeDocument,
  validateDocsRequests,
} from './docs.ts'
export type { DocOutline, DocOutlineEntry, DocSuggestion, DocTabInfo, DocTabOutline, DocTabText } from './docs.ts'

export {
  RESTYLE_ROLES,
  checkRestyle,
  describeRestyleSpec,
  planRestyle,
  restyleDoc,
  validateRestyleSpec,
} from './docsRestyle.ts'
export type { RestyleCheck, RestyleResult, RestyleRole, RestyleSpec } from './docsRestyle.ts'

export {
  SLIDES_ALLOWED_REQUESTS,
  SLIDES_API_URL,
  batchUpdateSlides,
  computeElementCenterEmu,
  createPresentation,
  fetchThumbnailPng,
  getElementAnchor,
  getPresentationOutline,
  getSlideThumbnail,
  presentationUrl,
  summarizePresentation,
  validateSlidesRequests,
} from './slides.ts'
export type { ElementAnchor, PresentationOutline, SlideElementSummary, SlideSummary, SlideThumbnail } from './slides.ts'

export { EMU_PER_PT, SLIDE_DESIGN, SLIDE_THEMES, hexToRgb01, slideDesignPromptSection } from './design.ts'
export type { RgbColor, SlideTheme } from './design.ts'

export { compileDeck, compileSlide, composeSlides, parseMarks, slideObjectId } from './slidesCompose.ts'
export type { ComposedSlides, DeckSpec, ElementSpec, SlideSpec, StyleSpec } from './slidesCompose.ts'

export {
  SHEETS_ALLOWED_REQUESTS,
  SHEETS_API_URL,
  batchUpdateSpreadsheet,
  createSpreadsheet,
  extractChartIds,
  getSpreadsheetOutline,
  getValues,
  setValues,
  spreadsheetUrl,
  summarizeSpreadsheet,
  validateSheetsRequests,
} from './sheets.ts'
export type { CreatedSpreadsheet, SheetTabSummary, SpreadsheetOutline, UpdatedValues } from './sheets.ts'

export { isLikelyFileId, parseGoogleUrl, resolveFileRef } from './parseGoogleUrl.ts'
export type { ParsedGoogleUrl } from './parseGoogleUrl.ts'

export { csvToValues } from './csv.ts'

export { compactComments, createComment, createReply, deleteComment, listComments } from './comments.ts'
export type { CompactComment, DriveComment, DriveReply } from './comments.ts'

export { MAX_IMAGE_BYTES, driveImageUrl, sniffImageMime } from './images.ts'
export type { ImageMime } from './images.ts'

export {
  CALENDAR_API_URL,
  CALENDAR_READONLY_SCOPE,
  hasCalendarScope,
  listEvents,
  meetingDropReason,
} from './calendar.ts'
export type { CalendarAttendee, CalendarEvent } from './calendar.ts'

export {
  GMAIL_API_URL,
  GMAIL_SCOPE,
  createDraft,
  draftUrl,
  ensureLabel,
  getAttachment,
  getDraft,
  getLabelCounts,
  getMessage,
  getMessageAttachment,
  getThread,
  hasGmailScope,
  isInlineSignatureAttachment,
  listLabels,
  listSendAs,
  listThreads,
  modifyThread,
  parseRecipients,
  resolveLabel,
  resolveLabelId,
  threadIdFromDecimal,
  threadIdToDecimal,
  updateDraft,
} from './gmail.ts'
export type {
  GmailAddress,
  GmailAttachment,
  GmailDraft,
  GmailLabel,
  GmailLabelCounts,
  GmailMessage,
  GmailThreadRef,
} from './gmail.ts'

export { renderEmailHtml } from './emailHtml.ts'
