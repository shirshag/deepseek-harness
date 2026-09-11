/**
 * Context-isolated renderer bridge. This is the only renderer-adjacent module
 * that imports Electron; every exposed method has a fixed host action.
 */

import { contextBridge, ipcRenderer } from 'electron'

interface UnaryRequest {
  readonly url: string
  readonly method: string
  readonly headers: readonly (readonly [string, string])[]
  readonly body?: Uint8Array
}

interface StreamSinks {
  onChunk(chunk: Uint8Array): void
  onEnd(): void
  onError(message: string): void
}

const streamIdPattern = /^[0-9a-f-]{36}$/i

/** Generate a renderer-owned identifier which is also safe to use as an IPC routing key. */
function newStreamId(): string {
  const id = crypto.randomUUID()
  if (!streamIdPattern.test(id)) throw new Error('desktop preload: invalid generated stream id')
  return id
}

contextBridge.exposeInMainWorld('gyaaniDesktop', {
  fetch(request: UnaryRequest): Promise<unknown> {
    return ipcRenderer.invoke('dsh:fetch', request)
  },
  async openStream(path: string, sinks: StreamSinks): Promise<() => void> {
    const id = newStreamId()
    const chunkChannel = `dsh:stream-chunk:${id}`
    const endChannel = `dsh:stream-end:${id}`
    const errorChannel = `dsh:stream-error:${id}`
    const onChunk = (_event: Electron.IpcRendererEvent, payload: Uint8Array): void => { sinks.onChunk(payload) }
    const onEnd = (): void => { cleanup(); sinks.onEnd() }
    const onError = (_event: Electron.IpcRendererEvent, message: string): void => { cleanup(); sinks.onError(message) }
    const cleanup = (): void => {
      ipcRenderer.removeListener(chunkChannel, onChunk)
      ipcRenderer.removeListener(endChannel, onEnd)
      ipcRenderer.removeListener(errorChannel, onError)
    }
    ipcRenderer.on(chunkChannel, onChunk)
    ipcRenderer.once(endChannel, onEnd)
    ipcRenderer.once(errorChannel, onError)
    try {
      await ipcRenderer.invoke('dsh:open-stream', { id, path })
    } catch (error) {
      cleanup()
      throw error
    }
    return (): void => {
      cleanup()
      ipcRenderer.send('dsh:close-stream', { id })
    }
  },
  bundleUrl(url: string): Promise<string> {
    return ipcRenderer.invoke('dsh:bundle-url', url)
  },
  checkForUpdates(): Promise<void> {
    return ipcRenderer.invoke('dsh:check-for-updates')
  },
  restartToUpdate(): Promise<void> {
    return ipcRenderer.invoke('dsh:restart-to-update')
  },
})
