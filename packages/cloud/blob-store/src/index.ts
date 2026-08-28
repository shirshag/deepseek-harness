/**
 * Service Definition for the cloud object-storage capability seam (`ctx.blobStore`): a provider registry and
 * provider-selecting execution for list/read/write. Duplicate ids are rejected. At execution time, a
 * configured provider must exist and be usable; without a configured id, exactly one usable provider is
 * required, so selection never depends on registration order.
 * @module @gyaani/dsh-blob-store
 */

import { Context, Service } from '@gyaani/cordis'
import z from '@gyaani/schemastery'
import type {
  BlobListRequest,
  BlobListResult,
  BlobReadResult,
  BlobStoreProvider,
  BlobWriteOutcome,
  BlobWriteRequest,
} from './types.ts'
import { BlobStoreError } from './types.ts'

export { BlobStoreError } from './types.ts'
export type {
  BlobEntry,
  BlobErrorCode,
  BlobListRequest,
  BlobListResult,
  BlobReadResult,
  BlobStoreProvider,
  BlobWriteIntent,
  BlobWriteOutcome,
  BlobWriteRequest,
} from './types.ts'

declare module '@gyaani/cordis' {
  interface Context {
    blobStore: BlobStoreRuntime
  }
}

/** Config for the blob-store seam. */
export interface BlobStoreRuntimeConfig {
  /** Explicit provider id. Omitted = auto-select when exactly one usable provider is registered. */
  readonly provider?: string
}

/**
 * The cloud object-storage service. Registered as `ctx.blobStore` (one instance
 * per context).
 *
 * Selection semantics (resolved at execution time, never order-dependent):
 * - A configured id that is registered and `available()` → that provider.
 * - A configured id not registered → `BLOB_PROVIDER_CONFIGURED_MISSING`.
 * - A configured id registered but unavailable → `BLOB_PROVIDER_CONFIGURED_UNAVAILABLE`.
 * - No id configured, exactly one registered usable provider → that provider.
 * - No id configured, multiple usable providers → `BLOB_PROVIDER_AMBIGUOUS`.
 * - No id configured, no usable provider → `BLOB_PROVIDER_UNAVAILABLE`.
 */
export class BlobStoreRuntime extends Service {
  /**
   * Provider selection config. `$DSH_BLOB_STORE_PROVIDER` is equivalent to the
   * `provider` field — an operational override feeding the SAME field, not a
   * hidden priority chain.
   */
  static Config: z<BlobStoreRuntimeConfig> = z.object({
    provider: z.string(),
  })

  private readonly providers = new Map<string, BlobStoreProvider>()
  private readonly providerId: string | undefined

  constructor(ctx: Context, config: BlobStoreRuntimeConfig = {}) {
    super(ctx, 'blobStore')
    this.providerId = config.provider ?? process.env.DSH_BLOB_STORE_PROVIDER
  }

  /**
   * Register an object-storage provider. Throws {@link BlobStoreError}
   * `BLOB_DUPLICATE_PROVIDER` if its id is already registered. Returns a
   * disposer; disposed with the calling fiber.
   * @param provider - the provider; its `id` is the registry key.
   * @returns the disposer that unregisters the provider.
   */
  registerProvider(provider: BlobStoreProvider): () => void {
    if (this.providers.has(provider.id)) {
      throw new BlobStoreError(`a blob-store provider with id "${provider.id}" is already registered`, 'BLOB_DUPLICATE_PROVIDER')
    }
    const store = this.providers
    const dispose = this.ctx.effect(function* () {
      store.set(provider.id, provider)
      yield () => store.delete(provider.id)
    }, 'blob-store.registerProvider()')
    // ctx.effect's disposer returns Promise<void>; our disposer API is
    // synchronous fire-and-forget — discard the (always-resolved) promise.
    return () => void dispose()
  }

  /**
   * List one directory level through the selected provider. Resolves the
   * provider at call time with the selection rules above; throws
   * {@link BlobStoreError} when the capability cannot run.
   * @param request - the directory path, page bound, and continuation token.
   * @param signal - optional cancellation signal forwarded to the provider.
   * @returns one listing page.
   */
  async list(request: BlobListRequest, signal?: AbortSignal): Promise<BlobListResult> {
    return pickProvider(this.providers, this.providerId).list(request, signal)
  }

  /**
   * Read one blob's full content through the selected provider. Resolves the
   * provider at call time with the selection rules above; throws
   * {@link BlobStoreError} when the capability cannot run.
   * @param path - container-relative path of the blob.
   * @param signal - optional cancellation signal forwarded to the provider.
   * @returns the stored bytes plus the observed version token.
   */
  async read(path: string, signal?: AbortSignal): Promise<BlobReadResult> {
    return pickProvider(this.providers, this.providerId).read(path, signal)
  }

  /**
   * Store one blob's full content through the selected provider. Resolves the
   * provider at call time with the selection rules above; throws
   * {@link BlobStoreError} when the capability cannot run or a freshness guard
   * rejects the write.
   * @param request - destination path, content, and optional write intent.
   * @param signal - optional cancellation signal forwarded to the provider.
   * @returns the mutation outcome with the post-write version token.
   */
  async write(request: BlobWriteRequest, signal?: AbortSignal): Promise<BlobWriteOutcome> {
    return pickProvider(this.providers, this.providerId).write(request, signal)
  }
}

interface UsableProvider {
  readonly id: string
  available(): boolean
}

/** The registered providers whose `available()` currently holds. */
function usableProviders<P extends UsableProvider>(providers: ReadonlyMap<string, P>): P[] {
  const usable: P[] = []
  for (const provider of providers.values()) {
    if (provider.available()) usable.push(provider)
  }
  return usable
}

/**
 * Resolve the selected provider or throw the matching {@link BlobStoreError}.
 * A configured id pins the choice; without one, exactly one usable provider is
 * required.
 */
function pickProvider<P extends UsableProvider>(providers: ReadonlyMap<string, P>, configuredId: string | undefined): P {
  if (configuredId !== undefined) {
    const pinned = providers.get(configuredId)
    if (pinned === undefined) {
      throw new BlobStoreError(`configured blob-store provider "${configuredId}" is not registered`, 'BLOB_PROVIDER_CONFIGURED_MISSING')
    }
    if (!pinned.available()) {
      throw new BlobStoreError(`configured blob-store provider "${configuredId}" is registered but unavailable`, 'BLOB_PROVIDER_CONFIGURED_UNAVAILABLE')
    }
    return pinned
  }
  const usable = usableProviders(providers)
  if (usable.length === 1) return usable[0] as P
  if (usable.length === 0) throw new BlobStoreError('no usable blob-store provider is registered', 'BLOB_PROVIDER_UNAVAILABLE')
  const ids = usable.map(provider => provider.id).join(', ')
  throw new BlobStoreError(`multiple usable blob-store providers are registered (${ids}); configure one explicitly`, 'BLOB_PROVIDER_AMBIGUOUS')
}

export default BlobStoreRuntime
