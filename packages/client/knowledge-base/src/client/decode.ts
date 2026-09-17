/**
 * Runtime validation of Gyaani Admin API responses. These cross a wire
 * boundary, so every field the plugin reads is checked here rather than
 * asserted through a cast; a malformed response fails with the field that was
 * wrong instead of surfacing `undefined` deeper in the UI.
 * @module @gyaani/dsh-client-knowledge-base/client/decode
 */

import type {
  KnowledgeBaseId,
  KnowledgeBaseSummary,
  KnowledgeDocument,
  KnowledgeDocumentId,
  KnowledgePage,
} from './types.ts'

/** One file entry of the organization storage summary. */
export interface StorageSummaryFile {
  /** Signed storage URL, valid until its own `se` parameter. */
  readonly signedUrl: string
}

/**
 * Narrow one value to a JSON object.
 * @param value - candidate value.
 * @param subject - path used in the failure message.
 * @returns the value as a record.
 * @throws Error when the value is not a plain object.
 */
function asRecord(value: unknown, subject: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`knowledge base: ${subject} must be an object`)
  }
  return value as Record<string, unknown>
}

/**
 * Read one required string field.
 * @param source - record to read.
 * @param field - field name.
 * @param subject - path used in the failure message.
 * @returns the field value.
 * @throws Error when the field is missing or not a string.
 */
function stringField(source: Record<string, unknown>, field: string, subject: string): string {
  const value = source[field]
  if (typeof value !== 'string') throw new Error(`knowledge base: ${subject}.${field} must be a string`)
  return value
}

/**
 * Read one optional string field, treating null and absence alike.
 * @param source - record to read.
 * @param field - field name.
 * @returns the field value, or the empty string when absent.
 */
function optionalString(source: Record<string, unknown>, field: string): string {
  const value = source[field]
  return typeof value === 'string' ? value : ''
}

/**
 * Read one optional count field.
 * @param source - record to read.
 * @param field - field name.
 * @returns the field value, or zero when absent or not a finite number.
 */
function optionalCount(source: Record<string, unknown>, field: string): number {
  const value = source[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Unwrap the API's success envelope.
 * @param value - parsed response body.
 * @returns the `data` object.
 * @throws Error when the envelope reports failure or carries no data object.
 */
function envelopeData(value: unknown): Record<string, unknown> {
  const envelope = asRecord(value, 'response')
  if (envelope.success !== true) {
    const message = typeof envelope.message === 'string' && envelope.message !== '' ? envelope.message : 'the request was rejected'
    throw new Error(`knowledge base: ${message}`)
  }
  return asRecord(envelope.data, 'response.data')
}

/**
 * Read one array field.
 * @param source - record to read.
 * @param field - field name.
 * @param subject - path used in the failure message.
 * @returns the field value.
 * @throws Error when the field is not an array.
 */
function arrayField(source: Record<string, unknown>, field: string, subject: string): unknown[] {
  const value = source[field]
  if (!Array.isArray(value)) throw new Error(`knowledge base: ${subject}.${field} must be an array`)
  return value
}

/**
 * Derive the next page number from the API's pagination block. The API reports
 * a running total rather than a cursor, so the page after the last full page is
 * the end of the listing.
 * @param data - the response `data` object.
 * @param page - the page that was requested.
 * @param perPage - the page size that was requested.
 * @returns the next page number, or undefined once the listing is exhausted.
 */
function nextPageOf(data: Record<string, unknown>, page: number, perPage: number): number | undefined {
  const meta = typeof data.meta === 'object' && data.meta !== null && !Array.isArray(data.meta)
    ? data.meta as Record<string, unknown>
    : {}
  const total = optionalCount(meta, 'total') || optionalCount(data, 'total')
  return page * perPage < total ? page + 1 : undefined
}

/**
 * Decode one page of knowledge bases.
 * @param value - parsed response body.
 * @param page - the page that was requested.
 * @param perPage - the page size that was requested.
 * @returns the decoded page.
 * @throws Error when any read field is missing or ill-typed.
 */
export function decodeBasesPage(value: unknown, page: number, perPage: number): KnowledgePage<KnowledgeBaseSummary> {
  const data = envelopeData(value)
  const items = arrayField(data, 'knowledge_bases', 'response.data').map((item, index): KnowledgeBaseSummary => {
    const record = asRecord(item, `response.data.knowledge_bases[${String(index)}]`)
    const subject = `response.data.knowledge_bases[${String(index)}]`
    return {
      id: stringField(record, 'id', subject) as KnowledgeBaseId,
      name: stringField(record, 'name', subject),
      totalDocuments: optionalCount(record, 'total_documents_count'),
      ingestedDocuments: optionalCount(record, 'ingested_documents_count'),
    }
  })
  const nextPage = nextPageOf(data, page, perPage)
  return { items, ...(nextPage === undefined ? {} : { nextPage }) }
}

/**
 * Decode one page of documents.
 * @param value - parsed response body.
 * @param page - the page that was requested.
 * @param perPage - the page size that was requested.
 * @returns the decoded page.
 * @throws Error when any read field is missing or ill-typed.
 */
export function decodeDocumentsPage(value: unknown, page: number, perPage: number): KnowledgePage<KnowledgeDocument> {
  const data = envelopeData(value)
  const items = arrayField(data, 'documents', 'response.data').map((item, index): KnowledgeDocument => {
    const subject = `response.data.documents[${String(index)}]`
    const record = asRecord(item, subject)
    return {
      id: stringField(record, 'id', subject) as KnowledgeDocumentId,
      knowledgeBaseId: stringField(record, 'knowledge_base_id', subject) as KnowledgeBaseId,
      fileName: stringField(record, 'file_name', subject),
      fileType: optionalString(record, 'file_type'),
      blobUrl: stringField(record, 'file_path', subject),
      createdAt: optionalString(record, 'created_at'),
      ingestionStatus: optionalString(record, 'ingestion_status'),
    }
  })
  const nextPage = nextPageOf(data, page, perPage)
  return { items, ...(nextPage === undefined ? {} : { nextPage }) }
}

/**
 * Decode the organization storage summary into signed URLs keyed by the
 * document's unsigned storage location, which is what the documents listing
 * reports. Keying on the location rather than the file name avoids depending
 * on the storage layer's id-prefixing and space-substitution rules.
 * @param value - parsed response body.
 * @returns signed URLs by unsigned storage location.
 * @throws Error when the envelope or the knowledge base array is ill-typed.
 */
export function decodeStorageSummary(value: unknown): ReadonlyMap<string, StorageSummaryFile> {
  const data = envelopeData(value)
  const index = new Map<string, StorageSummaryFile>()
  const bases = arrayField(data, 'knowledge_bases', 'response.data')
  for (const [baseIndex, base] of bases.entries()) {
    const subject = `response.data.knowledge_bases[${String(baseIndex)}]`
    const record = asRecord(base, subject)
    for (const [fileIndex, file] of arrayField(record, 'files', subject).entries()) {
      const fileSubject = `${subject}.files[${String(fileIndex)}]`
      const signedUrl = stringField(asRecord(file, fileSubject), 'file_path', fileSubject)
      index.set(unsignedLocation(signedUrl), { signedUrl })
    }
  }
  return index
}

/**
 * Reduce a storage URL to the location that identifies the blob, dropping the
 * signature query and normalizing host case so a signed and an unsigned URL for
 * the same document produce the same key.
 * @param url - signed or unsigned storage URL.
 * @returns the comparable location, or the input unchanged when it does not parse.
 */
export function unsignedLocation(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname}`
  } catch {
    return url
  }
}

/**
 * Read a signed URL's own expiry.
 * @param url - signed storage URL.
 * @returns the expiry in epoch milliseconds, or 0 when it carries none.
 */
export function signedUrlExpiry(url: string): number {
  try {
    const expiry = new URL(url).searchParams.get('se')
    const parsed = expiry === null ? Number.NaN : Date.parse(expiry)
    return Number.isNaN(parsed) ? 0 : parsed
  } catch {
    return 0
  }
}
