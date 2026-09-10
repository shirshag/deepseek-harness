/**
 * Renderer-safe declaration of the narrow Electron IPC transport. The preload
 * script owns Electron itself; client code only receives Fetch-like messages.
 */

/** A complete non-stream response transferred across Electron IPC. */
export interface ElectronUnaryResponse {
  /** HTTP-compatible response status. */
  readonly status: number
  /** Response headers in transfer-safe tuple form. */
  readonly headers: [string, string][]
  /** Complete binary response body. */
  readonly body: Uint8Array
}

/** One complete non-stream request transferred across Electron IPC. */
export interface ElectronUnaryRequest {
  /** Absolute request URL under the internal API authority. */
  readonly url: string
  /** HTTP method; the main process accepts only GET and POST. */
  readonly method: string
  /** Request headers in transfer-safe tuple form. */
  readonly headers: readonly (readonly [string, string])[]
  /** Complete binary request body, absent for GET and HEAD. */
  readonly body?: Uint8Array
}

/** Stream callbacks the preload invokes for an API event response. */
export interface ElectronStreamSinks {
  /** A received binary chunk. */
  onChunk(chunk: Uint8Array): void
  /** The host ended the response normally. */
  onEnd(): void
  /** The host ended the response with a display-safe error. */
  onError(message: string): void
}

/** The context-isolated API published by the Electron preload. */
export interface ElectronDesktopBridge {
  /** Dispatch one complete API request through the main-process carrier. */
  fetch(request: ElectronUnaryRequest): Promise<ElectronUnaryResponse>
  /** Start one API event stream and return its cancellation handle. */
  openStream(path: string, sinks: ElectronStreamSinks): Promise<() => void>
  /** Convert one host-approved client-bundle URL into a privileged protocol URL. */
  bundleUrl(url: string): Promise<string>
  /** Ask the desktop shell to check for an available update. */
  checkForUpdates(): Promise<void>
  /** Restart after an update has been downloaded. */
  restartToUpdate(): Promise<void>
}

declare global {
  interface Window {
    /** Present only in the context-isolated Electron renderer. */
    gyaaniDesktop?: ElectronDesktopBridge
  }
}

/**
 * Return the optional Electron bridge without coupling web builds to Electron.
 * @returns the preload API when the renderer runs inside the desktop shell.
 */
export function getElectronDesktopBridge(): ElectronDesktopBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.gyaaniDesktop
}

/**
 * Marshal one Fetch request across the bridge and rebuild its Response.
 * @param bridge - the preload API published to this renderer.
 * @param input - Fetch resource to request.
 * @param init - Optional request settings.
 * @returns the carrier response.
 */
export async function bridgeFetch(
  bridge: ElectronDesktopBridge,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init)
  const body = request.method === 'GET' || request.method === 'HEAD'
    ? undefined
    : new Uint8Array(await request.arrayBuffer())
  const response = await bridge.fetch({
    url: request.url,
    method: request.method,
    headers: [...request.headers.entries()],
    ...body === undefined ? {} : { body },
  })
  // IPC delivers bytes backed by an unspecified ArrayBufferLike, which the DOM
  // BodyInit union does not accept even though Response reads it correctly.
  return new Response(response.body as unknown as BodyInit, {
    status: response.status,
    headers: new Headers(response.headers),
  })
}

/**
 * Dispatch one Fetch request through Electron when present, otherwise use browser fetch.
 * @param input - Fetch resource to request.
 * @param init - Optional request settings.
 * @returns the carrier response.
 */
export async function carrierFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const bridge = getElectronDesktopBridge()
  if (bridge === undefined) return globalThis.fetch(input, init)
  return bridgeFetch(bridge, input, init)
}
