/**
 * Electron main process: starts the normal dsh desktop profile, serves the
 * already-built renderer from a privileged protocol, and carries API requests
 * across a narrow context-isolated IPC bridge.
 */

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, extname, relative, resolve, sep } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, protocol, shell, Tray } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import electronUpdater from 'electron-updater'
import { loadLayeredEnv } from '@gyaani/dsh-app-boot'
import { applyBakedEnv } from './baked-env.ts'
import { runProfile, type RunProfileOptions } from '@gyaani/dsh/profile-boot'
import type { Context } from '@gyaani/cordis'
import type {} from '@gyaani/dsh-agent'
import type {} from '@gyaani/dsh-client-connection'
import type {} from '@gyaani/dsh-client-modules'

const require = createRequire(import.meta.url)
const { autoUpdater } = electronUpdater
const APP_ORIGIN = 'gyaani-app://desktop'
const INTERNAL_ORIGIN = 'http://dsh.internal'
const STREAM_ID = /^[0-9a-f-]{36}$/i
/**
 * Headers the renderer may set on an `/api` request. The API client sends only
 * `content-type`; everything else the main process would forward is a header
 * the host reads as a fact about the caller, which the renderer must not author.
 */
const RENDERER_HEADERS = new Set(['accept', 'content-type'])

/** Fetch carrier used by the profile's ApiProxy and Connection interceptor chain. */
interface FetchCarrier {
  fetch(request: Request): Promise<Response>
}

/** One live stream plus the renderer that owns it. */
interface ActiveStream {
  readonly ownerId: number
  readonly abort: AbortController
}

/** Runtime state owned by the Electron main process. */
interface DesktopRuntime {
  readonly ctx: Context
  readonly carrier: FetchCarrier
  readonly frontendRoot: string
  readonly maxRequestBodyBytes: number
  readonly streams: Map<string, ActiveStream>
  readonly shutdown: (code: number) => Promise<void>
  window: BrowserWindow | undefined
  tray: Tray | undefined
  updateReady: boolean
  quitting: boolean
}

/** Register custom schemes before Electron observes any renderer navigation. */
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'gyaani-app',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: 'gyaani-plugin',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
])

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void start().catch((error: unknown) => {
    // Without a window there is no renderer to report through, and a silent
    // live process would look like a hung launch.
    // The stack, not the message: boot() appends the deepest cause's stack and
    // every per-entry failure to the message it throws, and only `stack`
    // carries the whole thing to a user who has no console to read.
    dialog.showErrorBox('Gyaani failed to start', error instanceof Error ? error.stack ?? error.message : String(error))
    app.exit(1)
  })
}

/** Start exactly one desktop host and renderer pair. */
async function start(): Promise<void> {
  await app.whenReady()
  // Electron installs a default File/Edit/View/Window menu when no application
  // menu is set. The product surface owns its own navigation, so the bar is
  // removed on the platforms where it sits inside the window. macOS keeps it:
  // its menu lives in the system bar and carries the standard Quit, Hide, and
  // clipboard accelerators, which have no other binding.
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  // Before the layers are assembled, so a fixed value lands in the inherited
  // layer and outranks both `.env` files — including `$DSH_HOME/.env`, which
  // belongs to the recipient. A developer build bakes nothing and this is a
  // no-op.
  const fixed = applyBakedEnv()
  if (fixed.length > 0) console.info(`desktop: configuration fixed by this build: ${fixed.join(', ')}`)
  const options: RunProfileOptions = {
    environment: loadLayeredEnv('dsh'),
    profile: 'desktop',
    patchFiles: [],
    args: [],
  }
  const { ctx, shutdown } = await runProfile(options)
  const runtime: DesktopRuntime = {
    ctx,
    carrier: ctx.connection.apiFetchHandler(),
    frontendRoot: resolve(require.resolve('@gyaani/dsh-web-frontend/dist/index.html'), '..'),
    maxRequestBodyBytes: ctx.connection.maxRequestBodyBytes,
    streams: new Map(),
    shutdown: code => shutdown.shutdown(code),
    window: undefined,
    tray: undefined,
    updateReady: false,
    quitting: false,
  }
  installProtocols(runtime)
  installIpc(runtime)
  runtime.window = createWindow(runtime, () => void quit(runtime))
  app.on('second-instance', () => {
    const window = runtime.window
    if (window === undefined) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })
  app.on('before-quit', (event) => {
    if (runtime.quitting) return
    event.preventDefault()
    void quit(runtime)
  })
  configureUpdates(runtime)
}

/** Create the normal renderer window with Node integration permanently disabled. */
function createWindow(runtime: DesktopRuntime, requestQuit: () => void): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 620,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: resolve(app.getAppPath(), 'lib/preload.cjs'),
    },
  })
  window.once('ready-to-show', () => { window.show() })
  window.on('close', (event) => {
    if (runtime.quitting) return
    if (hasActiveWork(runtime)) {
      event.preventDefault()
      window.hide()
      ensureTray(runtime, 'Gyaani is still working')
      return
    }
    event.preventDefault()
    requestQuit()
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // The preload attaches to whatever document this WebContents holds, so a
  // navigation off the application origin would hand the IPC bridge to that
  // page. Every renderer-visible link therefore leaves through the OS browser.
  window.webContents.on('will-navigate', (event, url) => {
    if (isApplicationUrl(url)) return
    event.preventDefault()
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url)
  })
  window.webContents.on('will-frame-navigate', (event) => {
    if (!isApplicationUrl(event.url)) event.preventDefault()
  })
  window.webContents.on('will-attach-webview', (event) => { event.preventDefault() })
  void window.loadURL(`${APP_ORIGIN}/index.html`)
  return window
}

/** Return whether a live agent has work beyond its idle phase. */
function hasActiveWork(runtime: DesktopRuntime): boolean {
  return runtime.ctx.agents.list().some(agent => agent.status !== 'idle')
}

/** End the profile first, then let Electron close its windows and process. */
async function quit(runtime: DesktopRuntime): Promise<void> {
  if (runtime.quitting) return
  runtime.quitting = true
  for (const stream of runtime.streams.values()) stream.abort.abort()
  runtime.streams.clear()
  runtime.tray?.destroy()
  runtime.tray = undefined
  await runtime.shutdown(0)
  app.quit()
}

/** End the profile before asking Electron's updater to replace the application. */
async function installUpdate(runtime: DesktopRuntime): Promise<void> {
  if (runtime.quitting) return
  runtime.quitting = true
  for (const stream of runtime.streams.values()) stream.abort.abort()
  runtime.streams.clear()
  runtime.tray?.destroy()
  runtime.tray = undefined
  await runtime.shutdown(0)
  autoUpdater.quitAndInstall()
}

/** Add the static app and approved client-bundle protocol handlers. */
function installProtocols(runtime: DesktopRuntime): void {
  protocol.handle('gyaani-app', async request => serveApplicationAsset(runtime, request.url))
  protocol.handle('gyaani-plugin', async request => servePluginBundle(runtime, request.url))
}

/**
 * Read one frontend asset, falling back to index only for application
 * navigation. The read is the only failure the fallback answers; a missing
 * boot-graph anchor is a build defect and fails loud.
 */
async function serveApplicationAsset(runtime: DesktopRuntime, rawUrl: string): Promise<Response> {
  const url = new URL(rawUrl)
  if (url.hostname !== 'desktop') return new Response('not found', { status: 404 })
  const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
  const target = resolve(runtime.frontendRoot, requested)
  if (!isWithin(runtime.frontendRoot, target)) return new Response('forbidden', { status: 403 })
  let body: Buffer<ArrayBuffer>
  try {
    body = await readFile(target)
  } catch {
    // A missing extension is an application route, so the SPA answers it;
    // anything else is a genuinely absent asset.
    if (extname(target) !== '') return new Response('not found', { status: 404 })
    return serveApplicationAsset(runtime, `${APP_ORIGIN}/index.html`)
  }
  if (basename(target) !== 'index.html') return new Response(body, { headers: { 'content-type': mimeType(target) } })
  // `<` closes a script element; U+2028 and U+2029 are JSON whitespace but JS
  // line terminators, so both break out of the literal this JSON is embedded in.
  const graph = JSON.stringify(runtime.ctx.clientModules.graph())
    .replaceAll('<', '\u003c')
    .replaceAll(' ', '\u2028')
    .replaceAll(' ', '\u2029')
  const source = body.toString('utf8')
  if (!source.includes('</head>')) {
    throw new Error(`desktop: ${target} has no </head> to carry the client boot graph`)
  }
  const html = source.replace('</head>', `<script>window.__DSH_BOOT__=${graph}</script></head>`)
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
}

/** Serve only the exact graph URL and file path the host composition approved. */
async function servePluginBundle(runtime: DesktopRuntime, rawUrl: string): Promise<Response> {
  const url = new URL(rawUrl)
  if (url.hostname !== 'bundle' || url.pathname !== '/') return new Response('not found', { status: 404 })
  const source = url.searchParams.get('url')
  if (source === null) return new Response('not found', { status: 404 })
  const entry = runtime.ctx.clientModules.graph().entries.find(candidate => candidate.url === source)
  if (entry === undefined) return new Response('not found', { status: 404 })
  const path = runtime.ctx.clientModules.clientPath(entry.id)
  if (path === undefined) return new Response('not found', { status: 404 })
  try {
    return new Response(await readFile(path), {
      headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' },
    })
  } catch {
    return new Response('not found', { status: 404 })
  }
}

/** Install fixed IPC endpoints after the host has supplied its carrier. */
function installIpc(runtime: DesktopRuntime): void {
  ipcMain.handle('dsh:fetch', async (event, value: unknown) => {
    assertRenderer(runtime, event)
    const request = toRequest(runtime, value, undefined)
    const response = await runtime.carrier.fetch(request)
    return {
      status: response.status,
      headers: [...response.headers.entries()],
      body: new Uint8Array(await response.arrayBuffer()),
    }
  })
  ipcMain.handle('dsh:open-stream', async (event, value: unknown) => {
    assertRenderer(runtime, event)
    const { id, path } = parseStreamRequest(value)
    const key = streamKey(event.sender.id, id)
    if (runtime.streams.has(key)) throw new Error('desktop: stream id is already active')
    const abort = new AbortController()
    runtime.streams.set(key, { ownerId: event.sender.id, abort })
    try {
      const response = await runtime.carrier.fetch(toRequest(runtime, { url: `${INTERNAL_ORIGIN}${path}`, method: 'GET', headers: [] }, abort.signal))
      if (!response.ok || response.body === null) throw new Error(`desktop: stream request failed with HTTP ${String(response.status)}`)
      void forwardStream(runtime, event.sender.id, id, key, response.body)
    } catch (error) {
      runtime.streams.delete(key)
      throw error
    }
  })
  ipcMain.on('dsh:close-stream', (event, value: unknown) => {
    assertRenderer(runtime, event)
    const id = parseStreamId(value)
    const key = streamKey(event.sender.id, id)
    runtime.streams.get(key)?.abort.abort()
  })
  ipcMain.handle('dsh:bundle-url', (event, value: unknown) => {
    assertRenderer(runtime, event)
    if (typeof value !== 'string') throw new Error('desktop: bundle URL must be a string')
    const entry = runtime.ctx.clientModules.graph().entries.find(candidate => candidate.url === value)
    if (entry === undefined) throw new Error('desktop: bundle URL is not in the composed graph')
    return `gyaani-plugin://bundle/?url=${encodeURIComponent(entry.url)}`
  })
  ipcMain.handle('dsh:check-for-updates', async (event) => {
    assertRenderer(runtime, event)
    if (app.isPackaged) await autoUpdater.checkForUpdates()
  })
  ipcMain.handle('dsh:restart-to-update', async (event) => {
    assertRenderer(runtime, event)
    if (runtime.updateReady) await installUpdate(runtime)
  })
}

/** Stream response chunks to exactly the renderer that opened the stream. */
async function forwardStream(
  runtime: DesktopRuntime,
  ownerId: number,
  id: string,
  key: string,
  body: ReadableStream<Uint8Array>,
): Promise<void> {
  try {
    for await (const chunk of body) {
      const window = runtime.window
      if (window === undefined || window.webContents.id !== ownerId) return
      window.webContents.send(`dsh:stream-chunk:${id}`, new Uint8Array(chunk))
    }
    runtime.window?.webContents.send(`dsh:stream-end:${id}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    runtime.window?.webContents.send(`dsh:stream-error:${id}`, message)
  } finally {
    runtime.streams.delete(key)
  }
}

/**
 * Validate a narrow renderer request and convert it to a same-process Fetch
 * request. Headers are rebuilt from the allowlist rather than forwarded, so
 * the renderer cannot author the caller facts the host's fences read.
 */
function toRequest(runtime: DesktopRuntime, value: unknown, signal: AbortSignal | undefined): Request {
  if (typeof value !== 'object' || value === null) throw new Error('desktop: request must be an object')
  const record = value as Record<string, unknown>
  if (typeof record.url !== 'string' || typeof record.method !== 'string' || !Array.isArray(record.headers)) {
    throw new Error('desktop: request fields are invalid')
  }
  const url = new URL(record.url)
  if (url.origin !== INTERNAL_ORIGIN || !url.pathname.startsWith('/api/')) {
    throw new Error('desktop: request URL is outside the API carrier')
  }
  const method = record.method.toUpperCase()
  if (method !== 'GET' && method !== 'POST') throw new Error('desktop: request method is not allowed')
  const headers = record.headers.flatMap((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
      throw new Error('desktop: request headers are invalid')
    }
    const name = pair[0].toLowerCase()
    return RENDERER_HEADERS.has(name) ? [[name, pair[1]] as [string, string]] : []
  })
  const body = record.body
  if (body !== undefined && !(body instanceof Uint8Array)) throw new Error('desktop: request body is invalid')
  if (body instanceof Uint8Array && body.byteLength > runtime.maxRequestBodyBytes) {
    throw new Error('desktop: request body exceeds the configured carrier limit')
  }
  const init: RequestInit = {
    method,
    headers,
    ...signal === undefined ? {} : { signal },
  }
  if (body instanceof Uint8Array) init.body = body as unknown as BodyInit
  return new Request(url, init)
}

/** Validate a stream-open payload. */
function parseStreamRequest(value: unknown): { id: string; path: '/api/events.mux' | '/api/events.host' } {
  if (typeof value !== 'object' || value === null) throw new Error('desktop: stream request must be an object')
  const record = value as Record<string, unknown>
  const id = parseStreamId(record)
  if (record.path !== '/api/events.mux' && record.path !== '/api/events.host') {
    throw new Error('desktop: stream path is not allowed')
  }
  return { id, path: record.path }
}

/** Validate a stream close payload. */
function parseStreamId(value: unknown): string {
  if (typeof value !== 'object' || value === null || typeof (value as { id?: unknown }).id !== 'string') {
    throw new Error('desktop: stream id is invalid')
  }
  const id = (value as { id: string }).id
  if (!STREAM_ID.test(id)) throw new Error('desktop: stream id is invalid')
  return id
}

/** Return an owner-specific stream key. */
function streamKey(ownerId: number, id: string): string {
  return `${String(ownerId)}:${id}`
}

/** Whether one navigation target stays inside the application origin. */
function isApplicationUrl(url: string): boolean {
  return url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`)
}

/**
 * Refuse IPC from anything but the live application renderer showing an
 * application document. The frame check is the one that survives a navigation
 * the guards above did not prevent, because the WebContents identity does not
 * change when its document does.
 */
function assertRenderer(runtime: DesktopRuntime, event: IpcMainEvent | IpcMainInvokeEvent): void {
  if (runtime.window?.webContents.id !== event.sender.id) {
    throw new Error('desktop: IPC sender is not the application renderer')
  }
  const frame = event.senderFrame
  if (frame === null || !isApplicationUrl(frame.url)) {
    throw new Error('desktop: IPC sender is not an application document')
  }
}

/** Whether a resolved filesystem target remains inside a configured root. */
function isWithin(root: string, target: string): boolean {
  const relation = relative(root, target)
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..')
}

/** MIME types needed by the Vite renderer artifacts. */
function mimeType(path: string): string {
  switch (extname(path)) {
    case '.css': return 'text/css; charset=utf-8'
    case '.js': return 'text/javascript; charset=utf-8'
    case '.json': return 'application/json'
    case '.map': return 'application/json'
    case '.svg': return 'image/svg+xml'
    case '.woff': return 'font/woff'
    case '.woff2': return 'font/woff2'
    case '.webmanifest': return 'application/manifest+json'
    default: return 'application/octet-stream'
  }
}

/** Wire updater state to native notification and the small activity/update tray. */
function configureUpdates(runtime: DesktopRuntime): void {
  if (!app.isPackaged) return
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('update-downloaded', () => {
    runtime.updateReady = true
    if (hasActiveWork(runtime)) {
      ensureTray(runtime, 'Update ready; Gyaani will restart when you choose')
      return
    }
    void dialog.showMessageBox({
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      message: 'An update is ready to install.',
      detail: 'Restart Gyaani to finish installing the update.',
    }).then((result) => {
      if (result.response === 0) void installUpdate(runtime)
      else ensureTray(runtime, 'Update ready')
    })
  })
  // An update check is best effort and must never take the app down with it:
  // the machine may be offline, the release feed may be private or empty, and
  // the very first release has nothing to compare against. Both paths need
  // covering — electron-updater reports failures by rejecting the promise AND
  // by emitting `error`, and an unhandled rejection here reaches the boot
  // guard installed by `runProfile`, which treats it as a fatal load failure
  // and exits a fully started app.
  autoUpdater.on('error', (error: unknown) => { reportUpdateCheckFailure(error) })
  autoUpdater.checkForUpdatesAndNotify().catch(reportUpdateCheckFailure)
}

/**
 * Report a failed update check without disturbing a running app.
 * @param error - the rejection or emitted updater error.
 */
function reportUpdateCheckFailure(error: unknown): void {
  console.warn(`desktop: update check failed: ${error instanceof Error ? error.message : String(error)}`)
}

/** Create or refresh the tray only while the app is hidden with work or an update pending. */
function ensureTray(runtime: DesktopRuntime, label: string): void {
  // Brand mark at 32px so the tray stays sharp on a HiDPI taskbar; inlined
  // because the packaged app has no file path a renderer URL could reach.
  const icon = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAAwFBMVEUAAADs5+v7+PvRycelmI6Ui4bb1NXi2tqzqqeak5G7s7DEubRtaGWvo5t7dnVaVVNhXVyEfHZPSUaQg3nMwr3i3eE4NTQWFhZZVFOalpjPzdFrY10qKCignqJMRD2Ng3lLRkPLxcZiXl09ODaLhYR8eXlycHK+s6xxa2l6cWhqZmWWjYa9uLlgXmCgoKLt4d2zsbNWVFafmJTX0tRGREWOgnhEQ0SwrbBAOjZBPz5xZluLiotyb20lIR2enKEAAADICoJuAAAAQHRSTlMA+/38/Pv8+vz8/P39/f39/fz9+/32FgIrbbb9DP39xzXUOyhndzfP3p1SyKv9a/+DRYbaR7UUhioUwUx0EmkAyaKeKwAAAWtJREFUeNrdkldyWzEMRQWCAHt5RcWWu52495q47H9ZIWW9yHaygeQO/84ZkHPB0ejfysb3x3UAuD1bm03/gh+uQAgB79k92PjKL1Z0rJgZ9z7h6XqhK6NwxG9/cBiiqmDdy0p4E/X+YcK4Kmi13hn4pHAwMW4uJ+joo+51oEFYEwIzad14rhf4tqGmJWvk/ju/ZgHnWB9pPCDQVkB0uiVpju4qf4ax2CQAa1j4NI8tIZFzTZbkzUkRxgoEaTDZJI5e6TZkn72jZKjpZBGAQRgCy8Kyl4DJGMTGVqFrqrBbJnDC2oTeQlZlSu96myJR120XYaYqypbZtKFWmLy2Ms+pK8bTooZqWO/zXGql2NqYUusNER2/Dj3UerBXmKOJbUAtS4jksNIfoBZhhRQb7ZzVoQhy+/cuDoDVYsdYzpIbkpPVtm4u6+uw790Ch3pF2Pn4IfYOscJCl1jeTz7/qOnsNAysFPRzf/Rf5ReI5BVKrSHNzgAAAABJRU5ErkJggg==')
  const created = runtime.tray === undefined
  const tray = runtime.tray ?? new Tray(icon)
  runtime.tray = tray
  tray.setToolTip(label)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label, enabled: false },
    { label: 'Show Gyaani', click: () => { runtime.window?.show(); runtime.window?.focus() } },
    ...(runtime.updateReady ? [{ label: 'Restart to update', click: () => { void installUpdate(runtime) } }] : []),
    { label: 'Quit', click: () => { void quit(runtime) } },
  ]))
  if (created) tray.on('click', () => { runtime.window?.show(); runtime.window?.focus() })
}
