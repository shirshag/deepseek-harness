/**
 * Root-relative Gyaani Admin API paths. Every path stays relative so the access
 * service resolves it beneath the deployment's configured API root and its
 * prefix-escape guard applies; this module never builds an absolute URL.
 * @module @gyaani/dsh-client-knowledge-base/client/paths
 */

import type { KnowledgeBaseId, KnowledgeTenant } from './types.ts'

/**
 * Render one page query.
 * @param page - one-based page number.
 * @param perPage - page size.
 * @returns the encoded query string, including the leading `?`.
 */
function pageQuery(page: number, perPage: number): string {
  return `?page=${String(page)}&per_page=${String(perPage)}`
}

/**
 * Path listing one organization's knowledge bases.
 * @param tenant - client and organization the listing is scoped to.
 * @param page - one-based page number.
 * @param perPage - page size.
 * @returns the root-relative path.
 */
export function knowledgeBasesPath(tenant: KnowledgeTenant, page: number, perPage: number): string {
  return `/v1/clients/${encodeURIComponent(tenant.clientId)}/organizations/${encodeURIComponent(tenant.orgId)}/knowledge-bases${pageQuery(page, perPage)}`
}

/**
 * Path listing one knowledge base's documents.
 * @param tenant - client the knowledge base belongs to.
 * @param kbId - knowledge base whose documents are listed.
 * @param page - one-based page number.
 * @param perPage - page size.
 * @returns the root-relative path.
 */
export function documentsPath(tenant: KnowledgeTenant, kbId: KnowledgeBaseId, page: number, perPage: number): string {
  return `/v1/clients/${encodeURIComponent(tenant.clientId)}/knowledge-bases/${encodeURIComponent(kbId)}/documents${pageQuery(page, perPage)}`
}

/**
 * Path of the organization blob storage summary, the only endpoint that
 * returns signed document URLs.
 * @returns the root-relative path.
 */
export function storageSummaryPath(): string {
  return '/v1/organizations/storage-summary'
}
