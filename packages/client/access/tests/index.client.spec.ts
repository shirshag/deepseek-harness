// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@gyaani/cordis'
import { apply, inject, WORKBENCH_POLICIES } from '@gyaani/dsh-client-access/client'

afterEach(() => {
  history.replaceState(null, '', '/')
  localStorage.clear()
  sessionStorage.clear()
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
    const unsubscribe = ctx.workbenchAccess.subscribe(() => {})
    unsubscribe()
    await ctx.workbenchAccess.retryEffectiveAccess()
    await expect(ctx.workbenchAccess.requestProtected('/v1/test')).rejects.toThrow('access fixture does not issue protected requests')
    expect(ctx.workbenchAccess.can(WORKBENCH_POLICIES.dashboard)).toBe(true)
    expect(ctx.workbenchAccess.can(WORKBENCH_POLICIES.knowledgeBase)).toBe(true)
    // Signing out of a fixture leaves it signed in: no server backs it, so
    // there is no session to end and nowhere to send the browser.
    ctx.workbenchAccess.signOut()
    expect(ctx.workbenchAccess.getSnapshot().status).toBe('ready')
    // No server issued this session, so there is no bearer any Host could
    // verify — and the fixture wire never reaches one to present it to.
    expect(await ctx.workbenchAccess.callerBearer()).toBeUndefined()
    expect(ctx.workbenchAccess.activeOrgId()).toBeUndefined()
    await expect(ctx.workbenchAccess.whenSettled()).resolves.toBeUndefined()
  })

  it('installs a denying service at the login route so injecting entries still activate', async () => {
    history.replaceState(null, '', '/workbench/login')
    vi.stubGlobal('fetch', vi.fn())
    const ctx = new Context()
    ctx.provide('workbenchConfig', {
      apiRoot: 'https://workbench.test/api/gyaani',
      mainAppUrl: 'https://workbench.test/gyaaniV2/',
      appBasePath: '/workbench/',
    })
    await ctx.plugin({ inject: [...inject], apply }).await()
    expect(ctx.workbenchAccess.getSnapshot().status).toBe('unauthorized')
    expect(ctx.workbenchAccess.can(WORKBENCH_POLICIES.dashboard)).toBe(false)
    expect(ctx.workbenchAccess.can(WORKBENCH_POLICIES.knowledgeBase)).toBe(false)
    await expect(ctx.workbenchAccess.requestProtected('/v1/test'))
      .rejects.toThrow('the login route issues no protected requests')
    await ctx.workbenchAccess.retryEffectiveAccess()
    ctx.workbenchAccess.subscribe(() => {})()
    // The login form is already the current route, so signing out is a no-op
    // rather than a second redirect to where the browser already is.
    ctx.workbenchAccess.signOut()
    expect(ctx.workbenchAccess.getSnapshot().status).toBe('unauthorized')
    // Settled, and settled as having no session: the wire gate reads this and
    // leaves the login form alone instead of reconnect-looping behind it.
    await expect(ctx.workbenchAccess.whenSettled()).resolves.toBeUndefined()
    expect(await ctx.workbenchAccess.callerBearer()).toBeUndefined()
    expect(ctx.workbenchAccess.activeOrgId()).toBeUndefined()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('starts the browser service from shell configuration outside fixture mode', async () => {
    localStorage.setItem('access_token', 'browser-token')
    localStorage.setItem('refresh_token', 'refresh-token')
    localStorage.setItem('token_expires_at', String(Date.now()))
    const fetch = vi.fn(async (request: Request) => new Response(JSON.stringify(new URL(request.url).pathname.endsWith('/v1/auth/refresh') ? {
      success: true,
      data: { access_token: 'refreshed-token', token_expires_at: Date.now() + 60_000 },
    } : {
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
    const request = (fetch.mock.calls as unknown as Array<[Request]>).map(([request]) => request)
      .find(request => new URL(request.url).pathname.endsWith('/v1/access/effective'))
    expect(request?.headers.get('authorization')).toBe('Bearer refreshed-token')
    await fiber.dispose()
  })
})
