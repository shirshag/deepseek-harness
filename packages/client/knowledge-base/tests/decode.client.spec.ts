/**
 * Decoder contract: Gyaani Admin API responses cross a wire boundary, so every
 * field the plugin reads is checked and a malformed response names the field
 * that was wrong.
 */
import { describe, expect, it } from 'vitest'
import {
  decodeBasesPage,
  decodeDocumentsPage,
  decodeStorageSummary,
  signedUrlExpiry,
  unsignedLocation,
} from '../src/client/decode.ts'

/** Wrap one `data` object in the API's success envelope. */
function envelope(data: unknown): unknown {
  return { success: true, message: '', data }
}

describe('decodeBasesPage', () => {
  it('reads the fields the browser lists and reports the next page', () => {
    const page = decodeBasesPage(envelope({
      knowledge_bases: [{ id: 'kb1', name: 'Policies', total_documents_count: 5, ingested_documents_count: 3 }],
      meta: { page: 1, per_page: 1, total: 4 },
    }), 1, 1)
    expect(page.items).toEqual([{ id: 'kb1', name: 'Policies', totalDocuments: 5, ingestedDocuments: 3 }])
    expect(page.nextPage).toBe(2)
  })

  it('omits the next page once the listing is exhausted', () => {
    const page = decodeBasesPage(envelope({ knowledge_bases: [], meta: { total: 1 } }), 1, 50)
    expect(page.nextPage).toBeUndefined()
  })

  it('falls back to a top-level total when the pagination block is absent', () => {
    const page = decodeBasesPage(envelope({ knowledge_bases: [], total: 120 }), 1, 50)
    expect(page.nextPage).toBe(2)
  })

  it('defaults absent counts to zero', () => {
    const page = decodeBasesPage(envelope({ knowledge_bases: [{ id: 'kb1', name: 'Empty' }] }), 1, 50)
    expect(page.items[0]).toMatchObject({ totalDocuments: 0, ingestedDocuments: 0 })
  })

  it('rejects a non-object response', () => {
    expect(() => decodeBasesPage('nope', 1, 50)).toThrow('response must be an object')
  })

  it('rejects an array response', () => {
    expect(() => decodeBasesPage([], 1, 50)).toThrow('response must be an object')
  })

  it('reports the API message when the envelope is not successful', () => {
    expect(() => decodeBasesPage({ success: false, message: 'orgId must be a valid UUID' }, 1, 50))
      .toThrow('orgId must be a valid UUID')
  })

  it('reports a generic rejection when the envelope carries no message', () => {
    expect(() => decodeBasesPage({ success: false }, 1, 50)).toThrow('the request was rejected')
  })

  it('rejects a missing data object', () => {
    expect(() => decodeBasesPage({ success: true }, 1, 50)).toThrow('response.data must be an object')
  })

  it('rejects a knowledge base list that is not an array', () => {
    expect(() => decodeBasesPage(envelope({ knowledge_bases: {} }), 1, 50))
      .toThrow('response.data.knowledge_bases must be an array')
  })

  it('rejects a knowledge base entry that is not an object', () => {
    expect(() => decodeBasesPage(envelope({ knowledge_bases: ['kb1'] }), 1, 50))
      .toThrow('response.data.knowledge_bases[0] must be an object')
  })

  it('rejects a knowledge base without a name', () => {
    expect(() => decodeBasesPage(envelope({ knowledge_bases: [{ id: 'kb1' }] }), 1, 50))
      .toThrow('response.data.knowledge_bases[0].name must be a string')
  })

  it('ignores a pagination block that is not an object', () => {
    const page = decodeBasesPage(envelope({ knowledge_bases: [], meta: 'later' }), 1, 50)
    expect(page.nextPage).toBeUndefined()
  })
})

describe('decodeDocumentsPage', () => {
  it('reads the document fields the browser lists', () => {
    const page = decodeDocumentsPage(envelope({
      documents: [{
        id: 'd1',
        knowledge_base_id: 'kb1',
        file_name: 'Inference Engineering.pdf',
        file_type: '.pdf',
        file_path: 'https://store.example.com/c/d1_Inference_Engineering.pdf',
        created_at: '2026-08-29T10:27:59Z',
        ingestion_status: 'pending_approval',
      }],
      meta: { total: 1 },
    }), 1, 50)
    expect(page.items[0]).toEqual({
      id: 'd1',
      knowledgeBaseId: 'kb1',
      fileName: 'Inference Engineering.pdf',
      fileType: '.pdf',
      blobUrl: 'https://store.example.com/c/d1_Inference_Engineering.pdf',
      createdAt: '2026-08-29T10:27:59Z',
      ingestionStatus: 'pending_approval',
    })
  })

  it('treats absent optional strings as empty', () => {
    const page = decodeDocumentsPage(envelope({
      documents: [{ id: 'd1', knowledge_base_id: 'kb1', file_name: 'x.csv', file_path: 'https://s/x' }],
    }), 1, 50)
    expect(page.items[0]).toMatchObject({ fileType: '', createdAt: '', ingestionStatus: '' })
  })

  it('reports the next page while documents remain', () => {
    const page = decodeDocumentsPage(envelope({
      documents: [{ id: 'd1', knowledge_base_id: 'kb1', file_name: 'x.pdf', file_path: 'https://s/x' }],
      meta: { page: 1, per_page: 1, total: 5 },
    }), 1, 1)
    expect(page.nextPage).toBe(2)
  })

  it('rejects a document list that is not an array', () => {
    expect(() => decodeDocumentsPage(envelope({ documents: 3 }), 1, 50))
      .toThrow('response.data.documents must be an array')
  })

  it('rejects a document without a storage location', () => {
    expect(() => decodeDocumentsPage(envelope({ documents: [{ id: 'd1', knowledge_base_id: 'kb1', file_name: 'x' }] }), 1, 50))
      .toThrow('response.data.documents[0].file_path must be a string')
  })
})

describe('decodeStorageSummary', () => {
  it('indexes signed URLs by their unsigned storage location', () => {
    const index = decodeStorageSummary(envelope({
      knowledge_bases: [{
        kb_id: 'kb1',
        files: [{ file_name: 'd1_x.pdf', file_path: 'https://Store.example.com/c/d1_x.pdf?se=2099-01-01T00%3A00%3A00Z&sig=abc&sp=r' }],
      }],
    }))
    expect([...index.keys()]).toEqual(['https://store.example.com/c/d1_x.pdf'])
    expect(index.get('https://store.example.com/c/d1_x.pdf')?.signedUrl).toContain('sig=abc')
  })

  it('rejects a files list that is not an array', () => {
    expect(() => decodeStorageSummary(envelope({ knowledge_bases: [{ kb_id: 'kb1', files: null }] })))
      .toThrow('response.data.knowledge_bases[0].files must be an array')
  })

  it('rejects a file entry without a storage location', () => {
    expect(() => decodeStorageSummary(envelope({ knowledge_bases: [{ kb_id: 'kb1', files: [{}] }] })))
      .toThrow('response.data.knowledge_bases[0].files[0].file_path must be a string')
  })
})

describe('unsignedLocation', () => {
  it('drops the signature query and lowercases the host', () => {
    expect(unsignedLocation('https://Store.EXAMPLE.com/c/x.pdf?sig=abc&sp=r'))
      .toBe('https://store.example.com/c/x.pdf')
  })

  it('returns an unparsable value unchanged so it can still be compared', () => {
    expect(unsignedLocation('not a url')).toBe('not a url')
  })
})

describe('signedUrlExpiry', () => {
  it('reads the URL’s own expiry', () => {
    expect(signedUrlExpiry('https://s/x?se=2026-09-16T12:41:52Z')).toBe(Date.parse('2026-09-16T12:41:52Z'))
  })

  it('reports no expiry when the parameter is absent', () => {
    expect(signedUrlExpiry('https://s/x')).toBe(0)
  })

  it('reports no expiry when the parameter does not parse', () => {
    expect(signedUrlExpiry('https://s/x?se=soon')).toBe(0)
  })

  it('reports no expiry for an unparsable URL', () => {
    expect(signedUrlExpiry('not a url')).toBe(0)
  })
})
