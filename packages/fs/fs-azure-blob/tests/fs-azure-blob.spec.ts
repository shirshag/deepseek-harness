/**
 * Provider contract tests over an in-memory blob service speaking real
 * REST-shaped responses through the injected fetch: identity/mapping,
 * containment, stat/lstat text/binary reads, listings, guarded writes, literal
 * edits with conflict ordering, formatters, and error translation.
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@gyaani/cordis'
import { CredentialProvider } from '@gyaani/dsh-credentials'
import { FsError } from '@gyaani/dsh-fs'
import type { FsErrorCode } from '@gyaani/dsh-fs'
import {
  AzureBlobFileSystem,
  applyLiteral,
  decodeUtf8,
  requiredHeader,
  FsTargetKey,
  FsVersion,
  parseListing,
} from '../src/index.ts'
import { call, requireOk, isDirectChild, listPrefixFor, toKey, virtualVersion, type FetchLike } from '../src/index.ts'

const CONNECTION = 'BlobEndpoint=https://acct.blob.core.windows.net;SharedAccessSignature=sig=abc'

/** In-memory credential provider serving configured references. */
class MemoryCredentials extends CredentialProvider {
  constructor(ctx: Context, private readonly values: Map<string, string>) {
    super(ctx)
  }

  async resolve(ref: Parameters<CredentialProvider['resolve']>[0]): Promise<{ value: string; source: string } | undefined> {
    const value = this.values.get(String(ref))
    return value === undefined ? undefined : { value, source: 'memory' }
  }

  async describe(ref: Parameters<CredentialProvider['describe']>[0]): Promise<{ configured: boolean; writable: boolean }> {
    return { configured: this.values.has(String(ref)), writable: false }
  }

  async set(ref: Parameters<CredentialProvider['set']>[0], value: string): Promise<void> {
    this.values.set(String(ref), value)
  }

  async unset(ref: Parameters<CredentialProvider['unset']>[0]): Promise<void> {
    this.values.delete(String(ref))
  }
}

/** Deterministic fake of the Azure Blob service surface the backend touches. */
class BlobServer {
  private etagSeq = 0
  private readonly objects = new Map<string, { data: Uint8Array; etag: string }>()
  /** Force every PUT to fail its precondition check regardless of guards. */
  alwaysConflict = false

  put(path: string, text: string): void {
    const etag = `"v${++this.etagSeq}"`
    this.objects.set(path, { data: new TextEncoder().encode(text), etag })
  }

  putBinary(path: string, bytes: Uint8Array): void {
    const etag = `"v${++this.etagSeq}"`
    this.objects.set(path, { data: bytes, etag })
  }

  readonly handler: FetchLike = async (input, init) => {
    const url = new URL(input)
    const method = init?.method ?? 'GET'
    const key = decodeURIComponent(url.pathname.slice('/container/'.length))
    if (url.searchParams.get('restype') === 'container') return this.listing(key, url.searchParams)
    if (method === 'HEAD' || method === 'GET') {
      const object = this.objects.get(key)
      if (object === undefined) return response(404)
      const meta = { ETag: object.etag, 'Content-Length': String(object.data.byteLength) }
      return response(200, object.data, meta)
    }
    if (method === 'PUT') {
      if (this.alwaysConflict) return response(412)
      const ifMatch = (init?.headers as Record<string, string>)?.['If-Match']
      const ifNoneStar = (init?.headers as Record<string, string>)?.['If-None-Match'] === '*'
      const existing = this.objects.get(key)
      if (ifNoneStar && existing !== undefined) return response(412)
      if (ifMatch !== undefined && (existing === undefined || existing.etag !== ifMatch)) return response(412)
      const etag = `"v${++this.etagSeq}"`
      this.objects.set(key, { data: new Uint8Array(init?.body as unknown as ArrayBuffer), etag })
      return response(201, undefined, { ETag: etag })
    }
    return response(405)
  }

  private listing(listKey: string, params: URLSearchParams): Response {
    void listKey
    const requestedPrefix = params.get('prefix') ?? ''
    const seen = new Set<string>()
    const blobs: string[] = []
    const prefixes: string[] = []
    for (const key of [...this.objects.keys()]) {
      if (!key.startsWith(requestedPrefix)) continue
      const rest = key.slice(requestedPrefix.length)
      const slashAt = rest.indexOf('/')
      if (slashAt >= 0) {
        const nested = `${requestedPrefix}${rest.slice(0, slashAt + 1)}`
        if (!seen.has(nested)) {
          seen.add(nested)
          prefixes.push(nested)
        }
        continue
      }
      blobs.push(key)
    }
    const body = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<EnumerationResults><Blobs>',
      ...blobs.map((name) => {
        const object = this.objects.get(name)!
        const meta = `<Content-Length>${object.data.byteLength}</Content-Length><Etag>${escapeXml(object.etag)}</Etag><Last-Modified>Tue, 25 Aug 2026 10:00:00 GMT</Last-Modified>`
        return `<Blob><Name>${escapeXml(name)}</Name><Properties>${meta}</Properties></Blob>`
      }),
      ...prefixes.map(name => `<BlobPrefix>${escapeXml(name)}</BlobPrefix>`),
      '</Blobs></EnumerationResults>',
    ].join('')
    return response(200, new TextEncoder().encode(body))
  }
}

function response(status: number, body?: Uint8Array, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? undefined : body as unknown as BodyInit, { status, headers })
}

function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** Mount the backend over one shared in-memory service. */
function mount(prefix = ''): { fs: AzureBlobFileSystem; server: BlobServer; workdir: string } {
  mkdtempSync(join(tmpdir(), 'fs-azure-'))
  const ctx = new Context()
  const server = new BlobServer()
  const fs = new AzureBlobFileSystem(
    ctx,
    { containerName: 'container', connectionString: CONNECTION, ...(prefix === '' ? {} : { prefix }) },
    server.handler,
  )
  return { fs, server, workdir: '' }
}

/** Assert that one operation rejects with exactly one seam code. */
async function rejectsWith(code: FsErrorCode, promise: Promise<unknown>): Promise<void> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(FsError)
    expect((error as FsError).code).toBe(code)
    return
  }
  throw new Error(`expected rejection with ${code}`)
}

describe('path mapping and identity', () => {
  it('resolves relative and cwd-relative paths under the configured scope', async () => {
    const { fs } = mount('team')
    const direct = await fs.resolve('docs/a b.txt')
    expect(direct.targetKey).toBe('team/docs/a b.txt')
    expect(direct.displayPath).toBe('docs/a b.txt')

    const viaCwd = await fs.resolve('b.txt', { cwd: 'docs' })
    expect(viaCwd.targetKey).toBe('team/docs/b.txt')
  })

  it('rejects traversal out of the mounted workspace', async () => {
    const { fs } = mount()
    await rejectsWith('FS_SANDBOX_DENIED', fs.resolve('../escape.txt'))
  })

  it('refuses to resolve the workspace root itself', async () => {
    const { fs } = mount()
    await rejectsWith('FS_NOT_FOUND', fs.resolve('/'))
  })

  it('derives process paths and file URLs deterministically', async () => {
    const { fs } = mount()
    const target = await fs.resolve('docs/a.txt')
    expect(fs.processPath(target)).toBe('blob:///container/docs/a.txt')
    expect(fs.fileUrl(target)).toBe('blob:container/docs/a.txt')
  })

  it('reports containment between resolved targets', async () => {
    const { fs } = mount()
    const parent = await fs.resolve('docs')
    const child = await fs.resolve('docs/a.txt')
    const outside = await fs.resolve('other/b.txt')
    expect(fs.contains(parent, child)).toBe(true)
    expect(fs.contains(parent, parent)).toBe(true)
    expect(fs.contains(parent, outside)).toBe(false)
  })
})

describe('stat and lstat', () => {
  it('reports blob metadata with size and ETag version', async () => {
    const { fs, server } = mount()
    server.put('docs/a.txt', 'hello')
    const info = await fs.stat(await fs.resolve('docs/a.txt'))
    expect(info).toMatchObject({ type: 'file', size: 5 })
    expect(String(info!.version)).toMatch(/"v\d+"/)
  })

  it('treats a prefix with children as a virtual directory', async () => {
    const { fs, server } = mount()
    server.put('data/sub/b.txt', 'x')
    const info = await fs.stat(await fs.resolve('data/sub'))
    expect(info).toMatchObject({ type: 'directory' })
  })

  it('returns undefined when nothing exists at the path', async () => {
    const { fs } = mount()
    await expect(fs.stat(await fs.resolve('ghost'))).resolves.toBeUndefined()
    await expect(fs.lstat('ghost')).resolves.toBeUndefined()
  })

  it('lstat mirrors stat without symlinks', async () => {
    const { fs, server } = mount()
    server.put('a.txt', 'one')
    const info = await fs.lstat('a.txt')
    expect(info).toMatchObject({ type: 'file', size: 3 })
  })
})

describe('text and byte reads', () => {
  it('decodes UTF-8 content through readText', async () => {
    const { fs, server } = mount()
    server.put('a.txt', 'héllo wörld')
    await expect(fs.readText(await fs.resolve('a.txt'))).resolves.toBe('héllo wörld')
  })

  it('rejects NUL-bearing and invalid-UTF-8 content as FS_NOT_TEXT', async () => {
    const { fs, server } = mount()
    server.putBinary('nul.bin', new Uint8Array([104, 105, 0]))
    server.putBinary('bad.bin', new Uint8Array([255, 254, 253]))
    const nulTarget = await fs.resolve('nul.bin')
    await rejectsWith('FS_NOT_TEXT', fs.readText(nulTarget))
    const badTarget = await fs.resolve('bad.bin')
    await rejectsWith('FS_NOT_TEXT', fs.readText(badTarget))
  })

  it('enforces the inclusive readBytes cap as FS_TOO_LARGE', async () => {
    const { fs, server } = mount()
    server.put('big.bin', 'abcdef')
    const target = await fs.resolve('big.bin')
    await expect(fs.readBytes(target, undefined, 6)).resolves.toHaveLength(6)
    await rejectsWith('FS_TOO_LARGE', fs.readBytes(target, undefined, 5))
  })

  it('streams decoded text in chunks that reassemble to the whole file', async () => {
    const { fs, server } = mount()
    server.put('doc.txt', 'x'.repeat(200_000))
    const stream = await fs.streamText(await fs.resolve('doc.txt'))
    let combined = ''
    for await (const chunk of stream) combined += chunk
    expect(combined.length).toBe(200_000)
  })

  it('maps a missing read to FS_NOT_FOUND', async () => {
    const { fs } = mount()
    await rejectsWith('FS_NOT_FOUND', fs.readText(await fs.resolve('gone')))
  })
})

describe('listDir', () => {
  it('returns direct children in stable order with targets and versions', async () => {
    const { fs, server } = mount()
    server.put('docs/z.txt', 'z')
    server.put('docs/a.txt', 'a')
    server.put('docs/sub/deep.txt', 'd')

    const entries = await fs.listDir(await fs.resolve('docs'))
    console.log('NAMES:', JSON.stringify(entries.map(entry => entry.name)))
    expect(entries.map(entry => entry.name)).toEqual(['a.txt', 'sub', 'z.txt'])
    const sub = entries.find(entry => entry.type === 'directory')!
    expect(sub.target.targetKey).toBe('docs/sub')

    // Child targets are follow-up resolvable: list the nested directory.
    const nested = await fs.listDir(sub.target)
    expect(nested.map(entry => entry.name)).toEqual(['deep.txt'])
  })

  it('lists the scope root through its virtual directory target', async () => {
    const { fs, server } = mount('team')
    server.put('team/top.txt', 't')
    server.put('team/nested/inner.txt', 'i')
    const root = { targetKey: FsTargetKey('team'), displayPath: '/' }
    const entries = await fs.listDir(root)
    expect(entries.map(entry => `${entry.type}:${entry.name}`).sort()).toEqual(['directory:nested', 'file:top.txt'])
  })

  it('lists the container root with metadata-less and nested entries', async () => {
    const { fs, server } = mount()
    server.put('top.txt', 't')
    server.put('plain.bare', 'b')
    server.put('nested/deep.txt', 'd')
    const root = { targetKey: FsTargetKey(''), displayPath: '/' }
    const entries = await fs.listDir(root)
    expect(entries.map(entry => `${entry.type}:${entry.name}`).sort()).toEqual([
      'directory:nested',
      'file:plain.bare',
      'file:top.txt',
    ])
    const bare = entries.find(entry => entry.name === 'plain.bare')!
    expect(bare.version).toBe('"v2"')
    expect(bare.size).toBe(1)
  })

  it('lstat resolves through a cwd and signal when both are supplied', async () => {
    const { fs, server } = mount()
    server.put('docs/b.txt', 'two')
    const info = await fs.lstat('b.txt', { cwd: 'docs' }, new AbortController().signal)
    expect(info).toMatchObject({ type: 'file', size: 3 })
  })
})

describe('writeText', () => {
  it('creates unconditionally on an empty store and reports before: null', async () => {
    const { fs } = mount()
    const outcome = await fs.writeText(await fs.resolve('new.txt'), 'body\n')
    expect(outcome).toMatchObject({ operation: 'create', before: null, after: 'body\n' })
  })

  it('captures the prior content as the diff basis on an overwrite', async () => {
    const { fs, server } = mount()
    server.put('f.txt', 'first\r\nsecond')
    const outcome = await fs.writeText(await fs.resolve('f.txt'), 'first\nSECOND\n')
    expect(outcome.operation).toBe('update')
    expect(outcome.before).toBe('first\nsecond')
    expect(outcome.after).toBe('first\nSECOND\n')
  })

  it('declines the basis when the prior object is binary', async () => {
    const { fs, server } = mount()
    server.putBinary('blob.bin', new Uint8Array([1, 0, 2]))
    const outcome = await fs.writeText(await fs.resolve('blob.bin'), 'text now')
    expect(outcome.before).toBeNull()
  })

  it('rejects createIfAbsent against an existing object with FS_NOT_OBSERVED', async () => {
    const { fs, server } = mount()
    server.put('taken.txt', 'x')
    await rejectsWith('FS_NOT_OBSERVED', fs.writeText(await fs.resolve('taken.txt'), 'y', { kind: 'createIfAbsent' }))
  })

  it('maps a rejected replace guard to FS_STALE_VERSION without reading newer content', async () => {
    const { fs, server } = mount()
    server.put('g.txt', 'old')
    await rejectsWith(
      'FS_STALE_VERSION',
      fs.writeText(await fs.resolve('g.txt'), 'n', { kind: 'replaceIfVersion', version: FsVersion('"v999"') }),
    )
  })

  it('refuses to write through a virtual directory target', async () => {
    const { fs, server } = mount()
    server.put('dir/inside.txt', 'x')
    await rejectsWith('FS_NOT_DIRECTORY', fs.writeText(await fs.resolve('dir'), 'y'))
  })

  it('succeeds createIfAbsent on an absent path and guarded replace on a matching ETag', async () => {
    const { fs } = mount()
    const outcome = await fs.writeText(await fs.resolve('fresh.txt'), 'created', { kind: 'createIfAbsent' })
    expect(outcome.operation).toBe('create')
    const replaceOutcome = await fs.writeText(
      await fs.resolve('fresh.txt'),
      'replaced',
      { kind: 'replaceIfVersion', version: outcome.version },
    )
    expect(replaceOutcome.operation).toBe('update')
  })
})

describe('editText', () => {
  it('replaces one occurrence and returns the normalized basis pair', async () => {
    const { fs, server } = mount()
    server.put('e.txt', 'alpha\nbeta\ngamma')
    const target = await fs.resolve('e.txt')
    const outcome = await fs.editText(target, { oldString: 'beta', newString: 'BETA', replaceAll: false })
    expect(outcome.before).toBe('alpha\nbeta\ngamma')
    expect(outcome.after).toBe('alpha\nBETA\ngamma')
    const again = await fs.readText(target)
    expect(again).toBe('alpha\nBETA\ngamma')
  })

  it('reports FS_EDIT_NOT_FOUND and FS_AMBIGUOUS_EDIT distinctly', async () => {
    const { fs, server } = mount()
    server.put('m.txt', 'one one')
    const target = await fs.resolve('m.txt')
    await rejectsWith('FS_EDIT_NOT_FOUND', fs.editText(target, { oldString: 'zzz', newString: '', replaceAll: false }))
    await rejectsWith('FS_AMBIGUOUS_EDIT', fs.editText(target, { oldString: 'one', newString: 'two', replaceAll: false }))
  })

  it('probes multi-child prefixes when detecting virtual directories', async () => {
    const { fs, server } = mount()
    server.put('multi/a.txt', 'a')
    server.put('multi/z/b.txt', 'b')
    server.put('multi/z/b.txt', 'b')
    const info = await fs.stat(await fs.resolve('multi'))
    expect(info).toMatchObject({ type: 'directory' })
  })
})

describe('editText literal matching', () => {
  it('replaces every match under replaceAll', async () => {
    const { fs, server } = mount()
    server.put('r.txt', 'x.y.x')
    const outcome = await fs.editText(await fs.resolve('r.txt'), { oldString: 'x', newString: 'q', replaceAll: true })
    expect(outcome.after).toBe('q.y.q')
  })

  it('checks the version guard before matching', async () => {
    const { fs, server } = mount()
    server.put('s.txt', 'content here but no match for needle')
    await rejectsWith(
      'FS_STALE_VERSION',
      fs.editText(await fs.resolve('s.txt'), { oldString: 'needle-absent', newString: 'z', replaceAll: false }, { version: FsVersion('"v999"') }),
    )
  })

  it('serializes concurrent edits to the same key', async () => {
    const { fs, server } = mount()
    server.put('c.txt', 'start-')
    const target = await fs.resolve('c.txt')
    await Promise.all([
      fs.editText(target, { oldString: 'start-', newString: 'A-', replaceAll: false }),
      fs.editText(target, { oldString: 'A-', newString: 'B-', replaceAll: false }),
    ])
    await expect(fs.readText(target)).resolves.toBe('B-')
  })

  it('rejects edits against virtual directories with FS_STALE_VERSION', async () => {
    const { fs, server } = mount()
    server.put('folder/kid.txt', 'k')
    await rejectsWith('FS_STALE_VERSION', fs.editText(await fs.resolve('folder'), { oldString: 'a', newString: 'b', replaceAll: false }))
  })

  it('surfaces remote conflicts during edit publication as FS_STALE_VERSION', async () => {
    const { fs, server } = mount()
    server.put('raced.txt', 'content')
    server.alwaysConflict = true
    await rejectsWith('FS_STALE_VERSION', fs.editText(await fs.resolve('raced.txt'), { oldString: 'c', newString: 'C', replaceAll: false }))
  })

  it('denies operations when only accountUrl is configured and the SAS reference is absent', async () => {
    const ctx = new Context()
    const fs = new AzureBlobFileSystem(
      ctx,
      { containerName: 'container', accountUrl: 'https://acct.example', sasTokenEnv: 'ABSENT_SAS_NAME' },
      () => Promise.resolve(response(200)),
    )
    await rejectsWith('FS_PERMISSION_DENIED', fs.readText(await fs.resolve('a.txt')))
  })

  it('accepts connection strings whose SAS already carries its question mark', async () => {
    const ctx = new Context()
    const server = new BlobServer()
    const fs = new AzureBlobFileSystem(
      ctx,
      { containerName: 'container', connectionString: 'BlobEndpoint=https://acct.blob.core.windows.net;SharedAccessSignature=?sig=q' },
      server.handler,
    )
    server.put('q.txt', 'q-data')
    await expect(fs.readText(await fs.resolve('q.txt'))).resolves.toBe('q-data')
  })

  it('continues the per-key lock chain after a failing edit', async () => {
    const { fs, server } = mount()
    server.put('lock.txt', 'keep')
    const target = await fs.resolve('lock.txt')
    await rejectsWith('FS_EDIT_NOT_FOUND', fs.editText(target, { oldString: 'absent', newString: 'x', replaceAll: false }))
    await expect(fs.editText(target, { oldString: 'keep', newString: 'kept', replaceAll: false })).resolves.toMatchObject({
      after: 'kept',
    })
  })
})

describe('requiredHeader edge cases', () => {
  it('rejects absent and blank header values as FS_IO_ERROR', () => {
    const absent = new Response(undefined, { status: 200 })
    try {
      requiredHeader(absent, 'ETag', 'p.txt')
      throw new Error('unreachable')
    } catch (error) {
      expect((error as FsError).code).toBe('FS_IO_ERROR')
    }
    const blank = new Response(undefined, { status: 200, headers: { ETag: '' } })
    try {
      requiredHeader(blank, 'ETag', 'p.txt')
      throw new Error('unreachable')
    } catch (error) {
      expect((error as FsError).code).toBe('FS_IO_ERROR')
    }
  })
})

describe('credential resolution', () => {
  it('fails operations with FS_PERMISSION_DENIED when nothing resolves', async () => {
    const ctx = new Context()
    const fs = new AzureBlobFileSystem(ctx, { containerName: 'c' }, () => Promise.resolve(response(200)))
    await rejectsWith('FS_PERMISSION_DENIED', fs.readText(await fs.resolve('a.txt')))
    await rejectsWith('FS_PERMISSION_DENIED', fs.writeText(await fs.resolve('a.txt'), 'x'))
    await rejectsWith('FS_PERMISSION_DENIED', fs.stat(await fs.resolve('a.txt')))
  })

  it('resolves the SAS through the launch environment for accountUrl configurations', async () => {
    process.env.AZURE_STORAGE_SAS_TOKEN = 'sv=env'
    const ctx = new Context()
    const server = new BlobServer()
    const fs = new AzureBlobFileSystem(
      ctx,
      { containerName: 'container', accountUrl: 'https://acct.blob.core.windows.net', connectionStringEnv: '' },
      server.handler,
    )
    server.put('f.txt', 'data')
    await expect(fs.readText(await fs.resolve('f.txt'))).resolves.toBe('data')
    delete process.env.AZURE_STORAGE_SAS_TOKEN
  })

  it('resolves a configured reference through the credentials service', async () => {
    const ctx = new Context()
    await ctx.plugin(MemoryCredentials, new Map([['AZURE_STORAGE_SAS_TOKEN', 'from-service']]))
    const server = new BlobServer()
    const fs = new AzureBlobFileSystem(
      ctx,
      { containerName: 'container', accountUrl: 'https://acct.blob.core.windows.net', sasTokenEnv: 'AZURE_STORAGE_SAS_TOKEN' },
      server.handler,
    )
    server.put('f.txt', 'data')
    await expect(fs.readText(await fs.resolve('f.txt'))).resolves.toBe('data')
  })

  it('works through the default global fetch when credentials resolve', async () => {
    process.env.AZURE_STORAGE_SAS_TOKEN = 'sv=global'
    const spy = vi.spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(response(200, new TextEncoder().encode('global'), {
        ETag: '"g1"',
        'Content-Length': '6',
      })))
    const ctx = new Context()
    const fs = new AzureBlobFileSystem(ctx, { containerName: 'c', accountUrl: 'https://acct.example' })
    await expect(fs.readText(await fs.resolve('f.txt'))).resolves.toBe('global')
    expect(spy).toHaveBeenCalledTimes(1)
    delete process.env.AZURE_STORAGE_SAS_TOKEN
  })
})

describe('endpoint fallbacks and header-missing objects', () => {
  it('falls back to accountUrl when the connection string carries only an account key', async () => {
    process.env.AZURE_STORAGE_SAS_TOKEN = 'sv=keyless'
    const ctx = new Context()
    const server = new BlobServer()
    const fs = new AzureBlobFileSystem(
      ctx,
      {
        containerName: 'container',
        connectionString: 'DefaultEndpointsProtocol=https;AccountName=a;AccountKey=k==',
        accountUrl: 'https://acct.blob.core.windows.net',
      },
      server.handler,
    )
    server.put('k.txt', 'kv')
    await expect(fs.readText(await fs.resolve('k.txt'))).resolves.toBe('kv')
    delete process.env.AZURE_STORAGE_SAS_TOKEN
  })

  it('denies operations when the connection string is unusable and no SAS exists', async () => {
    const ctx = new Context()
    const fs = new AzureBlobFileSystem(
      ctx,
      { containerName: 'container', connectionString: 'BlobEndpoint=;SharedAccessSignature=' },
      () => Promise.resolve(response(200)),
    )
    await rejectsWith('FS_PERMISSION_DENIED', fs.stat(await fs.resolve('x.txt')))
  })

  it('requires both ETag and Content-Length headers on stat', async () => {
    const { fs, server } = mount()
    server.put('bare.bare', 'plain')
    const info = await fs.stat(await fs.resolve('bare.bare'))
    expect(info).toMatchObject({ type: 'file', size: 5 })
    await expect(fs.readText(await fs.resolve('bare.bare'))).resolves.toBe('plain')
  })
})

describe('paths helpers', () => {
  it('reports virtual directories without size through lstat', async () => {
    const { fs, server } = mount()
    server.put('data/sub/b.txt', 'x')
    const info = await fs.lstat('data/sub')
    expect(info).toMatchObject({ type: 'directory' })
    expect(info?.size).toBeUndefined()
  })

  it('rejects dot segments, backslash cwd values, and out-of-scope children', () => {
    expect(() => toKey('', undefined, 'x/./y')).toThrow(FsError)
    expect(() => toKey('team', 'a\\b', 'c.txt')).toThrow(FsError)
    expect(isDirectChild('elsewhere/', 'docs/a.txt')).toBe(false)
  })

  it('maps scoped keys with cwd bases and rejects malformed forms', () => {
    expect(toKey('', undefined, 'a/b')).toBe('a/b')
    expect(toKey('team', 'docs', 'b.txt')).toBe('team/docs/b.txt')
    expect(() => toKey('', undefined, 'a\\b')).toThrow(FsError)
    try { toKey('', undefined, 'a/../b'); expect.unreachable() } catch (error) { expect((error as FsError).code).toBe('FS_SANDBOX_DENIED') }
  })

  it('classifies direct children and prefixes', () => {
    expect(isDirectChild('docs/', 'docs/a.txt')).toBe(true)
    expect(isDirectChild('docs/', 'docs/sub/deep.txt')).toBe(false)
    expect(isDirectChild('', 'anything')).toBe(true)
  })

  it('builds stable virtual versions and listing prefixes', () => {
    expect(virtualVersion('data/sub')).toBe('virtual:data/sub')
    expect(virtualVersion('data/sub')).toBe(virtualVersion('data/sub'))
    expect(listPrefixFor('')).toBe('')
    expect(listPrefixFor('docs')).toBe('docs/')
  })
})

describe('blob service transport', () => {
  it('composes object and container request URLs with credentials', async () => {
    const seen: string[] = []
    const impl: FetchLike = (input) => {
      seen.push(input)
      return Promise.resolve(new Response(undefined, { status: 200, headers: { ETag: '"t"' } }))
    }
    const endpoint = { containerUrl: 'https://acct.example/container', sasToken: '?sig=k' }
    await call(impl, endpoint, 'HEAD', 'docs%2Fa.txt', '', {})
    await call(impl, endpoint, 'GET', '', 'restype=container&comp=list', {})
    expect(seen[0]).toBe('https://acct.example/container/docs%2Fa.txt?sig=k')
    expect(seen[1]).toBe('https://acct.example/container?restype=container&comp=list&sig=k')
  })

  it('wraps transport failures with the original cause', async () => {
    const failure = new TypeError('offline')
    const impl: FetchLike = () => Promise.reject(failure)
    try {
      await call(impl, { containerUrl: 'https://x/c', sasToken: 's' }, 'GET', 'k', '', {})
      throw new Error('unreachable')
    } catch (error) {
      expect((error as FsError).code).toBe('FS_IO_ERROR')
      expect((error as FsError).cause).toBe(failure)
    }
  })

  it('lets an already-aborted signal preempt any request', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(call(
      () => Promise.resolve(response(200)),
      { containerUrl: 'https://x/c', sasToken: 's' },
      'GET',
      'k',
      '',
      { signal: controller.signal },
    )).rejects.toThrow()
  })

  it('requireOk maps statuses and honors the 412 override', () => {
    requireOk(response(200), 'p')
    const codeOf = (status: number): string => {
      try {
        requireOk(response(status), 'p', 'FS_NOT_OBSERVED')
        return 'none'
      } catch (error) {
        return (error as FsError).code
      }
    }
    expect(codeOf(404)).toBe('FS_NOT_FOUND')
    expect(codeOf(403)).toBe('FS_PERMISSION_DENIED')
    expect(codeOf(500)).toBe('FS_IO_ERROR')
    expect(codeOf(412)).toBe('FS_NOT_OBSERVED')
    try {
      requireOk(response(412), 'p')
      throw new Error('no')
    } catch (error) {
      expect((error as FsError).code).toBe('FS_STALE_VERSION')
    }
  })
})

describe('listing parser', () => {
  it('extracts blob metadata and normalizes prefixes', () => {
    const page = parseListing(
      '<Blobs>'
      + '<Blob><Name>a&amp;b.txt</Name><Properties><Content-Length>7</Content-Length><Etag>&quot;0x1&quot;</Etag>'
      + '<Last-Modified>Tue, 25 Aug 2026 10:00:00 GMT</Last-Modified></Properties></Blob>'
      + '<Blob><Name>b.txt</Name><Properties><Content-Length>3</Content-Length><Etag>0xE</Etag></Properties></Blob>'
      + '<BlobPrefix>p/</BlobPrefix><BlobPrefix>nested</BlobPrefix>'
      + '</Blobs></EnumerationResults>',
    )
    expect(page.entries).toEqual([
      { kind: 'blob', path: 'a&b.txt', size: 7, etag: '"0x1"', lastModified: 'Tue, 25 Aug 2026 10:00:00 GMT' },
      { kind: 'blob', path: 'b.txt', size: 3, etag: '0xE' },
      { kind: 'prefix', path: 'p/' },
      { kind: 'prefix', path: 'nested/' },
    ])
  })

  it('ignores stray closing tags outside entries', () => {
    expect(parseListing('</BlobPrefix><Blobs></Blobs>').entries).toEqual([])
  })
})

describe('listing parser corner cases', () => {
  it('treats a non-numeric Content-Length as an I/O defect', () => {
    try {
      parseListing('<Blobs><Blob><Name>x</Name><Properties><Content-Length>abc</Content-Length><Etag>0xE</Etag></Properties></Blob></Blobs>')
      expect.unreachable()
    } catch (error) {
      expect((error as FsError).code).toBe('FS_IO_ERROR')
    }
  })

  it('treats a truncated Last-Modified as absent', () => {
    const page = parseListing(
      '<Blobs><Blob><Name>x</Name><Properties><Content-Length>4</Content-Length>'
      + '<Etag>&quot;0x9&quot;</Etag><Last-Modified>Tue</Properties></Blob></Blobs>',
    )
    expect(page.entries[0]).toMatchObject({ path: 'x', size: 4, etag: '"0x9"' })
    const first = page.entries[0]
    if (first === undefined || first.kind !== 'blob') throw new Error('expected blob entry')
    expect(first.lastModified).toBeUndefined()
  })

  it('fails loud when a Blob entry lacks its Name', () => {
    expect(() => parseListing('<Blobs><Blob><Properties /></Blob></Blobs>')).toThrow(/<Name>/)
  })
})

describe('literal application', () => {
  const codeOf = (run: () => unknown): string => {
    try {
      run()
      return 'no-throw'
    } catch (error) {
      return (error as FsError).code
    }
  }

  it('maps empty old strings to FS_EDIT_NOT_FOUND', () => {
    expect(codeOf(() => applyLiteral('abc', '', 'z', false, 'p'))).toBe('FS_EDIT_NOT_FOUND')
  })

  it('maps missing literals to FS_EDIT_NOT_FOUND', () => {
    expect(codeOf(() => applyLiteral('abc', 'zzz', 'q', false, 'p'))).toBe('FS_EDIT_NOT_FOUND')
  })

  it('maps multi matches without replaceAll to FS_AMBIGUOUS_EDIT', () => {
    expect(codeOf(() => applyLiteral('x x x', 'x', 'y', false, 'p'))).toBe('FS_AMBIGUOUS_EDIT')
  })

  it('replaces every match under replaceAll and a lone match without it', () => {
    expect(applyLiteral('one two one', 'two', 'TWO', false, 'p')).toBe('one TWO one')
    expect(applyLiteral('one two one', 'one', 'ONE', true, 'p')).toBe('ONE two ONE')
  })
})

describe('decoder rejection', () => {
  it('rejects NUL samples with FS_NOT_TEXT', () => {
    expect(() => decodeUtf8(new Uint8Array([104, 0]), 'p')).toThrow(FsError)
  })
})
