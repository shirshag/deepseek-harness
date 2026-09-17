/**
 * Consumer API tests over a scripted blob-store provider through the real tools
 * registry: schemas, staging layout, manifest bookkeeping, guard rails, guarded
 * pushes with conflict handling, formatters, and presenters.
 */

import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import { BlobStoreError, type BlobErrorCode } from '@gyaani/dsh-blob-store'
import type { BlobStoreProvider, BlobListRequest, BlobListResult, BlobReadResult, BlobWriteOutcome, BlobWriteRequest } from '@gyaani/dsh-blob-store'
import BlobStoreRuntime from '@gyaani/dsh-blob-store'
import { CallId } from '@gyaani/dsh-llm'
import SystemPrompt from '@gyaani/dsh-system-prompt'
import type {} from '@gyaani/dsh-system-prompt'
import ToolRuntime, { type ToolResult } from '@gyaani/dsh-tools'
import * as toolBlob from '../src/index.ts'

/** Scripted provider: an in-memory container map with paging and failure injection. */
class FakeProvider implements BlobStoreProvider {
  readonly id = 'fake'
  private etagSeq = 0
  readonly objects = new Map<string, { data: Uint8Array; etag: string }>()
  /** Paths whose guarded (or any) write fails with BLOB_CONFLICT. */
  conflictOnPaths = new Set<string>()
  /** Paths whose read fails with an injected BlobStoreError code. */
  readFailures = new Map<string, BlobStoreError>()
  /** Paths whose write fails with an injected BlobStoreError code. */
  writeFailures = new Map<string, BlobErrorCode>()

  available(): boolean { return true }

  put(path: string, text: string): void {
    const etag = `"v${++this.etagSeq}"`
    this.objects.set(path, { data: new TextEncoder().encode(text), etag })
  }

  async list(request: BlobListRequest): Promise<BlobListResult> {
    const dir = request.path === undefined ? '' : `${request.path.replace(/\/+$/, '')}/`
    const seen = new Set<string>()
    const entries: BlobListResult['entries'][number][] = []
    for (const key of [...this.objects.keys()].sort()) {
      if (!key.startsWith(dir)) continue
      const rest = key.slice(dir.length)
      const slashAt = rest.indexOf('/')
      if (slashAt >= 0) {
        const nested = `${dir}${rest.slice(0, slashAt + 1)}`
        if (!seen.has(nested)) {
          seen.add(nested)
          entries.push({ kind: 'prefix', path: nested })
        }
        continue
      }
      entries.push({ kind: 'blob', path: key, size: this.objects.get(key)!.data.byteLength,
        // Deterministic metadata variety: markdown files carry both optional fields.
        ...(key.endsWith('.md') ? { etag: this.objects.get(key)!.etag, lastModified: new Date(0).toISOString() } : {}) })
    }
    // Offset-encoding markers exercise every walker's continuation loop.
    const limit = request.maxResults ?? entries.length
    const start = request.continuationToken !== undefined ? Number(request.continuationToken.replace('off:', '')) : 0
    const pageEnd = start + limit
    const page = entries.slice(start, Math.min(pageEnd, entries.length))
    return {
      entries: page,
      ...(pageEnd < entries.length ? { continuationToken: `off:${pageEnd}` } : {}),
    }
  }

  async read(path: string): Promise<BlobReadResult> {
    const injected = this.readFailures.get(path)
    if (injected !== undefined) throw injected
    const object = this.objects.get(path)
    if (object === undefined) throw new BlobStoreError(`missing ${path}`, 'BLOB_NOT_FOUND')
    return { data: object.data, etag: object.etag }
  }

  async write(request: BlobWriteRequest): Promise<BlobWriteOutcome> {
    const injected = this.writeFailures.get(request.path)
    if (injected !== undefined) throw new BlobStoreError(`injected failure for ${request.path}`, injected)
    const existing = this.objects.get(request.path)
    if (request.intent?.kind === 'replaceIfVersion' && (existing?.etag !== request.intent.etag || this.conflictOnPaths.has(request.path))) {
      throw new BlobStoreError(`stale version for ${request.path}`, 'BLOB_CONFLICT')
    }
    const etag = `"v${++this.etagSeq}"`
    this.objects.set(request.path, { data: request.data, etag })
    return { operation: existing === undefined ? 'create' : 'update', etag }
  }
}

/** Everything the tests touch after a successful registry run. */
interface Boot {
  ctx: Context
  provider: FakeProvider
  workdir: string
}

/** Mount the full stack: runtime registries plus the tool plugin under test. */
async function boot(config: toolBlob.Config = {}, provider = new FakeProvider()): Promise<Boot> {
  useTempWorkdir()
  const ctx = new Context()
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(BlobStoreRuntime)
  await ctx.plugin(SystemPrompt)
  ctx.blobStore.registerProvider(provider)
  await ctx.plugin(toolBlob, config)
  return { ctx, provider, workdir: currentWorkdir() }
}

let counter = 0
let activeWorkdir: string | undefined

function useTempWorkdir(): string {
  activeWorkdir = mkdtempSync(join(tmpdir(), 'tool-blob-'))
  return activeWorkdir
}

function currentWorkdir(): string {
  return activeWorkdir ?? useTempWorkdir()
}

/** Run one registered tool through the real registry pipeline. */
async function run(ctx: Context, name: string, args: unknown): Promise<ToolResult> {
  return ctx.tools.execute({
    callId: CallId(`call-${++counter}`),
    name,
    arguments: args,
    signal: new AbortController().signal,
    agent: { session: { header: { cwd: currentWorkdir() } } } as never,
  })
}

/** Assert success and hand back the canonical value with record access. */
function okValue(result: ToolResult): Record<string, unknown> {
  expect(result.isError).toBe(false)
  return (result as unknown as { value: Record<string, unknown> }).value
}

afterEach(() => {
  activeWorkdir = undefined
})

describe('registration and schema', () => {
  it('registers all three tools by default with prompt guidance', async () => {
    const { ctx } = await boot()
    for (const name of ['cloud_ls', 'cloud_pull', 'cloud_push']) {
      expect(ctx.tools.get(name)?.name).toBe(name)
    }
    expect((await ctx.systemPrompt.assemble()).sections.some(item => item.name === 'tool:cloud')).toBe(true)
  })

  it('honors the per-tool enablement flags', async () => {
    const { ctx } = await boot({ ls: false, pull: false, push: false })
    expect(ctx.tools.get('cloud_ls')).toBeUndefined()
    expect(ctx.tools.get('cloud_pull')).toBeUndefined()
    expect(ctx.tools.get('cloud_push')).toBeUndefined()
  })

  // The shipped presets mount this plugin with every tool off when no storage
  // provider is configured: the staging half still serves Knowledge Base
  // downloads, which reach the host over a signed URL and touch no provider.
  // Guidance describing cloud_* tools would then name tools the model was
  // never handed, which is how a model spends a turn calling one.
  it('withholds the prompt guidance when every tool is off, keeping cloudWorkspace', async () => {
    const { ctx } = await boot({ ls: false, pull: false, push: false })
    expect((await ctx.systemPrompt.assemble()).sections.some(item => item.name === 'tool:cloud')).toBe(false)
    expect(ctx.get('cloudWorkspace')).toBeDefined()
  })

  it('keeps the prompt guidance while any one tool remains on', async () => {
    const { ctx } = await boot({ ls: true, pull: false, push: false })
    expect((await ctx.systemPrompt.assemble()).sections.some(item => item.name === 'tool:cloud')).toBe(true)
  })
})

describe('cloud_ls', () => {
  it('lists one level with prefixes and blob sizes', async () => {
    const { ctx, provider } = await boot()
    provider.put('docs/a.txt', 'alpha')
    provider.put('docs/sub/b.txt', 'beta')
    provider.put('top.txt', 'top')

    const result = await run(ctx, 'cloud_ls', { path: 'docs' })
    expect(result.isError).toBe(false)
    expect(okValue(result)).toMatchObject({
      entries: [
        { kind: 'blob', path: 'docs/a.txt', size: 5 },
        { kind: 'prefix', path: 'docs/sub/' },
      ],
    })
  })

  it('rejects an out-of-range maxResults as a structured error', async () => {
    const { ctx } = await boot()
    const result = await run(ctx, 'cloud_ls', { maxResults: 0 })
    expect(result.isError).toBe(true)
  })

  it('formats an empty listing and a continuation hint', () => {
    expect(toolBlob.formatLsOutput({ entries: [] })).toBe('No entries at this location.')
    const text = toolBlob.formatLsOutput({ entries: [{ kind: 'blob', path: 'a.txt' }], continuationToken: 't1' })
    expect(text).toContain('"t1"')
  })

  it('presents a pending search card titled by the directory', () => {
    expect(toolBlob.presentLsCall({ path: 'docs' })).toMatchObject({ card: 'generic', kind: 'search', title: 'cloud_ls docs' })
  })
})

describe('configuration validation', () => {
  it('fails plugin load when a pull cap is not a positive integer', async () => {
    useTempWorkdir()
    const ctx = new Context()
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(BlobStoreRuntime)
    await ctx.plugin(SystemPrompt)
    await expect(ctx.plugin(toolBlob, { pullMaxFiles: 0 })).rejects.toThrow(/pullMaxFiles/)
  })

  it('routes pulls and pushes through an explicitly configured staging directory', async () => {
    const explicit = mkdtempSync(join(tmpdir(), 'tool-blob-explicit-'))
    const { ctx, provider } = await boot({ stagingDir: explicit })
    provider.put('f.txt', 'data')
    await run(ctx, 'cloud_pull', { path: 'f.txt' })
    expect(readFileSync(join(explicit, 'f.txt'), 'utf8')).toBe('data')
    const result = await run(ctx, 'cloud_push', { path: 'f.txt' })
    expect(okValue(result).operation).toBe('update')
  })
})

describe('cloud_ls argument passthrough', () => {
  it('lists the configured root when called without arguments', async () => {
    const { ctx, provider } = await boot()
    provider.put('top.txt', 't')
    provider.put('readme.md', 'metadata carrier')
    const value = okValue(await run(ctx, 'cloud_ls', {}))
    expect(value.entries).toEqual([
      {
        kind: 'blob',
        path: 'readme.md',
        size: 16,
        etag: '"v2"',
        lastModified: '1970-01-01T00:00:00.000Z',
      },
      { kind: 'blob', path: 'top.txt', size: 1 },
    ])
  })

  it('presents the root card for an omitted directory argument', () => {
    expect(toolBlob.presentLsCall({}).title).toBe('cloud_ls /')
  })

  it('forwards pagination fields and reports the continuation marker', async () => {
    const { ctx, provider } = await boot()
    provider.put('a.txt', '1')
    provider.put('b.txt', '2')

    const page1 = okValue(await run(ctx, 'cloud_ls', { maxResults: 1 }))
    expect(page1.entries).toEqual([{ kind: 'blob', path: 'a.txt', size: 1 }])
    expect(page1.continuationToken).toBe('off:1')

    const page2 = okValue(await run(ctx, 'cloud_ls', {
      maxResults: 1,
      continuationToken: String(page1.continuationToken),
    }))
    expect(page2.entries).toEqual([{ kind: 'blob', path: 'b.txt', size: 1 }])
  })

  it('rejects a maxResults above the hard clamp', async () => {
    const { ctx } = await boot()
    expect((await run(ctx, 'cloud_ls', { maxResults: 1001 })).isError).toBe(true)
  })

  it('renders prefixes as directories in model output', () => {
    const text = toolBlob.formatLsOutput({ entries: [{ kind: 'prefix', path: 'sub/' }] })
    expect(text).toContain('(directory)')
  })
})

describe('cloud_pull', () => {
  it('stages a browser-selected document through the shared workspace service', async () => {
    const { ctx, provider, workdir } = await boot()
    provider.put('reports/summary.txt', 'browser payload')

    const outcome = await ctx.cloudWorkspace.download(workdir, 'reports/summary.txt')

    expect(outcome).toMatchObject({
      files: [{ source: 'reports/summary.txt', destination: 'reports/summary.txt' }],
      totalBytes: 15,
    })
    expect(readFileSync(join(workdir, '.dsh-cloud/reports/summary.txt'), 'utf8')).toBe('browser payload')
    const manifest = JSON.parse(readFileSync(join(workdir, '.dsh-cloud/manifest.json'), 'utf8')) as toolBlob.Manifest
    expect(manifest.entries['reports/summary.txt']?.blob).toBe('reports/summary.txt')
    await expect(ctx.cloudWorkspace.staged(workdir)).resolves.toEqual([
      { source: 'reports/summary.txt', destination: 'reports/summary.txt' },
    ])
  })

  it('stages a single blob under the workspace and records the manifest', async () => {
    const { ctx, provider, workdir } = await boot()
    provider.put('docs/report.txt', 'payload')

    const result = await run(ctx, 'cloud_pull', { path: 'docs/report.txt' })
    const value = okValue(result)
    expect(value.files).toEqual([{ source: 'docs/report.txt', destination: 'docs/report.txt' }])
    expect(value.totalBytes).toBe(7)

    const staged = join(workdir, '.dsh-cloud/docs/report.txt')
    expect(readFileSync(staged, 'utf8')).toBe('payload')
    const manifest = JSON.parse(readFileSync(join(workdir, '.dsh-cloud/manifest.json'), 'utf8')) as toolBlob.Manifest
    const manifestEntry = manifest.entries['docs/report.txt']
    expect(manifestEntry?.blob).toBe('docs/report.txt')
    expect(String(manifestEntry?.etag)).toMatch(/"v\d+"/)
  })

  it('pulls a whole directory tree when the path is a prefix', async () => {
    const { ctx, provider, workdir } = await boot()
    provider.put('data/a.txt', 'one')
    provider.put('data/sub/b.txt', 'two')

    const result = await run(ctx, 'cloud_pull', { path: 'data/' })
    expect(okValue(result)).toMatchObject({
      files: [
        { source: 'data/a.txt', destination: 'data/a.txt' },
        { source: 'data/sub/b.txt', destination: 'data/sub/b.txt' },
      ],
      totalBytes: 6,
    })
    expect(existsSync(join(workdir, '.dsh-cloud/data/sub/b.txt'))).toBe(true)
  })

  it('stops at the file-count cap and flags truncation', async () => {
    const { ctx, provider } = await boot({ pullMaxFiles: 2, pullMaxTotalBytes: 1_000_000 })
    provider.put('d/1.txt', '1')
    provider.put('d/2.txt', '2')
    provider.put('d/3.txt', '3')

    const result = await run(ctx, 'cloud_pull', { path: 'd' })
    expect(okValue(result).files).toHaveLength(2)
    expect(okValue(result).truncated).toBe(true)
  })

  it('fails a pull whose single object exceeds the object-size cap', async () => {
    const { ctx, provider } = await boot({ pullMaxObjectBytes: 4, pullMaxTotalBytes: 1000 })
    provider.put('big.bin', '123456789')

    const result = await run(ctx, 'cloud_pull', { path: 'big.bin' })
    expect(result.isError).toBe(true)
  })

  it('presents a pending read card titled by the source path', () => {
    expect(toolBlob.presentPullCall({ path: 'docs' })).toMatchObject({ card: 'generic', kind: 'read', title: 'cloud_pull docs' })
  })

  it('renders a pull summary with push guidance', () => {
    const text = toolBlob.formatPullOutput({
      files: [{ source: 'a.txt', destination: 'a.txt' }],
      stageRoot: '/tmp/w/.dsh-cloud',
      totalBytes: 3,
    })
    expect(text).toContain('Pulled 1 file(s)')
    expect(text).toContain('cloud_push')
  })

  it('relocates files when an explicit destination directory is given', async () => {
    const { ctx, provider, workdir } = await boot()
    provider.put('data/a.txt', 'one')
    provider.put('data/sub/b.txt', 'two')

    const value = okValue(await run(ctx, 'cloud_pull', { path: 'data/', destination: 'local-copy' }))
    expect(value.files).toEqual([
      { source: 'data/a.txt', destination: 'local-copy/a.txt' },
      { source: 'data/sub/b.txt', destination: 'local-copy/sub/b.txt' },
    ])
    expect(existsSync(join(workdir, '.dsh-cloud/local-copy/sub/b.txt'))).toBe(true)
  })

  it('propagates non-not-found read failures instead of falling back to a directory walk', async () => {
    const { ctx, provider } = await boot()
    provider.readFailures.set('locked.bin', new BlobStoreError('no access', 'BLOB_ACCESS_DENIED'))
    const result = await run(ctx, 'cloud_pull', { path: 'locked.bin' })
    expect(result.isError).toBe(true)
  })
})

describe('cloud_push', () => {
  it('pushes a pulled file back with its recorded guard and refreshes the manifest', async () => {
    const { ctx, provider, workdir } = await boot()
    provider.put('notes.md', 'original')
    await run(ctx, 'cloud_pull', { path: 'notes.md' })
    const stagedPath = join(workdir, '.dsh-cloud/notes.md')
    const before = provider.objects.get('notes.md')!.etag

    // Edit locally (simulating the model's write tool), then push.
    const { writeFileSync } = await import('node:fs')
    writeFileSync(stagedPath, 'edited!')

    const result = await run(ctx, 'cloud_push', { path: 'notes.md' })
    const value = okValue(result)
    expect(value).toMatchObject({ blob: 'notes.md', operation: 'update' })
    expect(provider.objects.get('notes.md')!.data.byteLength).toBe(7)
    expect(provider.objects.get('notes.md')!.etag).not.toBe(before)
    const manifest = JSON.parse(readFileSync(join(workdir, '.dsh-cloud/manifest.json'), 'utf8')) as toolBlob.Manifest
    expect(manifest.entries['notes.md']?.etag).toBe(value.etag)
  })

  it('surfaces a concurrent remote change as an actionable error without force', async () => {
    const { ctx, provider } = await boot()
    provider.put('notes.md', 'original')
    await run(ctx, 'cloud_pull', { path: 'notes.md' })
    provider.conflictOnPaths.add('notes.md')

    const result = await run(ctx, 'cloud_push', { path: 'notes.md' })
    expect(result.isError).toBe(true)

    const forced = await run(ctx, 'cloud_push', { path: 'notes.md', force: true })
    expect(okValue(forced).operation).toBe('update')
  })

  it('creates a new object through an explicit unguarded remotePath', async () => {
    const { ctx, workdir } = await boot()
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const stagedDir = join(workdir, '.dsh-cloud/outbound')
    mkdirSync(stagedDir, { recursive: true })
    writeFileSync(join(stagedDir, 'new.txt'), 'fresh')

    const result = await run(ctx, 'cloud_push', { path: 'outbound/new.txt', remotePath: 'exports/new.txt' })
    expect(okValue(result)).toMatchObject({ blob: 'exports/new.txt', operation: 'create' })
  })

  it('rejects pushing an unpulled file without an explicit remote path', async () => {
    const { ctx } = await boot()
    const result = await run(ctx, 'cloud_push', { path: 'never-pulled.txt' })
    expect(result.isError).toBe(true)
  })

  it('rejects a blank tool path outright', async () => {
    const { ctx } = await boot()
    expect((await run(ctx, 'cloud_push', { path: '   ' })).isError).toBe(true)
    expect((await run(ctx, 'cloud_push', { path: '', remotePath: 'x' })).isError).toBe(true)
  })

  it('rejects a blank pull path outright', async () => {
    const { ctx } = await boot()
    expect((await run(ctx, 'cloud_pull', { path: '   ' })).isError).toBe(true)
  })

  it('succeeds an empty-directory pull without touching the manifest', async () => {
    const { ctx, workdir } = await boot()
    const result = await run(ctx, 'cloud_pull', { path: 'nothing-here/' })
    expect(result.isError).toBe(false)
    expect(existsSync(join(workdir, '.dsh-cloud/manifest.json'))).toBe(false)
    expect(ctx.tools.get('cloud_ls')?.isConcurrencySafe?.({})).toBe(true)
  })

  it('reports directories staged where a file is expected without crashing replay', async () => {
    const explicit = mkdtempSync(join(tmpdir(), 'tool-blob-dir-'))
    const { ctx } = await boot({ stagingDir: explicit })
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(explicit, 'adir'), { recursive: true })
    const result = await run(ctx, 'cloud_push', { path: 'adir', remotePath: 'x' })
    expect(result.isError).toBe(true)
  })

  it('rejects a blank remote path even with quotes trimmed away', async () => {
    const { ctx } = await boot()
    const result = await run(ctx, 'cloud_push', { path: 'never-pulled.txt', remotePath: '   ' })
    expect(result.isError).toBe(true)
  })

  it('reports a missing local file as an error before touching the cloud', async () => {
    const { ctx } = await boot({ stagingDir: mkdtempSync(join(tmpdir(), 'tool-blob-empty-')) })
    const result = await run(ctx, 'cloud_push', { path: 'ghost.txt', remotePath: 'elsewhere.txt' })
    expect(result.isError).toBe(true)
  })

  it('propagates non-conflict cloud write failures unchanged', async () => {
    const { ctx, provider } = await boot()
    provider.put('g.txt', 'original')
    await run(ctx, 'cloud_pull', { path: 'g.txt' })
    provider.writeFailures.set('g.txt', 'BLOB_ACCESS_DENIED' satisfies BlobErrorCode)

    const result = await run(ctx, 'cloud_push', { path: 'g.txt' })
    expect(result.isError).toBe(true)
  })

  it('rejects local traversal outside the staging area', async () => {
    const { ctx } = await boot()
    const result = await run(ctx, 'cloud_push', { path: '../escape.txt', remotePath: 'x.txt' })
    expect(result.isError).toBe(true)
  })

  it('renders a push acknowledgement', () => {
    expect(toolBlob.formatPushOutput({ blob: 'a.txt', operation: 'create', etag: '"v1"', bytes: 2 }))
      .toContain('Created cloud object a.txt')
  })

  it('presents a pending write card titled by the staged file', () => {
    expect(toolBlob.presentPushCall({ path: 'notes.md' })).toMatchObject({
      card: 'generic',
      locations: [{ path: 'notes.md' }],
    })
  })
})

describe('staging vocabulary', () => {
  it('normalizes local paths and rejects traversal and backslashes', () => {
    expect(toolBlob.normalizeLocalPath('/a//b.txt')).toBe('a/b.txt')
    expect(() => toolBlob.normalizeLocalPath('../escape.txt')).toThrow(/\.\./)
    expect(() => toolBlob.normalizeLocalPath('x/./y.txt')).toThrow(/segments/)
    expect(() => toolBlob.normalizeLocalPath('a\\b.txt')).toThrow('separators')
  })

  it('tolerates a corrupt manifest by failing loud instead of guessing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tool-blob-manifest-'))
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(root, toolBlob.MANIFEST_FILENAME), '{not json')
    await expect(toolBlob.readManifest(root)).rejects.toThrow()
  })

  it('walks the whole container when pulling the empty root directly', async () => {
    const stageRoot = mkdtempSync(join(tmpdir(), 'tool-blob-root-'))
    const { ctx, provider } = await boot()
    provider.put('root.txt', 'r')
    provider.put('nested/deep.txt', 'd')

    const outcome = await toolBlob.pullPath(ctx.blobStore, stageRoot, '', undefined, {
      maxObjectBytes: 1000,
      maxFiles: 10,
      maxTotalBytes: 1000,
    })
    expect(outcome.files.map(file => file.source).sort()).toEqual(['nested/deep.txt', 'root.txt'])
  })

  it('derives the staging root from config or the session workspace', async () => {
    useTempWorkdir()
    expect(toolBlob.resolveStageRoot(undefined, { agent: { session: { header: { cwd: activeWorkdir! } } } } as never))
      .toBe(join(activeWorkdir!, toolBlob.STAGING_DIRNAME))
    expect(toolBlob.resolveStageRoot('/explicit/root', { agent: undefined } as unknown as Parameters<typeof toolBlob.resolveStageRoot>[1]))
      .toBe('/explicit/root')
    expect(() => toolBlob.resolveStageRoot(undefined, { agent: undefined } as never)).toThrow(/stagingDir|session workspace/)
  })
})

describe('invariant companion', () => {
  it('registers alongside the invariants service without runtime behavior', async () => {
    const ctx = new Context()
    const { default: InvariantRegistry } = await import('@gyaani/dsh-invariants')
    const invariant = await import('../src/invariant.ts')
    await ctx.plugin(InvariantRegistry)
    await ctx.plugin(invariant)
  })
})
