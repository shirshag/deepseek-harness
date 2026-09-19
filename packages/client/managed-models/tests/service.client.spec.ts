/**
 * The browser provider: fetch, publish, join usage — and the two failure
 * asymmetries that matter (a refused publish throws, a failed usage read does
 * not).
 */

import { describe, expect, it, vi } from 'vitest'
import { WorkbenchManagedModels } from '@gyaani/dsh-client-managed-models/client'
import type { ManagedModelsApi, ManagedModelsAccessSource } from '@gyaani/dsh-client-managed-models/client'
import type { PublishedModelRow, PublishedModelView, RpcResponse } from '@gyaani/dsh-api-remotes/client'

const LIST_BODY = {
  success: true,
  data: {
    models: [{
      id: 'gyaani-fast',
      display_name: 'Gyaani Fast',
      connection: 'sealed-blob',
      context_window: 1000000,
      max_output_tokens: 8192,
    }],
  },
}

const USAGE_BODY = {
  success: true,
  data: {
    models: [{ id: 'gyaani-fast', token_limit: 5000000, used_tokens: 244857, remaining_tokens: 4755143 }],
  },
}

const VIEW: PublishedModelView = { id: 'gyaani-fast', displayName: 'Gyaani Fast', enabled: true }

/** An access source answering each path from a fixed body, or failing it. */
function access(bodies: Record<string, unknown>): ManagedModelsAccessSource & { paths: string[] } {
  const paths: string[] = []
  return {
    paths,
    requestProtected(path: string): Promise<Response> {
      paths.push(path)
      const body = bodies[path]
      if (body === undefined) return Promise.reject(new Error(`no fixture for ${path}`))
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
    },
  }
}

/** A host API recording published rows and answering with fixed views. */
function api(response?: RpcResponse<{ models: PublishedModelView[] }>): ManagedModelsApi & {
  published: PublishedModelRow[][]
} {
  const published: PublishedModelRow[][] = []
  const answer = response ?? { rpcId: 'r', result: { ok: true as const, value: { models: [VIEW] } } }
  return {
    published,
    models: {
      publish: (payload) => {
        published.push(payload.models)
        return Promise.resolve(answer)
      },
      published: () => Promise.resolve(answer as never),
    },
  } as ManagedModelsApi & { published: PublishedModelRow[][] }
}

describe('WorkbenchManagedModels.refresh', () => {
  it('fetches the list, publishes it to the host, and joins usage', async () => {
    const source = access({ '/v1/model-list': LIST_BODY, '/v1/model-usage': USAGE_BODY })
    const host = api()
    const service = new WorkbenchManagedModels(source, host)
    await service.refresh()
    expect(source.paths).toEqual(['/v1/model-list', '/v1/model-usage'])
    expect(host.published[0]?.[0]?.connection).toBe('sealed-blob')
    expect(service.entries()).toEqual([{
      id: 'gyaani-fast',
      displayName: 'Gyaani Fast',
      enabled: true,
      usage: { id: 'gyaani-fast', tokenLimit: 5000000, usedTokens: 244857, remainingTokens: 4755143 },
    }])
  })

  it('forwards the sealed blob verbatim and never opens it', async () => {
    const source = access({ '/v1/model-list': LIST_BODY, '/v1/model-usage': USAGE_BODY })
    const host = api()
    await new WorkbenchManagedModels(source, host).refresh()
    const row = host.published[0]?.[0]
    expect(row?.connection).toBe('sealed-blob')
    // Nothing the browser holds carries a sealed field in the clear. Matched
    // as whole keys: `max_output_tokens` legitimately contains "token".
    expect(Object.keys(row ?? {})).not.toContain('endpoint')
    expect(Object.keys(row ?? {})).not.toContain('token')
    expect(Object.keys(row ?? {})).not.toContain('api')
  })

  it('shows no figure for a route usage did not publish, rather than a zero', async () => {
    const source = access({ '/v1/model-list': LIST_BODY, '/v1/model-usage': { success: true, data: { models: [] } } })
    const service = new WorkbenchManagedModels(source, api())
    await service.refresh()
    expect(service.entries()[0]).not.toHaveProperty('usage')
  })

  it('still publishes when the usage read fails, because nothing gates on usage', async () => {
    const source = access({ '/v1/model-list': LIST_BODY })
    const host = api()
    const service = new WorkbenchManagedModels(source, host)
    await expect(service.refresh()).resolves.toEqual([VIEW])
    expect(host.published).toHaveLength(1)
    expect(service.entries()[0]).not.toHaveProperty('usage')
  })

  it('aborts without publishing when the model list fails, so no route is revoked', async () => {
    const host = api()
    const service = new WorkbenchManagedModels(access({}), host)
    await expect(service.refresh()).rejects.toThrow(/no fixture for \/v1\/model-list/)
    expect(host.published).toHaveLength(0)
  })

  it('throws when the host refuses the route set, naming the registry reason', async () => {
    const source = access({ '/v1/model-list': LIST_BODY, '/v1/model-usage': USAGE_BODY })
    const refused = {
      rpcId: 'r',
      result: { ok: false as const, error: { code: 'models-rejected' as const, message: 'route "x" context_window must be a positive integer', details: {} } },
    }
    const service = new WorkbenchManagedModels(source, api(refused as never))
    await expect(service.refresh()).rejects.toThrow(/context_window must be a positive integer/)
  })

  it('reports a non-JSON body with its status rather than a parse error', async () => {
    const service = new WorkbenchManagedModels({
      requestProtected: () => Promise.resolve(new Response('<html>502</html>', { status: 502 })),
    }, api())
    await expect(service.refresh()).rejects.toThrow(/answered HTTP 502 with a non-JSON body/)
  })
})

describe('WorkbenchManagedModels.signOut', () => {
  it('publishes an empty set so the next user inherits no route', async () => {
    const source = access({ '/v1/model-list': LIST_BODY, '/v1/model-usage': USAGE_BODY })
    const host = api({ rpcId: 'r', result: { ok: true as const, value: { models: [] } } } as never)
    const service = new WorkbenchManagedModels(source, host)
    await service.refresh()
    await service.signOut()
    expect(host.published.at(-1)).toEqual([])
    expect(service.entries()).toEqual([])
  })
})

describe('paths', () => {
  it('asks only root-relative paths, so the access root and its escape guard apply', async () => {
    const source = access({ '/v1/model-list': LIST_BODY, '/v1/model-usage': USAGE_BODY })
    const spy = vi.spyOn(source, 'requestProtected')
    await new WorkbenchManagedModels(source, api()).refresh()
    for (const [path] of spy.mock.calls) expect(path).toMatch(/^\/v1\//)
  })
})
