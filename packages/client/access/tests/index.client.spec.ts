// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@gyaani/cordis'
import { apply, inject, WORKBENCH_POLICIES } from '@gyaani/dsh-client-access/client'

afterEach(() => {
  history.replaceState(null, '', '/')
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('access client plugin', () => {
  it('provides a deterministic access fixture without issuing browser requests', async () => {
    history.replaceState(null, '', '/?access-fixture')
    const ctx = new Context()
    ctx.provide('workbenchConfig', {
      apiRoot: 'https://workbench.test/api/gyaani',
      mainAppUrl: 'https://workbench.test/gyaaniV2/',
      appBasePath: '/workbench/',
    })
    await ctx.plugin({ inject: [...inject], apply }).await()
    expect(ctx.workbenchAccess.getSnapshot().status).toBe('ready')
    expect(ctx.workbenchAccess.can(WORKBENCH_POLICIES.dashboard)).toBe(true)
    expect(ctx.workbenchAccess.can(WORKBENCH_POLICIES.knowledgeBase)).toBe(true)
  })

  it('starts the browser service from shell configuration outside fixture mode', async () => {
    localStorage.setItem('access_token', 'browser-token')
    localStorage.setItem('token_expires_at', String(Date.now() + 60_000))
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      success: true,
      data: {
        user_id: 'browser-user', client_id: 'browser-client', orgs: [], roles: [],
        modules: [{ module_code: 'knowledge_base' }], permissions: [WORKBENCH_POLICIES.dashboard.permission],
      },
    }), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    const ctx = new Context()
    ctx.provide('workbenchConfig', {
      apiRoot: 'https://workbench.test/api/gyaani',
      mainAppUrl: 'https://workbench.test/gyaaniV2/',
      appBasePath: '/workbench/',
    })
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    await vi.waitFor(() => { expect(ctx.workbenchAccess.getSnapshot().status).toBe('ready') })
    const request = (fetch.mock.calls as unknown as Array<[Request]>)[0]?.[0]
    expect(request?.headers.get('authorization')).toBe('Bearer browser-token')
    await fiber.dispose()
  })
})
