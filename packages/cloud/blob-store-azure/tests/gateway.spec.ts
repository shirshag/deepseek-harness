import { describe, expect, it } from 'vitest'
import { BlobStoreError } from '@gyaani/dsh-blob-store'
import {
  downloadBlob,
  listBlobsPage,
  requestUrl,
  sharedKeyAuthorization,
  statBlob,
  uploadBlob,
  type FetchLike,
} from '../src/gateway.ts'

const ENDPOINT = {
  containerUrl: 'https://acct.blob.core.windows.net/container',
  authentication: { kind: 'sas' as const, sasToken: '?sig=abc' },
}

/** Build a minimal Response-like object for the gateway. */
function httpResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers })
}

function fetchReturning(response: Response | Error): { calls: Array<{ url: string; init?: RequestInit | undefined }>; impl: FetchLike } {
  const calls: Array<{ url: string; init?: RequestInit | undefined }> = []
  return {
    calls,
    impl: (url, init) => {
      calls.push({ url, init })
      return response instanceof Error ? Promise.reject(response) : Promise.resolve(response)
    },
  }
}

describe('requestUrl', () => {
  it('composes query and credential suffix', () => {
    expect(requestUrl(ENDPOINT, '')).toBe('https://acct.blob.core.windows.net/container?sig=abc')
    expect(requestUrl(ENDPOINT, 'restype=container')).toBe('https://acct.blob.core.windows.net/container?restype=container&sig=abc')
    const bare = { ...ENDPOINT, authentication: { kind: 'sas' as const, sasToken: 'sig=abc' } }
    expect(requestUrl(bare, '')).toBe('https://acct.blob.core.windows.net/container?sig=abc')
    expect(requestUrl(bare, 'restype=container')).toBe('https://acct.blob.core.windows.net/container?restype=container&sig=abc')
  })
})

describe('Shared Key authentication', () => {
  const authentication = { kind: 'sharedKey' as const, accountName: 'acct', accountKey: 'dGVzdC1rZXk=' }
  const endpoint = { containerUrl: ENDPOINT.containerUrl, authentication }

  it('signs canonicalized headers and resource with the account key', () => {
    expect(sharedKeyAuthorization(
      authentication,
      'GET',
      'https://acct.blob.core.windows.net/container?restype=container&comp=list',
      { 'x-ms-version': '2023-11-03', 'x-ms-date': 'Tue, 01 Sep 2026 12:00:00 GMT' },
    )).toBe('SharedKey acct:9pTWDH6H4UHy9UtQCLmLFAf4kxl9VZmXgXEVL9R98Z8=')
  })

  it('sends Shared Key headers without appending a credential query', async () => {
    const { calls, impl } = fetchReturning(httpResponse(200, '<Blobs></Blobs>'))
    await listBlobsPage(impl, endpoint, '', undefined, undefined)
    const request = calls[0]!
    const headers = request.init?.headers as Record<string, string>
    expect(new URL(request.url).searchParams.get('sig')).toBeNull()
    expect(headers.Authorization).toMatch(/^SharedKey acct:/)
    expect(headers['x-ms-date']).toMatch(/GMT$/)
  })

  it('authenticates blob download and upload requests', async () => {
    const calls: Array<{ url: string; init?: RequestInit | undefined }> = []
    const responses = [
      httpResponse(200, 'stored', { ETag: '"old"' }),
      httpResponse(201, '', { ETag: '"new"' }),
    ]
    const impl: FetchLike = (url, init) => {
      calls.push({ url, init })
      return Promise.resolve(responses.shift()!)
    }

    await expect(downloadBlob(impl, endpoint, 'docs/report.txt')).resolves.toEqual({
      data: new TextEncoder().encode('stored'),
      etag: '"old"',
    })
    await expect(uploadBlob(impl, endpoint, 'docs/report.txt', new TextEncoder().encode('updated'), {})).resolves.toEqual({ etag: '"new"' })

    expect(calls.map(call => call.init?.method)).toEqual(['GET', 'PUT'])
    expect(calls[0]?.url).toBe('https://acct.blob.core.windows.net/container/docs/report.txt')
    expect(calls[1]?.url).toBe('https://acct.blob.core.windows.net/container/docs/report.txt')
    const writeHeaders = calls[1]?.init?.headers as Record<string, string>
    expect(writeHeaders.Authorization).toMatch(/^SharedKey acct:/)
    expect(writeHeaders['Content-Length']).toBe('7')
    expect(writeHeaders['x-ms-blob-type']).toBe('BlockBlob')
  })
})

describe('listBlobsPage', () => {
  it('sends the listing query and parses the response', async () => {
    const { calls, impl } = fetchReturning(httpResponse(200, '<Blobs><Blob><Name>a.txt</Name></Blob></Blobs>'))
    const page = await listBlobsPage(impl, ENDPOINT, 'docs/', 5, undefined)
    expect(page.blobs.map(blob => blob.name)).toEqual(['a.txt'])
    const url = new URL(calls[0]!.url)
    expect(url.searchParams.get('restype')).toBe('container')
    expect(url.searchParams.get('comp')).toBe('list')
    expect(url.searchParams.get('delimiter')).toBe('/')
    expect(url.searchParams.get('prefix')).toBe('docs/')
    expect(url.searchParams.get('maxresults')).toBe('5')
    expect(calls[0]?.init?.method).toBe('GET')
  })

  it('omits optional parameters when absent and forwards markers', async () => {
    const { calls, impl } = fetchReturning(httpResponse(200, '<Blobs></Blobs>'))
    await listBlobsPage(impl, ENDPOINT, '', undefined, 'tok/en')
    const url = new URL(calls[0]!.url)
    expect(url.searchParams.get('prefix')).toBeNull()
    expect(url.searchParams.get('maxresults')).toBeNull()
    expect(url.searchParams.get('marker')).toBe('tok/en')
  })

  it.each([
    [404, 'BLOB_NOT_FOUND'],
    [403, 'BLOB_ACCESS_DENIED'],
    [500, 'BLOB_PROVIDER_ERROR'],
  ])('maps status %i to %s', async (status, code) => {
    const { impl } = fetchReturning(httpResponse(status, '', { 'x-ms-error-code': 'oops' }))
    await expect(listBlobsPage(impl, ENDPOINT, '', undefined, undefined)).rejects
      .toThrow(expect.objectContaining({ code }))
  })

  it('includes Azure\'s safe error code in a failed request diagnostic', async () => {
    const { impl } = fetchReturning(httpResponse(403, '', { 'x-ms-error-code': 'AuthenticationFailed' }))

    await expect(listBlobsPage(impl, ENDPOINT, '', undefined, undefined)).rejects
      .toThrow('Azure error code: AuthenticationFailed.')
  })

  it('retains Azure\'s authentication explanation for the local diagnostic script', async () => {
    const { impl } = fetchReturning(httpResponse(
      403,
      '<Error><AuthenticationErrorDetail>Server used a different canonical string.</AuthenticationErrorDetail></Error>',
      { 'x-ms-error-code': 'AuthenticationFailed' },
    ))

    await expect(listBlobsPage(impl, ENDPOINT, '', undefined, undefined)).rejects.toMatchObject({
      cause: {
        azureErrorCode: 'AuthenticationFailed',
        authenticationErrorDetail: 'Server used a different canonical string.',
      },
    })
  })

  it('wraps transport failures as BLOB_PROVIDER_ERROR with the cause chained', async () => {
    const failure = new TypeError('network down')
    const { impl } = fetchReturning(failure)
    await expect(listBlobsPage(impl, ENDPOINT, '', undefined, undefined)).rejects.toThrow(
      expect.objectContaining({ code: 'BLOB_PROVIDER_ERROR', cause: failure }),
    )
  })

  it('lets an already-aborted signal win before any request', async () => {
    const { impl } = fetchReturning(new Response('', { status: 200 }))
    const controller = new AbortController()
    controller.abort()
    await expect(listBlobsPage(impl, ENDPOINT, '', undefined, undefined, controller.signal)).rejects.toBeDefined()
  })

  it('prefers the abort reason over a mid-flight transport error', async () => {
    const controller = new AbortController()
    const impl: FetchLike = () => {
      controller.abort()
      return Promise.reject(new TypeError('network dropped first'))
    }
    let raised: unknown
    await listBlobsPage(impl, ENDPOINT, '', undefined, undefined, controller.signal).then(
      () => {},
      (error: unknown) => { raised = error },
    )
    expect(raised).toBeInstanceOf(Error)
    expect(raised).not.toBeInstanceOf(BlobStoreError)
  })
})

describe('downloadBlob', () => {
  it('returns bytes and the ETag header', async () => {
    const { impl } = fetchReturning(httpResponse(200, 'hello', { ETag: '"0xA"' }))
    const result = await downloadBlob(impl, ENDPOINT, 'dir/a b.txt')
    expect(result.data).toEqual(new TextEncoder().encode('hello'))
    expect(result.etag).toBe('"0xA"')
  })

  it('encodes each path segment but keeps separators', async () => {
    const { calls, impl } = fetchReturning(httpResponse(200, 'x'))
    await downloadBlob(impl, ENDPOINT, 'dir/a b.txt')
    expect(calls[0]?.url).toContain('/container/dir/a%20b.txt?sig=abc')
  })

  it('maps a missing blob to BLOB_NOT_FOUND', async () => {
    const { impl } = fetchReturning(httpResponse(404, ''))
    await expect(downloadBlob(impl, ENDPOINT, 'gone.txt')).rejects.toThrow(expect.objectContaining({ code: 'BLOB_NOT_FOUND' }))
  })
})

describe('statBlob', () => {
  it('reports existence with the ETag when present', async () => {
    const { impl } = fetchReturning(httpResponse(200, '', { ETag: '"0xB"' }))
    await expect(statBlob(impl, ENDPOINT, 'a.txt')).resolves.toEqual({ exists: true, etag: '"0xB"' })
  })

  it('reports absence on 404 and tolerates a missing ETag header', async () => {
    const missing = fetchReturning(httpResponse(404, ''))
    await expect(statBlob(missing.impl, ENDPOINT, 'a.txt')).resolves.toEqual({ exists: false })
    const bare = fetchReturning(httpResponse(200, ''))
    await expect(statBlob(bare.impl, ENDPOINT, 'a.txt')).resolves.toEqual({ exists: true })
  })
})

describe('uploadBlob', () => {
  it('sends block-blob headers without conditions when unconditional', async () => {
    const { calls, impl } = fetchReturning(httpResponse(201, '', { ETag: '"0xC"' }))
    const result = await uploadBlob(impl, ENDPOINT, 'out.bin', new Uint8Array([1, 2]), {}, undefined)
    expect(result).toEqual({ etag: '"0xC"' })
    const headers = calls[0]?.init?.headers as Record<string, string>
    expect(headers['x-ms-blob-type']).toBe('BlockBlob')
    expect(headers['If-Match']).toBeUndefined()
    expect(headers['If-None-Match']).toBeUndefined()
    expect(calls[0]?.init?.body).toBeDefined()
  })

  it('sends If-None-Match * for createIfAbsent and If-Match for replaceIfVersion', async () => {
    const create = fetchReturning(httpResponse(201, '', { ETag: '"1"' }))
    await uploadBlob(create.impl, ENDPOINT, 'n', new Uint8Array(), { ifNoneMatchStar: true }, undefined)
    expect((create.calls[0]?.init?.headers as Record<string, string>)['If-None-Match']).toBe('*')

    const replace = fetchReturning(httpResponse(201, '', { ETag: '"2"' }))
    await uploadBlob(replace.impl, ENDPOINT, 'r', new Uint8Array(), { ifMatch: '"0"' }, undefined)
    expect((replace.calls[0]?.init?.headers as Record<string, string>)['If-Match']).toBe('"0"')
  })

  it('maps a precondition failure to BLOB_CONFLICT', async () => {
    const { impl } = fetchReturning(httpResponse(412, ''))
    await expect(uploadBlob(impl, ENDPOINT, 'n', new Uint8Array(), { ifMatch: '"stale"' })).rejects.toThrow(
      expect.objectContaining({ code: 'BLOB_CONFLICT' }),
    )
  })

  it('reports an empty ETag when the response omits the header', async () => {
    const { impl } = fetchReturning(httpResponse(201, ''))
    await expect(uploadBlob(impl, ENDPOINT, 'n', new Uint8Array(), {})).resolves.toEqual({ etag: '' })
  })
})
