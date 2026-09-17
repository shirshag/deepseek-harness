/**
 * Knowledge Base plugin, browser half. It provides `ctx.knowledgeBase`: reads
 * of the Gyaani Admin API's knowledge bases and documents, plus resolution of
 * the read-only signed URL a download needs.
 *
 * This plugin exists in the browser only, because the Workbench session
 * credential does. It never handles that credential itself — every request goes
 * through `ctx.workbenchAccess`, which owns refresh, retry, and the
 * unauthorized redirect.
 * @module @gyaani/dsh-client-knowledge-base/client
 */

import type { ClientContext } from '@gyaani/dsh-client-runtime/client'
import type {} from '@gyaani/dsh-client-access/client'
import { WorkbenchKnowledgeBase } from './service.ts'

export { WorkbenchKnowledgeBase, tenantOf } from './service.ts'
export type { KnowledgeAccessSource, KnowledgeBaseOptions } from './service.ts'
export { decodeBasesPage, decodeDocumentsPage, decodeStorageSummary, signedUrlExpiry, unsignedLocation } from './decode.ts'
export { documentsPath, knowledgeBasesPath, storageSummaryPath } from './paths.ts'
export type {
  KnowledgeBaseId,
  KnowledgeBaseService,
  KnowledgeBaseSummary,
  KnowledgeDocument,
  KnowledgeDocumentId,
  KnowledgePage,
  KnowledgeTenant,
} from './types.ts'

/**
 * Listing page size. The API caps nothing useful here; this is the product's
 * balance between round trips and payload, and it is deliberately fixed rather
 * than configurable, like the access plugin's refresh window.
 */
export const PAGE_SIZE = 50

/**
 * How long before a signed URL's own expiry it stops being handed out, covering
 * clock skew between the browser and the storage account plus the transfer the
 * host is about to start. Sibling of the access plugin's `REFRESH_WINDOW_MS`.
 */
export const SIGNED_URL_SKEW_MS = 60_000

/** Services required by the Knowledge Base plugin. */
export const inject = ['workbenchAccess']

/**
 * Provide the Knowledge Base service for the active Workbench session.
 * @param ctx - client root context carrying the Workbench access service.
 */
export function apply(ctx: ClientContext): void {
  const service = new WorkbenchKnowledgeBase(ctx.workbenchAccess, {
    perPage: PAGE_SIZE,
    signedUrlSkewMs: SIGNED_URL_SKEW_MS,
  })
  ctx.effect(() => ctx.reflect.provide('knowledgeBase', service), 'knowledge-base: service registration')
}
