/** Electron IPC API carrier: the preload keeps Electron out of the renderer module graph. */

import { AbstractApiClient } from './api.ts'
import { bridgeFetch, getElectronDesktopBridge, type ElectronDesktopBridge } from './electron-bridge.ts'

/** Renderer carrier backed by the context-isolated Electron bridge. */
export class ElectronApiClient extends AbstractApiClient {
  protected async doFetch(input: URL, init?: RequestInit): Promise<Response> {
    const bridge = getElectronDesktopBridge()
    if (bridge === undefined) throw new Error('client-connection: Electron bridge is unavailable')
    if (input.pathname === '/api/events.mux' || input.pathname === '/api/events.host') {
      return this.openStreamResponse(bridge, input.pathname, init?.signal)
    }
    return bridgeFetch(bridge, input, init)
  }

  protected override resolveBase(): string {
    return 'http://dsh.internal'
  }

  /**
   * Convert the preload's chunk callbacks into the Fetch stream the shared SSE
   * parser consumes. The host stream is released exactly once, by whichever of
   * the host, the caller's signal, or the reader ends it first.
   */
  private openStreamResponse(
    bridge: ElectronDesktopBridge,
    path: string,
    signal: AbortSignal | null | undefined,
  ): Promise<Response> {
    return new Promise((resolve, reject) => {
      let stop: (() => void) | undefined
      let closed = false
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined
      // `endBody` is false only for reader cancellation, where the stream is
      // already closing and closing its controller again throws.
      const release = (endBody: boolean): void => {
        if (closed) return
        closed = true
        stop?.()
        signal?.removeEventListener('abort', abort)
        if (endBody) controller?.close()
      }
      const abort = (): void => { release(true) }
      const body = new ReadableStream<Uint8Array>({
        start(nextController) {
          controller = nextController
          void bridge.openStream(path, {
            onChunk: (chunk) => { if (!closed) nextController.enqueue(chunk) },
            onEnd: () => { release(true) },
            onError: (message) => {
              if (closed) return
              closed = true
              signal?.removeEventListener('abort', abort)
              nextController.error(new Error(message))
            },
          }).then((nextStop) => {
            stop = nextStop
            // A caller that aborted before the host answered gets no abort
            // event, because the listener below was added after it fired.
            if (closed) nextStop()
            else if (signal?.aborted) release(true)
            resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
          }).catch(reject)
        },
        cancel: () => { release(false) },
      })
      signal?.addEventListener('abort', abort, { once: true })
    })
  }
}
