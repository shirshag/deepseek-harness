/**
 * Signed-URL staging contract. The URL arrives from the browser, so it is a
 * wire input: it must be a read-only, unexpired, allowlisted signed URL before
 * the host opens a socket, and the body must stay inside the configured cap
 * however the response describes itself.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertSignedReadUrl, signedUrlDestination, stageSignedUrl } from '../src/signed-url.ts'
import type { FetchLike } from '../src/signed-url.ts'
import { BlobStoreError } from '@gyaani/dsh-blob-store'
import { CloudWorkspaceService } from '../src/workspace-service.ts'
import { parsePushArgs } from '../src/push-tool.ts'

const HOSTS = ['*.blob.core.windows.net']
const FAR = '2099-01-01T00:00:00Z'
const NOW = Date.parse('2026-09-16T12:00:00Z')

/** A well-formed read-only signed URL. */
function url(overrides: Partial<Record<'host' | 'sig' | 'sp' | 'se' | 'scheme', string>> = {}): string {
  const host = overrides.host ?? 'gyaanidatalake.blob.core.windows.net'
  const params = new URLSearchParams()
  if (overrides.sig !== '') params.set('sig', overrides.sig ?? 'abc')
  if (overrides.sp !== '') params.set('sp', overrides.sp ?? 'r')
  if (overrides.se !== '') params.set('se', overrides.se ?? FAR)
  return `${overrides.scheme ?? 'https:'}//${host}/container/doc.pdf?${params.toString()}`
}

const roots: string[] = []

/** A fresh staging root, removed after the test. */
async function stageRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-kb-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/** A response body the Fetch types accept. */
function payload(bytes: readonly number[]): ArrayBuffer {
  return new Uint8Array(bytes).buffer
}

/** A transport returning `bytes` with the supplied headers. */
function transport(bytes: readonly number[], headers: Record<string, string> = {}, status = 200): FetchLike {
  return vi.fn(async () => new Response(payload(bytes), { status, headers }))
}

describe('assertSignedReadUrl', () => {
  it('accepts a read-only, unexpired, allowlisted URL', () => {
    expect(assertSignedReadUrl(url(), HOSTS, NOW).hostname).toBe('gyaanidatalake.blob.core.windows.net')
  })

  it('accepts an exact host in the allowlist', () => {
    expect(assertSignedReadUrl(url({ host: 'store.internal' }), ['store.internal'], NOW).hostname).toBe('store.internal')
  })

  it.each([
    ['a value that is not a URL', 'not a url', HOSTS, 'not a valid absolute URL'],
    ['a plaintext scheme', url({ scheme: 'http:' }), HOSTS, 'must use https'],
    ['a host outside the allowlist', url({ host: 'evil.example.com' }), HOSTS, 'is not in the configured allowlist'],
    ['a host that only suffix-matches without a label break', url({ host: 'evilblob.core.windows.net' }), ['*.blob.core.windows.net'], 'is not in the configured allowlist'],
    ['a bare allowlist suffix with no leading label', url({ host: 'blob.core.windows.net' }), ['*.blob.core.windows.net'], 'is not in the configured allowlist'],
    ['a missing signature', url({ sig: '' }), HOSTS, 'must carry a "sig"'],
    ['a write-capable signature', url({ sp: 'rw' }), HOSTS, 'must grant read-only access'],
    ['a missing permission parameter', url({ sp: '' }), HOSTS, 'must grant read-only access'],
    ['a missing expiry', url({ se: '' }), HOSTS, 'must carry a parsable "se"'],
    ['an unparsable expiry', url({ se: 'soon' }), HOSTS, 'must carry a parsable "se"'],
    ['an expiry in the past', url({ se: '2020-01-01T00:00:00Z' }), HOSTS, 'expired before the download started'],
  ])('refuses %s', (_case, candidate, hosts, message) => {
    expect(() => assertSignedReadUrl(candidate, hosts, NOW)).toThrow(message)
  })

  it('refuses a URL carrying credentials', () => {
    expect(() => assertSignedReadUrl(
      `https://user:pass@gyaanidatalake.blob.core.windows.net/c/d.pdf?sig=a&sp=r&se=${FAR}`,
      HOSTS,
      NOW,
    )).toThrow('must not carry credentials')
  })

  it('never echoes the signature in a failure message', () => {
    try {
      assertSignedReadUrl(url({ sp: 'rw' }), HOSTS, NOW)
      expect.unreachable('the URL should have been refused')
    } catch (error) {
      expect((error as Error).message).not.toContain('abc')
    }
  })
})

describe('signedUrlDestination', () => {
  it('nests the document under its knowledge base so the file keeps its own name', () => {
    expect(signedUrlDestination({ kbId: 'kb1', docId: 'd1', fileName: 'Inference Engineering.pdf' }))
      .toBe('kb/kb1/d1/Inference Engineering.pdf')
  })

  it('separates two documents that share a file name', () => {
    const first = signedUrlDestination({ kbId: 'kb1', docId: 'd1', fileName: 'ESG.pdf' })
    const second = signedUrlDestination({ kbId: 'kb1', docId: 'd2', fileName: 'ESG.pdf' })
    expect(first).not.toBe(second)
  })

  it('replaces characters no Windows path may hold', () => {
    expect(signedUrlDestination({ kbId: 'kb1', docId: 'd1', fileName: 'Q1:2026 <draft>.pdf' }))
      .toBe('kb/kb1/d1/Q1_2026 _draft_.pdf')
  })

  it.each([
    ['an empty identifier', { kbId: '', docId: 'd1', fileName: 'x.pdf' }],
    ['a traversal segment', { kbId: '..', docId: 'd1', fileName: 'x.pdf' }],
    ['a nested identifier', { kbId: 'a/b', docId: 'd1', fileName: 'x.pdf' }],
    ['a backslash in the identifier', { kbId: 'a\\b', docId: 'd1', fileName: 'x.pdf' }],
    ['a current-directory segment', { kbId: 'kb1', docId: '.', fileName: 'x.pdf' }],
    ['a control character in the file name', { kbId: 'kb1', docId: 'd1', fileName: `x${String.fromCharCode(0)}.pdf` }],
  ])('refuses %s', (_case, request) => {
    expect(() => signedUrlDestination(request)).toThrow('is not a usable path segment')
  })
})

describe('stageSignedUrl', () => {
  it('writes the document under the staging root and reports its version', async () => {
    const root = await stageRoot()
    const fetchImpl = transport([1, 2, 3], { etag: '"v1"' })
    const staged = await stageSignedUrl(
      root,
      { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
      { maxObjectBytes: 1024, allowedHosts: HOSTS, fetchImpl },
    )
    expect(staged).toMatchObject({
      destination: 'kb/kb1/d1/doc.pdf',
      source: 'https://gyaanidatalake.blob.core.windows.net/container/doc.pdf',
      etag: '"v1"',
      totalBytes: 3,
    })
    expect([...await readFile(join(root, 'kb', 'kb1', 'd1', 'doc.pdf'))]).toEqual([1, 2, 3])
  })

  it('refuses to follow a redirect, so an allowlisted host cannot hand off elsewhere', async () => {
    const root = await stageRoot()
    const fetchImpl = transport([], {})
    await stageSignedUrl(
      root,
      { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
      { maxObjectBytes: 1024, allowedHosts: HOSTS, fetchImpl },
    )
    expect(fetchImpl).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ redirect: 'error' }))
  })

  it('forwards the caller cancellation signal', async () => {
    const root = await stageRoot()
    const fetchImpl = transport([], {})
    const controller = new AbortController()
    await stageSignedUrl(
      root,
      { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
      { maxObjectBytes: 1024, allowedHosts: HOSTS, fetchImpl },
      controller.signal,
    )
    expect(fetchImpl).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ signal: controller.signal }))
  })

  it('reports a non-2xx response', async () => {
    const root = await stageRoot()
    await expect(stageSignedUrl(
      root,
      { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
      { maxObjectBytes: 1024, allowedHosts: HOSTS, fetchImpl: transport([], {}, 403) },
    )).rejects.toThrow('download failed with HTTP 403')
  })

  it('refuses a declared length above the cap before reading the body', async () => {
    const root = await stageRoot()
    const fetchImpl: FetchLike = async () => new Response(payload([1]), {
      status: 200,
      headers: { 'content-length': '9999' },
    })
    await expect(stageSignedUrl(
      root,
      { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
      { maxObjectBytes: 8, allowedHosts: HOSTS, fetchImpl },
    )).rejects.toThrow('is 9999 bytes, above the 8-byte staging limit')
  })

  it('stops a body that exceeds the cap even when the declared length lies', async () => {
    const root = await stageRoot()
    const fetchImpl: FetchLike = async () => new Response(new ArrayBuffer(64), {
      status: 200,
      headers: { 'content-length': '1' },
    })
    await expect(stageSignedUrl(
      root,
      { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
      { maxObjectBytes: 8, allowedHosts: HOSTS, fetchImpl },
    )).rejects.toThrow('exceeds the 8-byte staging limit')
  })

  it('accepts a response that reports no version and no body', async () => {
    const root = await stageRoot()
    const fetchImpl: FetchLike = async () => new Response(null, { status: 204 })
    const staged = await stageSignedUrl(
      root,
      { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
      { maxObjectBytes: 1024, allowedHosts: HOSTS, fetchImpl },
    )
    expect(staged).toMatchObject({ etag: '', totalBytes: 0 })
  })

  it('refuses the URL before issuing any request', async () => {
    const root = await stageRoot()
    const fetchImpl = transport([], {})
    await expect(stageSignedUrl(
      root,
      { url: url({ host: 'evil.example.com' }), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
      { maxObjectBytes: 1024, allowedHosts: HOSTS, fetchImpl },
    )).rejects.toThrow('is not in the configured allowlist')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('CloudWorkspaceService.stageSignedUrl', () => {
  /** A workspace service staging into `root` over `fetchImpl`. */
  function service(fetchImpl?: FetchLike): CloudWorkspaceService {
    return new CloudWorkspaceService({} as never, {
      maxObjectBytes: 1024,
      maxFiles: 8,
      maxTotalBytes: 4096,
      signedUrlHosts: HOSTS,
      ...(fetchImpl === undefined ? {} : { fetchImpl }),
    })
  }

  it('records the staged document as Knowledge Base origin so a push cannot target it', async () => {
    const root = await stageRoot()
    const outcome = await service(transport([7], { etag: '"v1"' }))
      .stageSignedUrl(root, { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' })

    expect(outcome).toEqual({
      files: [{ source: 'https://gyaanidatalake.blob.core.windows.net/container/doc.pdf', destination: 'kb/kb1/d1/doc.pdf' }],
      totalBytes: 1,
    })
    // The service takes the session workspace directory, so it owns `.dsh-cloud`
    // inside it exactly as a pull does.
    const manifest = JSON.parse(await readFile(join(root, '.dsh-cloud', 'manifest.json'), 'utf8')) as {
      entries: Record<string, { origin?: string; etag: string }>
    }
    expect(manifest.entries['kb/kb1/d1/doc.pdf']).toMatchObject({ origin: 'knowledge-base', etag: '"v1"' })
  })

  it('keeps entries staged by earlier transfers', async () => {
    const root = await stageRoot()
    const staging = service(transport([7]))
    await staging.stageSignedUrl(root, { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'a.pdf' })
    await staging.stageSignedUrl(root, { url: url(), kbId: 'kb1', docId: 'd2', fileName: 'b.pdf' })

    expect(await staging.staged(root)).toHaveLength(2)
  })

  it('restages one document to the same destination, so reopening does not duplicate it', async () => {
    const root = await stageRoot()
    const staging = service(transport([7]))
    await staging.stageSignedUrl(root, { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'a.pdf' })
    await staging.stageSignedUrl(root, { url: url(), kbId: 'kb1', docId: 'd1', fileName: 'a.pdf' })

    expect(await staging.staged(root)).toHaveLength(1)
  })

  it('falls back to the global transport when none is configured', async () => {
    const root = await stageRoot()
    // The URL is refused before any request, so this exercises the default
    // transport resolution without reaching the network.
    await expect(service().stageSignedUrl(
      root,
      { url: url({ host: 'evil.example.com' }), kbId: 'kb1', docId: 'd1', fileName: 'doc.pdf' },
    )).rejects.toThrow('is not in the configured allowlist')
  })
})

describe('cloud_push against a Knowledge Base entry', () => {
  it('refuses the recorded source, which no host credential can write', () => {
    expect(() => parsePushArgs({ path: 'kb/kb1/d1/doc.pdf' }, {
      'kb/kb1/d1/doc.pdf': { blob: 'https://store/doc.pdf', etag: '"v1"', origin: 'knowledge-base' },
    })).toThrow('came from the Knowledge Base')
  })

  it('still allows an explicit destination, which is a deliberate placement', () => {
    expect(parsePushArgs({ path: 'kb/kb1/d1/doc.pdf', remotePath: 'exports/doc.pdf' }, {
      'kb/kb1/d1/doc.pdf': { blob: 'https://store/doc.pdf', etag: '"v1"', origin: 'knowledge-base' },
    })).toMatchObject({ blobPath: 'exports/doc.pdf', guardedEtag: undefined })
  })

  it('leaves a blob-store entry pushable', () => {
    expect(parsePushArgs({ path: 'notes.md' }, { 'notes.md': { blob: 'notes.md', etag: '"v1"' } }))
      .toMatchObject({ blobPath: 'notes.md', guardedEtag: '"v1"' })
  })
})

describe('CloudWorkspaceService over the blob store', () => {
  /** A blob store holding one object at `notes.md`. */
  function blobStore() {
    return {
      list: vi.fn(async () => ({ entries: [{ kind: 'blob' as const, path: 'notes.md', size: 2 }] })),
      read: vi.fn(async () => ({ data: new Uint8Array([104, 105]), etag: '"v1"' })),
    }
  }

  /** A workspace service over `store`. */
  function service(store: ReturnType<typeof blobStore>): CloudWorkspaceService {
    return new CloudWorkspaceService(store as never, {
      maxObjectBytes: 1024,
      maxFiles: 8,
      maxTotalBytes: 4096,
      signedUrlHosts: HOSTS,
    })
  }

  it('passes a listing straight through to the mounted provider', async () => {
    const store = blobStore()
    const signal = new AbortController().signal
    await service(store).list({ path: 'reports' }, signal)
    expect(store.list).toHaveBeenCalledWith({ path: 'reports' }, signal)
  })

  it('stages a blob-store object and records it as pushable', async () => {
    const root = await stageRoot()
    const store = blobStore()
    const outcome = await service(store).download(root, 'notes.md')
    expect(outcome).toMatchObject({ files: [{ source: 'notes.md', destination: 'notes.md' }], totalBytes: 2 })

    const manifest = JSON.parse(await readFile(join(root, '.dsh-cloud', 'manifest.json'), 'utf8')) as {
      entries: Record<string, { origin?: string }>
    }
    expect(manifest.entries['notes.md']?.origin).toBeUndefined()
  })

  it('refuses a download with no path', async () => {
    const root = await stageRoot()
    await expect(service(blobStore()).download(root, '  ')).rejects.toThrow('non-empty path')
  })

  it('reports an empty staging area before anything is pulled', async () => {
    const root = await stageRoot()
    expect(await service(blobStore()).staged(root)).toEqual([])
  })
})

describe('CloudWorkspaceService download edges', () => {
  /** A store whose single-object read misses and whose subtree is `paths`. */
  function subtree(paths: readonly string[]) {
    return {
      list: vi.fn(async () => ({ entries: paths.map(path => ({ kind: 'blob' as const, path, size: 2 })) })),
      read: vi.fn(async (path: string) => {
        if (!paths.includes(path)) throw new BlobStoreError(`no object at ${path}`, 'BLOB_NOT_FOUND')
        return { data: new Uint8Array([104, 105]), etag: '"v1"' }
      }),
    }
  }

  /** A workspace service over `store` with the supplied file cap. */
  function service(store: ReturnType<typeof subtree>, maxFiles: number): CloudWorkspaceService {
    return new CloudWorkspaceService(store as never, {
      maxObjectBytes: 1024,
      maxFiles,
      maxTotalBytes: 4096,
      signedUrlHosts: HOSTS,
    })
  }

  it('writes no manifest when a directory pull stages nothing', async () => {
    const root = await stageRoot()
    const outcome = await service(subtree([]), 8).download(root, 'empty')
    expect(outcome).toEqual({ files: [], totalBytes: 0 })
    await expect(readFile(join(root, '.dsh-cloud', 'manifest.json'), 'utf8')).rejects.toThrow()
  })

  it('reports truncation when the file cap stops a directory pull early', async () => {
    const root = await stageRoot()
    const outcome = await service(subtree(['reports/a.md', 'reports/b.md']), 1).download(root, 'reports')
    expect(outcome).toMatchObject({ truncated: true })
    expect(outcome.files).toHaveLength(1)
  })
})
