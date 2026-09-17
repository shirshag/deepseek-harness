/**
 * Provider contract: listings carry the Workbench credential through the access
 * service, and signed-URL resolution refreshes the organization index only when
 * the entry a caller needs is missing or near its own expiry.
 */
import { describe, expect, it, vi } from 'vitest'
import { WorkbenchKnowledgeBase, tenantOf } from '../src/client/service.ts'
import { documentsPath, knowledgeBasesPath, storageSummaryPath } from '../src/client/paths.ts'
import type { KnowledgeAccessSource } from '../src/client/service.ts'
import type { KnowledgeBaseId, KnowledgeTenant } from '../src/client/types.ts'

const TENANT: KnowledgeTenant = { clientId: 'c1', orgId: 'o1' }

/** A signed URL expiring at `iso`. */
function signed(path: string, iso: string): string {
  return `https://store.example.com/c/${path}?se=${iso}&sig=abc&sp=r`
}

/** One storage-summary body holding `files`. */
function summaryBody(files: readonly string[]): unknown {
  return { success: true, data: { knowledge_bases: [{ kb_id: 'kb1', files: files.map(file => ({ file_path: file })) }] } }
}

/** An access source answering each path from `bodies`. */
function access(bodies: Record<string, unknown>, snapshot: unknown = { status: 'ready', access: { clientId: 'c1', activeOrganization: { org_id: 'o1' } } }) {
  const requestProtected = vi.fn(async (path: string) => {
    const body = bodies[path.split('?')[0] as string]
    if (body === undefined) return new Response('missing', { status: 404 })
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  const source: KnowledgeAccessSource = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    requestProtected,
  }
  return { source, requestProtected }
}

/** A provider over `bodies` with a one-minute skew window. */
function provider(bodies: Record<string, unknown>) {
  const { source, requestProtected } = access(bodies)
  return {
    service: new WorkbenchKnowledgeBase(source, { perPage: 50, signedUrlSkewMs: 60_000 }),
    requestProtected,
  }
}

describe('tenantOf', () => {
  it('reads the client and organization from a ready snapshot', () => {
    expect(tenantOf({ status: 'ready', access: { clientId: 'c1', activeOrganization: { org_id: 'o1' } } }))
      .toEqual({ clientId: 'c1', orgId: 'o1' })
  })

  it.each([
    ['a non-object snapshot', 'loading'],
    ['null', null],
    ['a snapshot that is not ready', { status: 'loading' }],
    ['a ready snapshot without access data', { status: 'ready', access: null }],
    ['a ready snapshot without a client', { status: 'ready', access: { activeOrganization: { org_id: 'o1' } } }],
    ['a ready snapshot without an active organization', { status: 'ready', access: { clientId: 'c1' } }],
    ['an active organization without an id', { status: 'ready', access: { clientId: 'c1', activeOrganization: {} } }],
  ])('reports no tenant for %s', (_case, snapshot) => {
    expect(tenantOf(snapshot)).toBeUndefined()
  })
})

describe('WorkbenchKnowledgeBase listings', () => {
  it('lists knowledge bases under the configured page size', async () => {
    const path = knowledgeBasesPath(TENANT, 1, 50)
    const { service, requestProtected } = provider({
      [path.split('?')[0] as string]: { success: true, data: { knowledge_bases: [{ id: 'kb1', name: 'Policies' }] } },
    })
    const page = await service.listBases({ tenant: TENANT, page: 1 })
    expect(page.items[0]?.name).toBe('Policies')
    expect(requestProtected).toHaveBeenCalledWith(path, expect.objectContaining({ headers: { accept: 'application/json' } }))
  })

  it('lists one knowledge base’s documents', async () => {
    const path = documentsPath(TENANT, 'kb1' as KnowledgeBaseId, 2, 50)
    const { service, requestProtected } = provider({
      [path.split('?')[0] as string]: {
        success: true,
        data: { documents: [{ id: 'd1', knowledge_base_id: 'kb1', file_name: 'x.pdf', file_path: 'https://s/x' }] },
      },
    })
    const page = await service.listDocuments({ tenant: TENANT, kbId: 'kb1' as KnowledgeBaseId, page: 2 })
    expect(page.items[0]?.id).toBe('d1')
    expect(requestProtected).toHaveBeenCalledWith(path, expect.anything())
  })

  it('forwards the caller’s cancellation signal', async () => {
    const path = knowledgeBasesPath(TENANT, 1, 50)
    const { service, requestProtected } = provider({
      [path.split('?')[0] as string]: { success: true, data: { knowledge_bases: [] } },
    })
    const controller = new AbortController()
    await service.listBases({ tenant: TENANT, page: 1 }, controller.signal)
    expect(requestProtected).toHaveBeenCalledWith(path, expect.objectContaining({ signal: controller.signal }))
  })

  it('reports the HTTP status when the request fails', async () => {
    const { service } = provider({})
    await expect(service.listBases({ tenant: TENANT, page: 1 })).rejects.toThrow('failed with HTTP 404')
  })

  it('reports a body that is not JSON', async () => {
    const { source } = access({})
    const service = new WorkbenchKnowledgeBase({
      ...source,
      requestProtected: async () => new Response('<html>', { status: 200 }),
    }, { perPage: 50, signedUrlSkewMs: 60_000 })
    await expect(service.listBases({ tenant: TENANT, page: 1 })).rejects.toThrow('was not valid JSON')
  })

  it('exposes the access service’s tenant and subscription', () => {
    const unsubscribe = vi.fn()
    const subscribe = vi.fn(() => unsubscribe)
    const service = new WorkbenchKnowledgeBase({
      getSnapshot: () => ({ status: 'ready', access: { clientId: 'c1', activeOrganization: { org_id: 'o1' } } }),
      subscribe,
      requestProtected: async () => new Response('{}'),
    }, { perPage: 50, signedUrlSkewMs: 60_000 })
    expect(service.tenant()).toEqual(TENANT)
    expect(service.subscribe(() => {})).toBe(unsubscribe)
  })
})

describe('WorkbenchKnowledgeBase signed URLs', () => {
  const far = '2099-01-01T00:00:00Z'

  it('fetches the organization index once and serves later lookups from it', async () => {
    const { service, requestProtected } = provider({
      [storageSummaryPath()]: summaryBody([signed('a.pdf', far), signed('b.pdf', far)]),
    })
    expect(await service.signedUrl({ blobUrl: 'https://store.example.com/c/a.pdf' })).toContain('a.pdf')
    expect(await service.signedUrl({ blobUrl: 'https://store.example.com/c/b.pdf' })).toContain('b.pdf')
    expect(requestProtected).toHaveBeenCalledTimes(1)
  })

  it('collapses concurrent lookups onto one index request', async () => {
    const { service, requestProtected } = provider({
      [storageSummaryPath()]: summaryBody([signed('a.pdf', far), signed('b.pdf', far)]),
    })
    await Promise.all([
      service.signedUrl({ blobUrl: 'https://store.example.com/c/a.pdf' }),
      service.signedUrl({ blobUrl: 'https://store.example.com/c/b.pdf' }),
    ])
    expect(requestProtected).toHaveBeenCalledTimes(1)
  })

  it('refetches when the cached entry is inside the skew window', async () => {
    const soon = new Date(Date.now() + 10_000).toISOString()
    const { service, requestProtected } = provider({ [storageSummaryPath()]: summaryBody([signed('a.pdf', soon)]) })
    await expect(service.signedUrl({ blobUrl: 'https://store.example.com/c/a.pdf' }))
      .rejects.toThrow('not available for download yet')
    expect(requestProtected).toHaveBeenCalledTimes(1)
  })

  it('refuses a document the organization index does not carry', async () => {
    const { service } = provider({ [storageSummaryPath()]: summaryBody([signed('a.pdf', far)]) })
    await expect(service.signedUrl({ blobUrl: 'https://store.example.com/c/missing.pdf' }))
      .rejects.toThrow('not available for download yet')
  })

  it('refetches after a miss so a newly uploaded document resolves', async () => {
    let files = [signed('a.pdf', far)]
    const service = new WorkbenchKnowledgeBase({
      getSnapshot: () => ({ status: 'ready', access: { clientId: 'c1', activeOrganization: { org_id: 'o1' } } }),
      subscribe: () => () => {},
      requestProtected: async () => new Response(JSON.stringify(summaryBody(files)), { status: 200 }),
    }, { perPage: 50, signedUrlSkewMs: 60_000 })

    await expect(service.signedUrl({ blobUrl: 'https://store.example.com/c/b.pdf' })).rejects.toThrow()
    files = [signed('a.pdf', far), signed('b.pdf', far)]
    expect(await service.signedUrl({ blobUrl: 'https://store.example.com/c/b.pdf' })).toContain('b.pdf')
  })
})
