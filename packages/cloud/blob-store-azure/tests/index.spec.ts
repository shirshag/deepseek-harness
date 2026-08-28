import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@gyaani/cordis'
import { CredentialProvider } from '@gyaani/dsh-credentials'
import BlobStoreRuntime from '@gyaani/dsh-blob-store'
import InvariantRegistry from '@gyaani/dsh-invariants'
import * as azurePlugin from '../src/index.ts'
import * as azureInvariant from '../src/invariant.ts'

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

afterEach(() => {
  delete process.env.AZURE_STORAGE_CONNECTION_STRING
  delete process.env.AZURE_STORAGE_SAS_TOKEN
  vi.restoreAllMocks()
})

describe('parseConnectionString', () => {
  it('extracts the blob endpoint and shared access signature', () => {
    expect(azurePlugin.parseConnectionString(
      'BlobEndpoint=https://acct.blob.core.windows.net/;SharedAccessSignature=sv=2023&sig=k',
    )).toEqual({ blobEndpoint: 'https://acct.blob.core.windows.net', sasToken: '?sv=2023&sig=k' })
  })

  it('keeps an already-questioned signature intact and tolerates missing fields', () => {
    expect(azurePlugin.parseConnectionString('BlobEndpoint=https://a/;SharedAccessSignature=?x=1'))
      .toMatchObject({ sasToken: '?x=1' })
    expect(azurePlugin.parseConnectionString('DefaultEndpointsProtocol=https;AccountName=a;AccountKey=dGVzdA=='))
      .toEqual({ blobEndpoint: 'https://a.blob.core.windows.net', accountName: 'a', accountKey: 'dGVzdA==' })
    expect(azurePlugin.parseConnectionString('BlobEndpoint=')).toBeUndefined()
    expect(azurePlugin.parseConnectionString('')).toBeUndefined()
  })

  it('parses a signature without an endpoint', () => {
    expect(azurePlugin.parseConnectionString('SharedAccessSignature=sig=only')).toEqual({ sasToken: '?sig=only' })
  })

  it('tolerates parts without an equals sign and keeps them valueless', () => {
    expect(azurePlugin.parseConnectionString('garbage;BlobEndpoint=https://a;SharedAccessSignature=s')).toEqual({
      blobEndpoint: 'https://a',
      sasToken: '?s',
    })
  })

  it('parses an endpoint without a signature', () => {
    expect(azurePlugin.parseConnectionString('BlobEndpoint=https://a/')).toEqual({ blobEndpoint: 'https://a' })
  })
})

describe('resolveTargetFrom', () => {
  it('prefers the literal connection string over every reference', async () => {
    const ctx = new Context()
    const target = await azurePlugin.resolveTargetFrom(ctx, {
      containerName: 'files',
      connectionString: 'BlobEndpoint=https://lit.blob.core.windows.net;SharedAccessSignature=sv=1',
    })
    expect(target).toEqual({
      containerUrl: 'https://lit.blob.core.windows.net/files',
      authentication: { kind: 'sas', sasToken: '?sv=1' },
    })
  })

  it('falls back to the launch environment for the connection-string reference', async () => {
    process.env.AZURE_STORAGE_CONNECTION_STRING = 'BlobEndpoint=https://env.blob.core.windows.net/;SharedAccessSignature=tok'
    const ctx = new Context()
    const target = await azurePlugin.resolveTargetFrom(ctx, { containerName: 'c' })
    expect(target).toEqual({
      containerUrl: 'https://env.blob.core.windows.net/c',
      authentication: { kind: 'sas', sasToken: '?tok' },
    })
  })

  it('combines accountUrl with the SAS-token reference', async () => {
    process.env.AZURE_STORAGE_SAS_TOKEN = 'sv=2'
    const ctx = new Context()
    const target = await azurePlugin.resolveTargetFrom(ctx, { containerName: 'c', accountUrl: 'https://acct.blob.core.windows.net/' })
    expect(target).toEqual({
      containerUrl: 'https://acct.blob.core.windows.net/c',
      authentication: { kind: 'sas', sasToken: '?sv=2' },
    })
  })

  it('resolves through the credentials service before the environment', async () => {
    const ctx = new Context()
    await ctx.plugin(MemoryCredentials, new Map([['AZURE_STORAGE_SAS_TOKEN', 'from-service']]))
    const target = await azurePlugin.resolveTargetFrom(ctx, { containerName: 'c', accountUrl: 'https://acct.example' })
    expect(target).toEqual({
      containerUrl: 'https://acct.example/c',
      authentication: { kind: 'sas', sasToken: '?from-service' },
    })
  })

  it('treats a whitespace-only resolved credential as absent', async () => {
    const ctx = new Context()
    await ctx.plugin(MemoryCredentials, new Map([['AZURE_STORAGE_SAS_TOKEN', '   ']]))
    await expect(azurePlugin.resolveTargetFrom(ctx, { containerName: 'c', accountUrl: 'https://acct.example' }))
      .resolves.toBeUndefined()
  })

  it('returns undefined when no credential path resolves', async () => {
    const ctx = new Context()
    await expect(azurePlugin.resolveTargetFrom(ctx, { containerName: 'c' })).resolves.toBeUndefined()
    await expect(azurePlugin.resolveTargetFrom(ctx, {
      containerName: 'c',
      accountUrl: 'https://acct.example',
      sasTokenEnv: 'ABSENT_VARIABLE_NAME',
    })).resolves.toBeUndefined()
  })

  it('treats a whitespace-only credential as absent', async () => {
    process.env.AZURE_STORAGE_CONNECTION_STRING = '   '
    const ctx = new Context()
    await expect(azurePlugin.resolveTargetFrom(ctx, { containerName: 'c' })).resolves.toBeUndefined()
  })

  it('resolves an account-key connection string with a derived Blob endpoint', async () => {
    process.env.AZURE_STORAGE_CONNECTION_STRING = 'DefaultEndpointsProtocol=https;AccountName=a;AccountKey=dGVzdC1rZXk=;EndpointSuffix=example.test'
    const ctx = new Context()
    await expect(azurePlugin.resolveTargetFrom(ctx, { containerName: 'c' })).resolves.toEqual({
      containerUrl: 'https://a.blob.example.test/c',
      authentication: { kind: 'sharedKey', accountName: 'a', accountKey: 'dGVzdC1rZXk=' },
    })
  })

  it('rejects an invalid account key instead of creating unsigned requests', async () => {
    const ctx = new Context()
    await expect(azurePlugin.resolveTargetFrom(ctx, {
      containerName: 'c',
      connectionString: 'AccountName=a;AccountKey=not base64',
    })).resolves.toBeUndefined()
  })
})

describe('apply()', () => {
  async function boot(config: azurePlugin.Config): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(BlobStoreRuntime)
    await ctx.plugin(azurePlugin, config)
    return ctx
  }

  it('registers the provider into ctx.blobStore with scope containment applied', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL): Promise<Response> => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      expect(target).toContain('prefix=data%2F')
      return Promise.resolve(new Response('<Blobs><Blob><Name>data/reports/a b.txt</Name></Blob></Blobs>', { status: 200 }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const ctx = await boot({
      containerName: 'container',
      connectionString: 'BlobEndpoint=https://acct.blob.core.windows.net;SharedAccessSignature=sv=9',
      prefix: '/data/',
    })
    // The configured prefix is '/data/', so the provider must reject an
    // out-of-scope listing path before any network call.
    await expect(ctx.blobStore.list({ path: '../escape' })).rejects.toThrow(expect.objectContaining({ code: 'BLOB_INVALID_PATH' }))
    await expect(ctx.blobStore.list({})).resolves.toEqual({
      entries: [{ kind: 'blob', path: 'reports/a b.txt' }],
    })
  })

  it('surfaces BLOB_CREDENTIAL_MISSING through the seam when nothing resolves', async () => {
    const ctx = await boot({ containerName: 'c' })
    await expect(ctx.blobStore.read('a.txt')).rejects.toThrow(expect.objectContaining({ code: 'BLOB_CREDENTIAL_MISSING' }))
  })
})

describe('invariant companion', () => {
  it('registers alongside the invariants service without runtime behavior', async () => {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry)
    await ctx.plugin(azureInvariant)
  })
})
