/** The worker, SPA and service share this wire contract. Missing queue versions are the original format. */
export const API_VERSION = 1
export const QUEUE_VERSION = 2
export const SUPPORTED_QUEUES: readonly number[] = [1, QUEUE_VERSION]
export const BUILD_HEADER = 'x-sky-build'
/** Identifies SPA navigations, including deep links. Separate HTML documents bypass the saved shell. */
export const APP_MARKER = '<meta name="sky-app-shell" content="1" />'
export const API_HEADER = 'x-sky-api'
export const QUEUE_HEADER = 'x-sky-queue'
export const REQUEST_HEADER = 'x-sky-request'
export const ACK_HEADER = 'x-sky-confirmed'
export const SYNC_TAG = 'sky-day-changes'
export const clientBuild = () => (globalThis as { __SKY_BUILD__?: string }).__SKY_BUILD__ ?? 'development'
