import { describe, expect, it } from 'vitest'
import type { BlobListResult } from '@gyaani/dsh-blob-store'
import { AZURE_BLOB_PROVIDER_ID, AzureBlobProvider } from '../src/provider.ts'
import type { FetchLike } from '../src/gateway.ts'

const TARGET = {
  containerUrl: 'https://acct.blob.core.windows.net/container',
  authentication: { kind: 'sas' as const, sasToken: '?sig=abc' },
}

function httpResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers })
}

function provider(
  target: typeof TARGET | undefined,
  impl: FetchLike = () => Promise.resolve(httpResponse(200, '')),
): AzureBlobProvider {
  return new AzureBlobProvider({
    scopePrefix: 'scope',
    resolveTarget: () => Promise.resolve(target),
    fetchImpl: impl,
  })
}

describe('AzureBlobProvider', () => {
  it('is always available and carries the stable registry id', () => {
    const azure = provider(TARGET)
    expect(azure.available()).toBe(true)
    expect(azure.id).toBe(AZURE_BLOB_PROVIDER_ID)
  })

  it('maps listing entries to root-relative paths with metadata', async () => {
    const xml = [
      '<Blobs>',
      '<Blob><Name>scope/docs/a.txt</Name><Properties><Content-Length>7</Content-Length>',
      '<Etag>&quot;0x1&quot;</Etag><Last-Modified>Tue, 25 Aug 2026 10:00:00 GMT</Last-Modified></Properties></Blob>',
      '<BlobPrefix>scope/docs/sub/</BlobPrefix>',
      '</Blobs><NextMarker>m1</NextMarker>',
    ].join('')
    const azure = provider(TARGET, () => Promise.resolve(httpResponse(200, xml)))
    const page: BlobListResult = await azure.list({ path: 'docs' })
    expect(page.entries).toEqual([
      { kind: 'blob', path: 'docs/a.txt', size: 7, etag: '"0x1"', lastModified: '2026-08-25T10:00:00.000Z' },
      { kind: 'prefix', path: 'docs/sub/' },
    ])
    expect(page.continuationToken).toBe('m1')
  })

  it('keeps unparseable last-modified values verbatim and omits absent metadata', async () => {
    const xml = '<Blobs><Blob><Name>scope/b.txt</Name><Properties>'
      + '<Last-Modified>not-a-date</Last-Modified></Properties></Blob></Blobs>'
    const azure = provider(TARGET, () => Promise.resolve(httpResponse(200, xml)))
    await expect(azure.list({})).resolves.toEqual({
      entries: [{ kind: 'blob', path: 'b.txt', lastModified: 'not-a-date' }],
    })
  })

  it('reads through to the transport and reports bytes plus ETag', async () => {
    const azure = provider(TARGET, () => Promise.resolve(httpResponse(200, 'payload', { ETag: '"e1"' })))
    await expect(azure.read('a.txt')).resolves.toEqual({ data: new TextEncoder().encode('payload'), etag: '"e1"' })
  })

  it('publishes createIfAbsent writes as creates', async () => {
    const azure = provider(TARGET, () => Promise.resolve(httpResponse(201, '', { ETag: '"n1"' })))
    await expect(azure.write({ path: 'a.txt', data: new Uint8Array(), intent: { kind: 'createIfAbsent' } }))
      .resolves.toEqual({ operation: 'create', etag: '"n1"' })
  })

  it('publishes replaceIfVersion writes as updates', async () => {
    const azure = provider(TARGET, () => Promise.resolve(httpResponse(201, '', { ETag: '"u1"' })))
    await expect(azure.write({
      path: 'a.txt',
      data: new Uint8Array(),
      intent: { kind: 'replaceIfVersion', etag: '"old"' },
    })).resolves.toEqual({ operation: 'update', etag: '"u1"' })
  })

  it('probes existence before unconditional writes to report the truth', async () => {
    const calls: Array<{ url: string; init?: RequestInit | undefined }> = []
    const impl: FetchLike = (url, init) => {
      calls.push({ url, init })
      if ((init?.method ?? 'GET') === 'HEAD') return Promise.resolve(httpResponse(200, '', { ETag: '"cur"' }))
      return Promise.resolve(httpResponse(201, '', { ETag: '"new"' }))
    }
    const azure = provider(TARGET, impl)
    await expect(azure.write({ path: 'a.txt', data: new Uint8Array() })).resolves.toEqual({ operation: 'update', etag: '"new"' })
    expect(calls[0]?.init?.method).toBe('HEAD')
  })

  it('reports a create for an unconditional write onto an absent object', async () => {
    const calls: Array<{ url: string; init?: RequestInit | undefined }> = []
    const impl: FetchLike = (url, init) => {
      calls.push({ url, init })
      if ((init?.method ?? 'GET') === 'HEAD') return Promise.resolve(httpResponse(404, ''))
      return Promise.resolve(httpResponse(201, '', { ETag: '"fresh"' }))
    }
    const azure = provider(TARGET, impl)
    await expect(azure.write({ path: 'a.txt', data: new Uint8Array() })).resolves.toEqual({ operation: 'create', etag: '"fresh"' })
  })

  it('fails operations with BLOB_CREDENTIAL_MISSING when nothing resolves', async () => {
    const azure = provider(undefined)
    await expect(azure.list({})).rejects.toThrow(expect.objectContaining({ code: 'BLOB_CREDENTIAL_MISSING' }))
    await expect(azure.read('a.txt')).rejects.toThrow(expect.objectContaining({ code: 'BLOB_CREDENTIAL_MISSING' }))
    await expect(azure.write({ path: 'a.txt', data: new Uint8Array() })).rejects
      .toThrow(expect.objectContaining({ code: 'BLOB_CREDENTIAL_MISSING' }))
  })

  it('fails operations with BLOB_CREDENTIAL_MISSING when the SAS is empty', async () => {
    const azure = provider({ containerUrl: TARGET.containerUrl, authentication: { kind: 'sas', sasToken: '' } })
    await expect(azure.read('a.txt')).rejects.toThrow(expect.objectContaining({ code: 'BLOB_CREDENTIAL_MISSING' }))
  })

  it('lets an already-aborted signal win before credential resolution', async () => {
    let resolverRan = false
    const azure = new AzureBlobProvider({
      scopePrefix: 'scope',
      resolveTarget: () => {
        resolverRan = true
        return Promise.resolve(TARGET)
      },
      fetchImpl: () => Promise.resolve(httpResponse(200, '')),
    })
    const controller = new AbortController()
    controller.abort()
    await expect(azure.read('a.txt', controller.signal)).rejects.toBeDefined()
    expect(resolverRan).toBe(false)
  })
})
