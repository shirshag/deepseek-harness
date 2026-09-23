import { describe, expect, it, vi } from 'vitest'
import {
  WorkbenchAccess, normalizeEffectiveAccess, resolveApiPath,
  type WorkbenchAccessPlatform,
} from '../src/client/service.ts'
import { WORKBENCH_POLICIES, canAccess, type EffectiveAccessSnapshot } from '../src/client/types.ts'

const CONFIG = {
  apiRoot: 'https://staging.example.test/api/gyaani',
  mainAppUrl: 'https://staging.example.test/gyaaniV2/',
  appBasePath: '/workbench/',
}
const NOW = 2_000_000_000_000

function effective(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    success: true,
    message: 'ok',
    data: {
      user_id: 'user-1',
      client_id: 'client-1',
      orgs: [],
      roles: [],
      modules: [{ module_code: 'knowledge_base' }],
      permissions: [
        WORKBENCH_POLICIES.dashboard.permission,
        WORKBENCH_POLICIES.knowledgeBase.permission,
      ],
      ...overrides,
    },
  }
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  readonly values = new Map<string, string>()
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

interface FakeBroadcast {
  messages: unknown[]
  onmessage: ((event: MessageEvent<unknown>) => void) | null
  postMessage(value: unknown): void
  close(): void
}

function harness(fetcher: (request: Request) => Promise<Response>) {
  const storage = new MemoryStorage()
  const events: string[] = []
  const redirects: string[] = []
  const storageListeners = new Set<(event: Pick<StorageEvent, 'key' | 'newValue'>) => void>()
  const channel: FakeBroadcast = {
    messages: [],
    onmessage: null,
    postMessage(value) { this.messages.push(value) },
    close: vi.fn(),
  }
  const platform: WorkbenchAccessPlatform = {
    now: () => NOW,
    fetch: fetcher,
    storage,
    redirect: (url) => { redirects.push(url) },
    dispatch: (name) => { events.push(name) },
    onStorage: (listener) => {
      storageListeners.add(listener)
      return () => { storageListeners.delete(listener) }
    },
    openBroadcast: (name) => {
      expect(name).toBe('auth_channel')
      return channel as never
    },
  }
  const service = new WorkbenchAccess(CONFIG, platform)
  return { service, storage, events, redirects, channel, storageListeners }
}

function seed(storage: MemoryStorage, values: { access?: string; refresh?: string; expiry?: string }): void {
  if (values.access !== undefined) storage.setItem('access_token', values.access)
  if (values.refresh !== undefined) storage.setItem('refresh_token', values.refresh)
  if (values.expiry !== undefined) storage.setItem('token_expires_at', values.expiry)
}

describe('API path and effective-access normalization', () => {
  it('composes paths beneath the normalized API root and rejects unsafe paths', () => {
    expect(resolveApiPath(`${CONFIG.apiRoot}/`, '/v1/access/effective').toString())
      .toBe('https://staging.example.test/api/gyaani/v1/access/effective')
    expect(resolveApiPath(`${CONFIG.apiRoot}/v1`, '/v1/access/effective').toString())
      .toBe('https://staging.example.test/api/gyaani/v1/access/effective')
    for (const path of ['v1/access/effective', '//evil.test/x', '/../../x', '/v1\\x']) {
      expect(() => resolveApiPath(CONFIG.apiRoot, path)).toThrow()
    }
  })

  it('accepts only success:true with complete data and indexes policy fields', () => {
    const access = normalizeEffectiveAccess(effective())
    expect(access.userId).toBe('user-1')
    expect(access.modulesByCode.knowledge_base?.module_code).toBe('knowledge_base')
    expect(access.permissionSet.has(WORKBENCH_POLICIES.dashboard.permission)).toBe(true)
    for (const value of [
      { success: false, data: effective().data },
      { success: true },
      { success: true, data: { ...(effective().data as object), orgs: undefined } },
    ]) expect(() => normalizeEffectiveAccess(value)).toThrow()
  })

  it('normalizes role records to role codes while retaining role strings', () => {
    expect(normalizeEffectiveAccess(effective({ roles: [{ role_code: 'client_admin', role_name: 'Client Admin', org_id: null }] })).roles)
      .toEqual(['client_admin'])
    expect(normalizeEffectiveAccess(effective({ roles: ['support'] })).roles).toEqual(['support'])
  })

  it('rejects a role record without a role code', () => {
    expect(() => normalizeEffectiveAccess(effective({ roles: [{ role_name: 'Client Admin' }] }))).toThrow(
      'effective access: data.roles[0].role_code must be a non-empty string',
    )
  })

  it('requires both module and permission and never interprets roles as grants', () => {
    const base = normalizeEffectiveAccess(effective())
    const snapshot = (modules: boolean, permission: boolean, roles: readonly string[] = []): EffectiveAccessSnapshot => ({
      ...base,
      roles,
      modulesByCode: modules ? base.modulesByCode : {},
      permissionSet: new Set(permission ? [WORKBENCH_POLICIES.dashboard.permission] : []),
    })
    expect(canAccess(snapshot(true, true), WORKBENCH_POLICIES.dashboard)).toBe(true)
    expect(canAccess(snapshot(true, false), WORKBENCH_POLICIES.dashboard)).toBe(false)
    expect(canAccess(snapshot(false, true), WORKBENCH_POLICIES.dashboard)).toBe(false)
    expect(canAccess(snapshot(false, false, ['platform_super_admin']), WORKBENCH_POLICIES.dashboard)).toBe(false)
  })
})

describe('storage bootstrap and effective access', () => {
  it.each([
    ['valid', { access: 'access-old', refresh: 'refresh-old', expiry: String(NOW + 60_000) }, 0],
    ['near expiry', { access: 'access-old', refresh: 'refresh-old', expiry: String(NOW + 30_000) }, 1],
    ['expired', { access: 'access-old', refresh: 'refresh-old', expiry: String(NOW - 1) }, 1],
    ['refresh only', { refresh: 'refresh-old' }, 1],
    ['malformed expiry', { access: 'access-old', refresh: 'refresh-old', expiry: 'tomorrow' }, 1],
  ])('boots a %s session', async (_name, tokens, expectedRefreshes) => {
    let refreshes = 0
    const requests: Request[] = []
    const b = harness(async (request) => {
      requests.push(request)
      if (new URL(request.url).pathname.endsWith('/v1/auth/refresh')) {
        refreshes++
        return json({ success: true, data: { access_token: 'access-new', token_expires_at: NOW + 90_000 } })
      }
      return json(effective())
    })
    seed(b.storage, tokens)
    await b.service.retryEffectiveAccess()
    expect(b.service.getSnapshot().status).toBe('ready')
    expect(refreshes).toBe(expectedRefreshes)
    const effectiveRequest = requests.at(-1)!
    expect(effectiveRequest.headers.get('authorization')).toBe(`Bearer ${expectedRefreshes === 0 ? 'access-old' : 'access-new'}`)
  })

  it('redirects an absent or unrecoverable expired session without issuing a protected call', async () => {
    for (const tokens of [{}, { access: 'expired', expiry: String(NOW - 1) }]) {
      const fetcher = vi.fn(async () => json(effective()))
      const b = harness(fetcher)
      seed(b.storage, tokens)
      await b.service.retryEffectiveAccess()
      expect(b.service.getSnapshot().status).toBe('unauthorized')
      expect(fetcher).not.toHaveBeenCalled()
      expect(b.redirects).toEqual(['/workbench/login'])
    }
  })

  it('keeps tokens for retryable effective-access failures', async () => {
    for (const response of [json({ success: false, message: 'denied' }), json({ success: true }), json({}, 503)]) {
      const b = harness(async () => response.clone())
      seed(b.storage, { access: 'access-old', expiry: String(NOW + 60_000) })
      await b.service.retryEffectiveAccess()
      expect(b.service.getSnapshot().status).toBe('retryable-error')
      expect(b.storage.getItem('access_token')).toBe('access-old')
      expect(b.redirects).toEqual([])
    }
  })

  it('selects a valid persisted organization, then primary, then first, while empty memberships remain valid', async () => {
    const organizations = [
      { org_id: 'org-first', membership_type: 'member' },
      { org_id: 'org-primary', membership_type: 'primary' },
    ]
    for (const [prior, expected] of [['org-first', 'org-first'], ['stale', 'org-primary'], [undefined, 'org-primary']] as const) {
      const b = harness(async () => json(effective({ orgs: organizations })))
      seed(b.storage, { access: 'access', expiry: String(NOW + 60_000) })
      if (prior !== undefined) b.storage.setItem('workbench_active_org_id', prior)
      await b.service.retryEffectiveAccess()
      const state = b.service.getSnapshot()
      expect(state.status === 'ready' ? state.access.activeOrganization?.org_id : undefined).toBe(expected)
    }
    const empty = harness(async () => json(effective()))
    seed(empty.storage, { access: 'access', expiry: String(NOW + 60_000) })
    await empty.service.retryEffectiveAccess()
    const state = empty.service.getSnapshot()
    expect(state.status === 'ready' ? state.access.activeOrganization : 'not ready').toBeUndefined()
  })
})

describe('protected requests and refresh', () => {
  it('attaches only the current bearer token and never copies cookie or token data into the URL', async () => {
    const captured: Request[] = []
    const b = harness(async (request) => { captured.push(request); return new Response('ok') })
    seed(b.storage, { access: 'secret-access', expiry: String(NOW + 60_000) })
    await b.service.retryEffectiveAccess()
    captured.length = 0
    await b.service.requestProtected('/v1/items?view=compact', {
      headers: { authorization: 'Bearer copied', cookie: 'ext_name=incidental', 'x-safe': 'yes' },
    })
    const request = captured.at(-1)
    expect(request).toBeDefined()
    expect(request!.headers.get('authorization')).toBe('Bearer secret-access')
    expect(request!.headers.get('cookie')).toBeNull()
    expect(request!.headers.get('x-safe')).toBe('yes')
    expect(request!.url).toBe(`${CONFIG.apiRoot}/v1/items?view=compact`)
    expect(request!.url).not.toContain('secret-access')
  })

  it('collapses proactive refreshes and preserves or rotates the refresh token', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    let refreshes = 0
    let rotate = false
    const b = harness(async (request) => {
      if (new URL(request.url).pathname.endsWith('/v1/auth/refresh')) {
        refreshes++
        await blocked
        return json({ success: true, data: {
          access_token: 'access-new',
          ...(rotate ? { refresh_token: 'refresh-new' } : {}),
          token_expires_at: NOW + 90_000,
        } })
      }
      return new Response('ok')
    })
    seed(b.storage, { access: 'access-old', refresh: 'refresh-old', expiry: String(NOW) })
    const dispose = b.service.start()
    const first = b.service.requestProtected('/v1/a')
    const second = b.service.requestProtected('/v1/b')
    await vi.waitFor(() => { expect(refreshes).toBe(1) })
    release()
    await Promise.all([first, second])
    expect(b.storage.getItem('refresh_token')).toBe('refresh-old')
    expect(b.events).toEqual(['auth:token-refreshed'])
    expect(b.channel.messages).toEqual([{ type: 'tokens-updated' }])

    rotate = true
    b.storage.setItem('token_expires_at', String(NOW))
    await b.service.retryEffectiveAccess()
    expect(b.storage.getItem('refresh_token')).toBe('refresh-new')
    dispose()
  })

  it('queues simultaneous reactive 401 retries behind one refresh and retries each request once', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    let refreshes = 0
    const attempts = new Map<string, number>()
    const b = harness(async (request) => {
      const path = new URL(request.url).pathname
      if (path.endsWith('/v1/auth/refresh')) {
        refreshes++
        await blocked
        return json({ success: true, data: { access_token: 'access-new', token_expires_at: NOW + 90_000 } })
      }
      const count = (attempts.get(path) ?? 0) + 1
      attempts.set(path, count)
      if (path.endsWith('/v1/access/effective')) return json(effective())
      return request.headers.get('authorization') === 'Bearer access-old'
        ? new Response('', { status: 401 })
        : new Response('ok')
    })
    seed(b.storage, { access: 'access-old', refresh: 'refresh-old', expiry: String(NOW + 60_000) })
    await b.service.retryEffectiveAccess()
    const first = b.service.requestProtected('/v1/a')
    const second = b.service.requestProtected('/v1/b')
    await vi.waitFor(() => { expect(refreshes).toBe(1) })
    release()
    await expect(Promise.all([first, second])).resolves.toHaveLength(2)
    expect(attempts.get('/api/gyaani/v1/a')).toBe(2)
    expect(attempts.get('/api/gyaani/v1/b')).toBe(2)
  })

  it('clears and redirects after refresh failure or a second 401', async () => {
    for (const refreshResponse of [json({}, 500), json({ success: true, data: { access_token: 'new', token_expires_at: NOW + 60_000 } })]) {
      const b = harness(async (request) => {
        const path = new URL(request.url).pathname
        if (path.endsWith('/v1/access/effective')) return json(effective())
        return path.endsWith('/v1/auth/refresh') ? refreshResponse.clone() : new Response('', { status: 401 })
      })
      seed(b.storage, { access: 'old', refresh: 'refresh', expiry: String(NOW + 60_000) })
      await b.service.retryEffectiveAccess()
      await expect(b.service.requestProtected('/v1/protected')).rejects.toThrow()
      expect(b.service.getSnapshot().status).toBe('unauthorized')
      expect(b.storage.values.size).toBe(0)
      expect(b.events.at(-1)).toBe('auth:unauthorized')
      expect(b.redirects).toEqual(['/workbench/login'])
    }
  })

  it('signs out on request: clears storage, tells the other tabs, and returns to login', async () => {
    const b = harness(async () => json(effective()))
    seed(b.storage, { access: 'access', refresh: 'refresh', expiry: String(NOW + 60_000) })
    // start() is what opens the broadcast channel, so a service that was only
    // hydrated has no other tabs to tell; the sign-out path is only complete
    // on a started service.
    const dispose = b.service.start()
    await vi.waitFor(() => { expect(b.service.getSnapshot().status).toBe('ready') })

    b.service.signOut()

    expect(b.service.getSnapshot().status).toBe('unauthorized')
    expect(b.storage.values.size).toBe(0)
    expect(b.events.at(-1)).toBe('auth:unauthorized')
    expect(b.redirects).toEqual(['/workbench/login'])
    // The other tabs on this origin have to drop the same session; without the
    // broadcast they keep a token this one just revoked.
    expect(b.channel.messages).toEqual([{ type: 'tokens-removed' }])
    dispose()
  })

  it('signing out twice redirects once, because the second call has nothing to end', async () => {
    const b = harness(async () => json(effective()))
    seed(b.storage, { access: 'access', expiry: String(NOW + 60_000) })
    await b.service.retryEffectiveAccess()

    b.service.signOut()
    b.service.signOut()

    expect(b.redirects).toEqual(['/workbench/login'])
  })
})

describe('cross-tab synchronization', () => {
  it('rehydrates value-free token update messages and redirects immediately on removal', async () => {
    const authorizations: Array<string | null> = []
    const b = harness(async (request) => {
      authorizations.push(request.headers.get('authorization'))
      return json(effective())
    })
    seed(b.storage, { access: 'first', expiry: String(NOW + 60_000) })
    const dispose = b.service.start()
    await vi.waitFor(() => { expect(b.service.getSnapshot().status).toBe('ready') })
    b.storage.setItem('access_token', 'second')
    b.channel.onmessage?.({ data: { type: 'tokens-updated' } } as MessageEvent)
    await vi.waitFor(() => { expect(authorizations).toContain('Bearer second') })
    expect(b.channel.messages).toEqual([])
    b.storageListeners.values().next().value?.({ key: 'access_token', newValue: null })
    expect(b.service.getSnapshot().status).toBe('unauthorized')
    expect(b.redirects).toEqual(['/workbench/login'])
    dispose()
    expect(b.channel.close).toHaveBeenCalledOnce()
  })
})

describe('the wire caller identity', () => {
  it('serves the stored bearer without a round trip while it is fresh', async () => {
    const fetcher = vi.fn(async () => json(effective()))
    const b = harness(fetcher)
    seed(b.storage, { access: 'access-old', expiry: String(NOW + 60_000) })
    await b.service.retryEffectiveAccess()
    fetcher.mockClear()
    expect(await b.service.callerBearer()).toBe('access-old')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refreshes an expiring bearer before handing it to the wire', async () => {
    const b = harness(async (request) => {
      if (new URL(request.url).pathname.endsWith('/v1/auth/refresh')) {
        return json({ success: true, data: { access_token: 'access-new', token_expires_at: NOW + 90_000 } })
      }
      return json(effective())
    })
    seed(b.storage, { access: 'access-old', refresh: 'refresh-old', expiry: String(NOW - 1) })
    await b.service.retryEffectiveAccess()
    expect(await b.service.callerBearer()).toBe('access-new')
  })

  it.each([
    ['no session at all', {}],
    ['an expired bearer with nothing to refresh it', { access: 'access-old', expiry: String(NOW - 1) }],
  ])('reports %s by returning undefined, and does not navigate the page', async (_case, tokens) => {
    // The redirect is the point. `requestProtected` may navigate away because
    // a user is waiting on that call; the wire may not, because it runs on
    // every unary call and stream open — one of them redirecting would throw
    // the page away mid-prompt.
    const b = harness(async () => json(effective()))
    seed(b.storage, tokens)
    await b.service.retryEffectiveAccess()
    b.redirects.length = 0
    expect(await b.service.callerBearer()).toBeUndefined()
    expect(b.redirects).toEqual([])
  })

  it('still navigates on a protected call, which is the caller a user is waiting on', async () => {
    const b = harness(async () => json({}, 401))
    seed(b.storage, { access: 'access-old', refresh: 'refresh-old', expiry: String(NOW + 60_000) })
    await expect(b.service.requestProtected('/v1/protected')).rejects.toThrow()
    expect(b.redirects).toEqual(['/workbench/login'])
  })

  it('returns undefined when the refresh itself is refused, still without navigating', async () => {
    const b = harness(async (request) => {
      if (new URL(request.url).pathname.endsWith('/v1/auth/refresh')) return json({}, 401)
      return json(effective())
    })
    seed(b.storage, { access: 'access-old', refresh: 'refresh-old', expiry: String(NOW - 1) })
    await b.service.retryEffectiveAccess()
    b.redirects.length = 0
    expect(await b.service.callerBearer()).toBeUndefined()
    expect(b.redirects).toEqual([])
  })

  it('returns undefined rather than rejecting when a reload aborts the refresh underneath it', async () => {
    const b = harness(async (request) => {
      if (new URL(request.url).pathname.endsWith('/v1/auth/refresh')) {
        throw new DOMException('aborted', 'AbortError')
      }
      return json(effective())
    })
    seed(b.storage, { refresh: 'refresh-old' })
    await b.service.retryEffectiveAccess()
    await expect(b.service.callerBearer()).resolves.toBeUndefined()
  })

  it('declares the selected organization, and nothing before access is ready', async () => {
    const b = harness(async () => json(effective({ orgs: [{ org_id: 'org-1', membership_type: 'primary' }] })))
    seed(b.storage, { access: 'access-old', expiry: String(NOW + 60_000) })
    expect(b.service.activeOrgId()).toBeUndefined()
    await b.service.retryEffectiveAccess()
    expect(b.service.activeOrgId()).toBe('org-1')
  })

  it('declares nothing for a ready session holding no membership', async () => {
    const b = harness(async () => json(effective()))
    seed(b.storage, { access: 'access-old', expiry: String(NOW + 60_000) })
    await b.service.retryEffectiveAccess()
    expect(b.service.activeOrgId()).toBeUndefined()
  })

  it.each([
    ['a session it can load', { access: 'access-old', expiry: String(NOW + 60_000) }, 'ready'],
    ['no session at all', {}, 'unauthorized'],
  ])('settles for %s, in either direction', async (_case, tokens, expected) => {
    // The gate waits for an answer, not for a particular answer: a settled
    // signed-out tab must proceed and be refused once rather than wait forever.
    const b = harness(async () => json(effective()))
    seed(b.storage, tokens)
    const settled = b.service.whenSettled()
    const reload = b.service.retryEffectiveAccess()
    await settled
    expect(b.service.getSnapshot().status).toBe(expected)
    await reload
  })

  it('settles immediately when the answer is already known', async () => {
    const b = harness(async () => json(effective()))
    seed(b.storage, { access: 'access-old', expiry: String(NOW + 60_000) })
    await b.service.retryEffectiveAccess()
    await expect(b.service.whenSettled()).resolves.toBeUndefined()
  })
})
