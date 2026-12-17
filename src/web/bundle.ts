import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants as zlib, gzip } from 'node:zlib'
import type { BunPlugin } from 'bun'
import type { NotebookAgent } from '#lib/agents/types.ts'
import { EXTENSIONS_DIR, listInstalled } from '#lib/extensions/installed.ts'
import dirnameFilename from '#lib/util/dirnameFilename.ts'
import { APP_MARKER } from './protocol.ts'

const { __dirname } = dirnameFilename(import.meta.url)

/**
 * The web app's client bundle and its shell HTML.
 *
 * The client (React + Mantine) is bundled by Bun itself on first request and
 * served from memory: no build step, no artifacts. The client sources under
 * ./client are build entrypoints read from disk, not imports, so `--watch`
 * never sees them change — instead their mtimes are checked on each asset
 * request and the bundle rebuilds when any of them is newer. Editing the
 * client and reloading the page is enough.
 *
 * Installed extensions' screens compile into the same bundle: the build
 * replaces client/extensionsGenerated.ts with one import per extension that
 * has a ui/index.tsx, and an extension's imports of React and Mantine resolve
 * to Sky's own copies, so there is one React on the page. An extension whose
 * screens fail to compile costs only its screens: the bundle is built again
 * without extensions and the failure is kept for the Extensions page.
 */

export interface ThemeAsset {
  build: string
  content: ArrayBuffer
  type: string
  /** The same bytes, compressed once when the bundle was built. */
  compressed: { br: ArrayBuffer; gzip: ArrayBuffer }
}

const CLIENT_DIR = path.join(__dirname, 'client')
const GENERATED = path.join(CLIENT_DIR, 'extensions', 'extensionsGenerated.ts')

/**
 * The app's icon is a still of Sky's voice cloud: the sphere alone for a browser tab, and on a white
 * tile for a phone's home screen, which takes a PNG and rounds the corners itself. The folder is
 * `icon`, not `icons`: the repo's ignore rule for macOS folder icons would hide the latter from git.
 */
const TAB_ICON = 'favicon.png'
const HOME_ICON = 'apple-touch-icon.png'
const INSTALL_ICONS = ['icon-192.png', 'icon-512.png']
export const APP_ICONS = [TAB_ICON, HOME_ICON, ...INSTALL_ICONS]
export const APP_ICONS_DIR = path.join(__dirname, 'icon')

/**
 * What a phone or browser reads to install Sky as an app of its own, served at /manifest.webmanifest.
 *
 * Check now and then whether phones have the Web Install API. With it a page shows an Install button
 * of its own (an `<install>` tag, or `navigator.install()`) pointed at this manifest, and Sky could
 * offer one on the phone. As of 2026-12-13 only Chrome and Edge 158 on a computer have it:
 *
 * - Android: Chrome promises it "later", with no date. https://chromestatus.com/feature/5183481574850560
 * - iPhone: WebKit opposes it, so installing stays Share, then Add to Home Screen.
 *   https://github.com/WebKit/standards-positions/issues/463
 *
 * Trust those two pages over MDN's table, which today marks Chrome on Android as having it.
 */
export const APP_MANIFEST = {
  name: 'Sky',
  short_name: 'Sky',
  id: '/',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#ffffff',
  icons: INSTALL_ICONS.map((name) => {
    const size = name.match(/\d+/)![0]
    return { src: `/${name}`, sizes: `${size}x${size}`, type: 'image/png' }
  }),
}

/**
 * The worker that keeps the app for when the Mac is out of reach (client/offline/): built beside
 * the page's script as a file of its own, and served from the root, because a worker may answer
 * only for pages at or below its own address.
 */
export const OFFLINE_WORKER = { asset: 'worker.js', path: '/sw.js' }

let built: { sourcesAt: number; assets: Promise<Map<string, ThemeAsset>> } | null = null
let extensionBuildError: string | null = null

/** The last extension build failure, in the bundler's words; null when the screens compiled. */
export function lastExtensionBuildError(): string | null {
  return extensionBuildError
}

type ScreenEntry = { id: string; slug: string; name: string; file: string; dir: string }

/** Installed, healthy extensions that have screens, by their real folders. */
async function extensionScreens(): Promise<ScreenEntry[]> {
  const entries: ScreenEntry[] = []
  for (const e of await listInstalled()) {
    if (e.problem || !e.enabled) continue
    const dir = await realpath(e.dir)
    const file = path.join(dir, 'ui', 'index.tsx')
    if (existsSync(file)) entries.push({ id: e.id, slug: e.slug, name: e.manifest.sky.name, file, dir })
  }
  return entries
}

function generatedModule(entries: ScreenEntry[]): string {
  const imports = entries.map((e, i) => `import * as e${i} from ${JSON.stringify(e.file)}`)
  const rows = entries.map(
    (e, i) =>
      `  { id: ${JSON.stringify(e.id)}, slug: ${JSON.stringify(e.slug)}, name: ${JSON.stringify(e.name)}, ui: e${i} },`,
  )
  return `${imports.join('\n')}\nexport const extensionModules = [\n${rows.join('\n')}\n]\n`
}

function extensionsPlugin(entries: ScreenEntry[]): BunPlugin {
  return {
    name: 'sky-extensions',
    setup(build) {
      build.onLoad({ filter: /extensionsGenerated\.ts$/ }, (args) =>
        args.path === GENERATED ? { loader: 'ts', contents: generatedModule(entries) } : undefined,
      )
    },
  }
}

/** The newest mtime among the client sources and the installed extensions' screens — a few dozen stats per request. */
async function clientSourcesAt(): Promise<number> {
  let latest = 0
  for (const name of await readdir(CLIENT_DIR, { recursive: true })) {
    const info = await stat(path.join(CLIENT_DIR, name))
    latest = Math.max(latest, info.mtimeMs)
  }
  if (existsSync(EXTENSIONS_DIR)) {
    latest = Math.max(latest, (await stat(EXTENSIONS_DIR)).mtimeMs)
    for (const author of await readdir(EXTENSIONS_DIR)) {
      const authorDir = path.join(EXTENSIONS_DIR, author)
      latest = Math.max(latest, (await lstat(authorDir)).mtimeMs)
    }
    for (const entry of await extensionScreens()) {
      const uiDir = path.dirname(entry.file)
      for (const name of await readdir(uiDir, { recursive: true })) {
        latest = Math.max(latest, (await stat(path.join(uiDir, name))).mtimeMs)
      }
    }
  }
  return latest
}

async function buildAssets(): Promise<Map<string, ThemeAsset>> {
  const once = (entries: ScreenEntry[]) =>
    Bun.build({
      entrypoints: [path.join(__dirname, 'client/main.tsx'), path.join(__dirname, 'client/offline/worker.ts')],
      target: 'browser',
      minify: true,
      // React's development build adds component timings to the tab's performance timeline on every refresh.
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [extensionsPlugin(entries)],
    })
  // Under `bun test`, a build can report files that are there as unresolvable: the runner's scan for
  // test files leaves cached folder handles read to their end, and the first build to re-read one of
  // them sees it empty (oven-sh/bun#22941; its fix, #36245, had not shipped as of Bun 1.4.3). That
  // read drops the bad handle, so a build that failed only on resolution is tried once more before
  // it counts. Any other failure stands.
  const unresolvedOnly = (messages: ReadonlyArray<BuildMessage | ResolveMessage>) => {
    const errors = messages.filter((message) => message.level === 'error')
    return errors.length > 0 && errors.every((message) => message.name === 'ResolveMessage')
  }
  const build = async (entries: ScreenEntry[]) => {
    try {
      const result = await once(entries)
      return result.success || !unresolvedOnly(result.logs) ? result : once(entries)
    } catch (error) {
      if (error instanceof AggregateError && unresolvedOnly(error.errors)) return once(entries)
      throw error
    }
  }

  // Bun.build throws on a failed build; either way a failure with extensions
  // is retried without them, so the web app never depends on an extension.
  const screens = await extensionScreens().catch(() => [])
  const failure = (error: unknown) =>
    error instanceof AggregateError
      ? error.errors.map((e) => String(e)).join('\n')
      : error instanceof Error
        ? error.message
        : String(error)
  let result: Awaited<ReturnType<typeof build>> | null = null
  if (screens.length > 0) {
    try {
      result = await build(screens)
      extensionBuildError = result.success ? null : result.logs.map((log) => String(log)).join('\n')
      if (!result.success) result = null
    } catch (error) {
      extensionBuildError = failure(error)
    }
  } else {
    extensionBuildError = null
  }
  result ??= await build([])

  if (!result.success) {
    const detail = result.logs.map((log) => String(log)).join('\n')
    throw new Error(`theme client build failed:\n${detail}`)
  }

  const assets = new Map<string, ThemeAsset>()
  const outputs = await Promise.all(
    result.outputs.map(async (output) => ({ name: path.basename(output.path), bytes: await output.arrayBuffer() })),
  )
  // A CSS-only or extension-only change must also change /sw.js so the browser installs the whole set.
  const hash = createHash('sha256').update(renderAppHtml('sky · Today'))
  for (const { name, bytes } of outputs.toSorted((a, b) => a.name.localeCompare(b.name)))
    hash.update(name).update(new Uint8Array(bytes))
  const buildId = hash.digest('hex')
  for (const { name, bytes } of outputs) {
    const type = name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'
    const content = name.endsWith('.js')
      ? await new Blob([`globalThis.__SKY_BUILD__="${buildId}";\n`, bytes]).arrayBuffer()
      : bytes
    assets.set(name, { build: buildId, content, type, compressed: await compress(content) })
  }
  return assets
}

const compressBrotli = promisify(brotliCompress)
const compressGzip = promisify(gzip)

/**
 * Both compressed forms of an asset, made when the bundle is built. Brotli's strongest setting is
 * about a tenth smaller but takes seconds on the script; this one takes about a tenth of a second,
 * so editing the client and reloading stays quick.
 */
async function compress(content: ArrayBuffer): Promise<ThemeAsset['compressed']> {
  const bytes = new Uint8Array(content)
  const [br, gz] = await Promise.all([
    compressBrotli(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 9, [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length } }),
    compressGzip(bytes),
  ])
  const whole = (buffer: Buffer) =>
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  return { br: whole(br), gzip: whole(gz) }
}

/** The asset in the smallest form the browser's Accept-Encoding header allows; as it is when the header names neither. */
export function assetBody(
  asset: ThemeAsset,
  acceptEncoding: string | undefined,
): { body: ArrayBuffer; encoding?: 'br' | 'gzip' } {
  const accepted = new Set(
    (acceptEncoding ?? '')
      .split(',')
      .map((part) => part.trim().toLowerCase().split(';'))
      // "br;q=0" refuses an encoding by name.
      .filter(([, ...params]) => !params.some((param) => /^\s*q=0(\.0*)?\s*$/.test(param)))
      .map(([name]) => name!.trim()),
  )
  if (accepted.has('br')) return { body: asset.compressed.br, encoding: 'br' }
  if (accepted.has('gzip')) return { body: asset.compressed.gzip, encoding: 'gzip' }
  return { body: asset.content }
}

export async function getThemeAsset(name: string): Promise<ThemeAsset | undefined> {
  const sourcesAt = await clientSourcesAt()
  if (!built || sourcesAt > built.sourcesAt) built = { sourcesAt, assets: buildAssets() }
  try {
    return (await built.assets).get(name)
  } catch (err) {
    built = null
    throw err
  }
}

export function renderAppHtml(title: string, agent?: NotebookAgent): string {
  // The first frame should identify the right notebook, even before the first service poll.
  const identity = agent ? ` data-agent="${encodeURIComponent(JSON.stringify(agent))}"` : ''
  return `<!doctype html>
<html lang="en" data-mantine-color-scheme="light">
  <head>
    <meta charset="UTF-8" />
    ${APP_MARKER}
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <link rel="icon" type="image/png" href="/${TAB_ICON}" />
    <link rel="apple-touch-icon" href="/${HOME_ICON}" />
    <meta name="apple-mobile-web-app-title" content="Sky" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#242424" />
    <style>html { font-size: 112.5%; }</style>
    <link rel="stylesheet" href="/_assets/main.css" />
  </head>
  <body>
    <div id="root"${identity}></div>
    <script type="module" src="/_assets/main.js"></script>
  </body>
</html>
`
}
