import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import BlobStoreRuntime, {
  BlobStoreError,
  type BlobListResult,
  type BlobReadResult,
  type BlobStoreProvider,
  type BlobWriteOutcome,
} from '@gyaani/dsh-blob-store'
import * as BlobStoreInvariant from '@gyaani/dsh-blob-store/invariant'
import InvariantRegistry from '@gyaani/dsh-invariants'

/** A scripted provider whose operations record the arguments they received. */
function makeProvider(
  id: string,
  available: boolean,
  overrides: Partial<Pick<BlobStoreProvider, 'list' | 'read' | 'write'>> = {},
): BlobStoreProvider {
  return {
    id,
    available: () => available,
    list: () => Promise.resolve<BlobListResult>({ entries: [] }),
    read: () => Promise.resolve<BlobReadResult>({ data: new Uint8Array(), etag: `"${id}"` }),
    write: () => Promise.resolve<BlobWriteOutcome>({ operation: 'create', etag: `"${id}"` }),
    ...overrides,
  }
}

/** Mount a BlobStoreRuntime on a fresh root context with the given config. */
async function mountBlobStore(
  config: ConstructorParameters<typeof BlobStoreRuntime>[1] = {},
): Promise<{ ctx: Context; blobStore: BlobStoreRuntime }> {
  const ctx = new Context()
  await ctx.plugin(BlobStoreRuntime, config)
  return { ctx, blobStore: ctx.blobStore }
}

const usable = true
const unusable = false

afterEach(() => {
  delete process.env.DSH_BLOB_STORE_PROVIDER
})

describe('provider registration', () => {
  it('registers a provider and unregisters it via the returned disposer', async () => {
    const { blobStore } = await mountBlobStore()

    const dispose = blobStore.registerProvider(makeProvider('azure', usable))
    await expect(blobStore.list({})).resolves.toEqual({ entries: [] })

    dispose()
    await expect(blobStore.list({})).rejects.toThrow(expect.objectContaining({ code: 'BLOB_PROVIDER_UNAVAILABLE' }))
  })

  it('throws BLOB_DUPLICATE_PROVIDER on a duplicate id', async () => {
    const { blobStore } = await mountBlobStore()
    blobStore.registerProvider(makeProvider('azure', usable))
    expect(() => blobStore.registerProvider(makeProvider('azure', usable)))
      .toThrow(expect.objectContaining({ code: 'BLOB_DUPLICATE_PROVIDER' }))
  })
})

describe('provider selection', () => {
  it('auto-selects when exactly one usable provider is registered', async () => {
    const { blobStore } = await mountBlobStore()
    blobStore.registerProvider(makeProvider('azure', usable))

    await expect(blobStore.read('a.txt')).resolves.toEqual({ data: new Uint8Array(), etag: '"azure"' })
  })

  it('throws BLOB_PROVIDER_UNAVAILABLE when no provider is registered', async () => {
    const { blobStore } = await mountBlobStore()
    await expect(blobStore.read('a.txt')).rejects.toThrow(expect.objectContaining({ code: 'BLOB_PROVIDER_UNAVAILABLE' }))
  })

  it('skips registered-but-unavailable providers during auto-selection', async () => {
    const { blobStore } = await mountBlobStore()
    blobStore.registerProvider(makeProvider('down', unusable))
    blobStore.registerProvider(makeProvider('azure', usable))

    await expect(blobStore.read('a.txt')).resolves.toMatchObject({ etag: '"azure"' })
  })

  it('throws BLOB_PROVIDER_AMBIGUOUS when several usable providers are registered', async () => {
    const { blobStore } = await mountBlobStore()
    blobStore.registerProvider(makeProvider('azure', usable))
    blobStore.registerProvider(makeProvider('gcs', usable))
    await expect(blobStore.read('a.txt')).rejects.toThrow(expect.objectContaining({ code: 'BLOB_PROVIDER_AMBIGUOUS' }))
  })

  it('pins a configured id to its provider even among many', async () => {
    const { blobStore } = await mountBlobStore({ provider: 'azure' })
    blobStore.registerProvider(makeProvider('azure', usable))
    blobStore.registerProvider(makeProvider('gcs', usable))

    await expect(blobStore.read('a.txt')).resolves.toMatchObject({ etag: '"azure"' })
  })

  it('throws BLOB_PROVIDER_CONFIGURED_MISSING for an unregistered configured id', async () => {
    const { blobStore } = await mountBlobStore({ provider: 'missing' })
    blobStore.registerProvider(makeProvider('azure', usable))
    await expect(blobStore.list({})).rejects.toThrow(expect.objectContaining({ code: 'BLOB_PROVIDER_CONFIGURED_MISSING' }))
  })

  it('throws BLOB_PROVIDER_CONFIGURED_UNAVAILABLE for an unusable configured provider', async () => {
    const { blobStore } = await mountBlobStore({ provider: 'azure' })
    blobStore.registerProvider(makeProvider('azure', unusable))
    await expect(blobStore.write({ path: 'a.txt', data: new Uint8Array() }))
      .rejects.toThrow(expect.objectContaining({ code: 'BLOB_PROVIDER_CONFIGURED_UNAVAILABLE' }))
  })

  it('honors the DSH_BLOB_STORE_PROVIDER environment override', async () => {
    process.env.DSH_BLOB_STORE_PROVIDER = 'gcs'
    const { blobStore } = await mountBlobStore()
    blobStore.registerProvider(makeProvider('azure', usable))
    blobStore.registerProvider(makeProvider('gcs', usable))

    await expect(blobStore.read('a.txt')).resolves.toMatchObject({ etag: '"gcs"' })
  })
})

describe('operation delegation', () => {
  it('forwards list requests and cancellation signals unchanged', async () => {
    const { blobStore } = await mountBlobStore()
    const controller = new AbortController()
    let seenRequest: unknown
    let seenSignal: unknown
    blobStore.registerProvider(makeProvider('azure', usable, {
      list: (request, signal) => {
        seenRequest = request
        seenSignal = signal
        return Promise.resolve({ entries: [{ kind: 'prefix', path: 'docs/' }] })
      },
    }))

    const request = { path: 'docs', maxResults: 5 }
    await expect(blobStore.list(request, controller.signal)).resolves.toEqual({
      entries: [{ kind: 'prefix', path: 'docs/' }],
    })
    expect(seenRequest).toBe(request)
    expect(seenSignal).toBe(controller.signal)
  })

  it('propagates provider failures with their codes', async () => {
    const { blobStore } = await mountBlobStore()
    blobStore.registerProvider(makeProvider('azure', usable, {
      read: () => Promise.reject(new BlobStoreError('object is missing', 'BLOB_NOT_FOUND')),
    }))

    await expect(blobStore.read('gone.txt')).rejects.toThrow(expect.objectContaining({ code: 'BLOB_NOT_FOUND' }))
  })

  it('returns write outcomes unchanged', async () => {
    const { blobStore } = await mountBlobStore()
    blobStore.registerProvider(makeProvider('azure', usable, {
      write: () => Promise.resolve({ operation: 'update', etag: '"v2"' }),
    }))

    await expect(blobStore.write({ path: 'a.txt', data: new Uint8Array([1]) }))
      .resolves.toEqual({ operation: 'update', etag: '"v2"' })
  })
})

describe('invariant companion', () => {
  it('registers alongside the invariants service without runtime behavior', async () => {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry)
    await ctx.plugin(BlobStoreInvariant)
  })
})
