/**
 * Vocabulary for the Knowledge Base capability seam (`ctx.knowledgeBase`): the
 * two listing levels the Gyaani Admin API exposes, and the signed-URL lookup a
 * download needs. Identities are opaque strings the API mints; nothing here
 * interprets them beyond passing them back.
 * @module @gyaani/dsh-client-knowledge-base/client/types
 */

import type { Branded } from '@gyaani/dsh-brand'

/** One knowledge base's identity within a client. */
export type KnowledgeBaseId = Branded<'KnowledgeBaseId'>

/** One document's identity within a knowledge base. */
export type KnowledgeDocumentId = Branded<'KnowledgeDocumentId'>

/** One knowledge base as the browser lists it. */
export interface KnowledgeBaseSummary {
  readonly id: KnowledgeBaseId
  /** Operator-facing name; free text that may repeat or change. */
  readonly name: string
  /** Documents registered in this knowledge base. */
  readonly totalDocuments: number
  /** Documents that finished ingestion. */
  readonly ingestedDocuments: number
}

/** One document as the browser lists it. */
export interface KnowledgeDocument {
  readonly id: KnowledgeDocumentId
  readonly knowledgeBaseId: KnowledgeBaseId
  /** Original file name, without the storage layer's id prefix. */
  readonly fileName: string
  /** Extension reported by the API, including the leading dot. */
  readonly fileType: string
  /**
   * Unsigned storage URL. It is the join key against the organization storage
   * summary, which is the only endpoint that mints a signed URL; it is never
   * fetched directly.
   */
  readonly blobUrl: string
  /** Creation instant, ISO-8601. */
  readonly createdAt: string
  /** Ingestion state reported by the API, for display only. */
  readonly ingestionStatus: string
}

/** One page of a paginated Knowledge Base listing. */
export interface KnowledgePage<T> {
  readonly items: readonly T[]
  /** Next page number, absent once the listing is exhausted. */
  readonly nextPage?: number
}

/** The tenant a listing is scoped to, taken from the Workbench access snapshot. */
export interface KnowledgeTenant {
  readonly clientId: string
  readonly orgId: string
}

/**
 * Browser-facing Knowledge Base reads. Every call carries the Workbench
 * session credential through the access service, so this seam exists only in
 * the browser; the host never holds that credential.
 */
export interface KnowledgeBaseService {
  /**
   * Resolve the tenant the current session browses, or undefined while the
   * access snapshot is still loading or unauthorized.
   * @returns the active client and organization, when both are known.
   */
  tenant(): KnowledgeTenant | undefined

  /**
   * Subscribe to tenant changes, including organization switches in another tab.
   * @param listener - called after any tenant change.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void

  /**
   * List one page of the organization's knowledge bases.
   * @param request - tenant and one-based page number.
   * @param signal - cancellation forwarded to the request.
   * @returns the page and the next page number, when more remain.
   */
  listBases(request: { tenant: KnowledgeTenant; page: number }, signal?: AbortSignal): Promise<KnowledgePage<KnowledgeBaseSummary>>

  /**
   * List one page of a knowledge base's documents.
   * @param request - tenant, knowledge base, and one-based page number.
   * @param signal - cancellation forwarded to the request.
   * @returns the page and the next page number, when more remain.
   */
  listDocuments(
    request: { tenant: KnowledgeTenant; kbId: KnowledgeBaseId; page: number },
    signal?: AbortSignal,
  ): Promise<KnowledgePage<KnowledgeDocument>>

  /**
   * Resolve the read-only signed URL for one document, refreshing the shared
   * organization index when the cached entry is missing or near expiry.
   * @param request - the document whose unsigned storage URL is the join key.
   * @param signal - cancellation forwarded to the request.
   * @returns a signed URL valid for at least the configured skew window.
   * @throws Error when the organization index has no entry for the document.
   */
  signedUrl(request: { blobUrl: string }, signal?: AbortSignal): Promise<string>
}

declare module '@gyaani/cordis' {
  interface Context {
    /** Knowledge Base reads for the active Workbench session. */
    knowledgeBase: KnowledgeBaseService
  }
}
