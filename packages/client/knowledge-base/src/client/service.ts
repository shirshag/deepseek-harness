/**
 * The Knowledge Base service provider. It reads the Gyaani Admin API through
 * the Workbench access service, which owns the session credential, its
 * proactive refresh, and the single reactive retry; nothing here touches a
 * token, a cookie, or an absolute URL.
 *
 * Signed document URLs come from one organization-wide endpoint that is not
 * paginated and mints every URL at once, so they are indexed here and resolved
 * at download time rather than at list time: the index is fetched on first use
 * and refreshed only when the entry a caller needs is missing or near expiry.
 * @module @gyaani/dsh-client-knowledge-base/client/service
 */

import { decodeBasesPage, decodeDocumentsPage, decodeStorageSummary, signedUrlExpiry, unsignedLocation } from './decode.ts'
import { documentsPath, knowledgeBasesPath, storageSummaryPath } from './paths.ts'
import type { StorageSummaryFile } from './decode.ts'
import type {
  KnowledgeBaseId,
  KnowledgeBaseService,
  KnowledgeBaseSummary,
  KnowledgeDocument,
  KnowledgePage,
  KnowledgeTenant,
} from './types.ts'

/** The access-service surface this provider depends on. */
export interface KnowledgeAccessSource {
  /** Read the current access snapshot. */
  getSnapshot(): unknown
  /** Subscribe to snapshot replacement. */
  subscribe(listener: () => void): () => void
  /** Issue one credentialed request beneath the configured API root. */
  requestProtected(path: string, init?: RequestInit): Promise<Response>
}

/** Resolved provider configuration. */
export interface KnowledgeBaseOptions {
  /** Listing page size requested from the API. */
  readonly perPage: number
  /** How long before a signed URL's own expiry it stops being handed out. */
  readonly signedUrlSkewMs: number
}

/**
 * Read the tenant out of an access snapshot without importing the access
 * package's state union, which would make this provider recompile with it.
 * @param snapshot - the access service's current snapshot.
 * @returns the client and organization, when the snapshot is ready and carries both.
 */
export function tenantOf(snapshot: unknown): KnowledgeTenant | undefined {
  if (typeof snapshot !== 'object' || snapshot === null) return undefined
  const state = snapshot as { status?: unknown; access?: unknown }
  if (state.status !== 'ready' || typeof state.access !== 'object' || state.access === null) return undefined
  const access = state.access as { clientId?: unknown; activeOrganization?: unknown }
  const organization = access.activeOrganization
  if (typeof access.clientId !== 'string' || typeof organization !== 'object' || organization === null) return undefined
  const orgId = (organization as { org_id?: unknown }).org_id
  if (typeof orgId !== 'string') return undefined
  return { clientId: access.clientId, orgId }
}

/**
 * Read one JSON response, turning a non-2xx into an error naming the status.
 * @param response - the access service's response.
 * @returns the parsed body.
 * @throws Error when the status is not ok or the body is not JSON.
 */
async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`knowledge base request failed with HTTP ${String(response.status)}`)
  try {
    return await response.json()
  } catch {
    throw new Error('knowledge base response was not valid JSON')
  }
}

/** Knowledge Base reads over one Workbench access service. */
export class WorkbenchKnowledgeBase implements KnowledgeBaseService {
  /** Signed URLs by unsigned storage location, refreshed as a whole. */
  private index: ReadonlyMap<string, StorageSummaryFile> | undefined

  /** In-flight index fetch, shared so concurrent downloads issue one request. */
  private indexInFlight: Promise<ReadonlyMap<string, StorageSummaryFile>> | undefined

  constructor(
    private readonly access: KnowledgeAccessSource,
    private readonly options: KnowledgeBaseOptions,
  ) {}

  /** @inheritdoc */
  tenant(): KnowledgeTenant | undefined {
    return tenantOf(this.access.getSnapshot())
  }

  /** @inheritdoc */
  subscribe(listener: () => void): () => void {
    return this.access.subscribe(listener)
  }

  /** @inheritdoc */
  async listBases(request: { tenant: KnowledgeTenant; page: number }, signal?: AbortSignal): Promise<KnowledgePage<KnowledgeBaseSummary>> {
    const body = await this.get(knowledgeBasesPath(request.tenant, request.page, this.options.perPage), signal)
    return decodeBasesPage(body, request.page, this.options.perPage)
  }

  /** @inheritdoc */
  async listDocuments(
    request: { tenant: KnowledgeTenant; kbId: KnowledgeBaseId; page: number },
    signal?: AbortSignal,
  ): Promise<KnowledgePage<KnowledgeDocument>> {
    const body = await this.get(documentsPath(request.tenant, request.kbId, request.page, this.options.perPage), signal)
    return decodeDocumentsPage(body, request.page, this.options.perPage)
  }

  /** @inheritdoc */
  async signedUrl(request: { blobUrl: string }, signal?: AbortSignal): Promise<string> {
    const key = unsignedLocation(request.blobUrl)
    const cached = this.usable(this.index?.get(key))
    if (cached !== undefined) return cached
    const refreshed = this.usable((await this.refreshIndex(signal)).get(key))
    if (refreshed !== undefined) return refreshed
    throw new Error('this document is not available for download yet')
  }

  /**
   * Return a cached signed URL while it stays valid through the skew window.
   * @param file - the indexed entry, when one exists.
   * @returns the signed URL, or undefined when absent or too close to expiry.
   */
  private usable(file: StorageSummaryFile | undefined): string | undefined {
    if (file === undefined) return undefined
    return signedUrlExpiry(file.signedUrl) > Date.now() + this.options.signedUrlSkewMs ? file.signedUrl : undefined
  }

  /**
   * Re-fetch the organization storage summary, collapsing concurrent callers
   * onto one request.
   * @param signal - cancellation forwarded to the request.
   * @returns the refreshed index.
   */
  private async refreshIndex(signal?: AbortSignal): Promise<ReadonlyMap<string, StorageSummaryFile>> {
    this.indexInFlight ??= this.get(storageSummaryPath(), signal)
      .then(body => decodeStorageSummary(body))
      .finally(() => { this.indexInFlight = undefined })
    const index = await this.indexInFlight
    this.index = index
    return index
  }

  /**
   * Issue one credentialed GET.
   * @param path - root-relative API path.
   * @param signal - cancellation forwarded to the request.
   * @returns the parsed response body.
   */
  private async get(path: string, signal?: AbortSignal): Promise<unknown> {
    const response = await this.access.requestProtected(path, {
      headers: { accept: 'application/json' },
      ...(signal === undefined ? {} : { signal }),
    })
    return readJson(response)
  }
}
