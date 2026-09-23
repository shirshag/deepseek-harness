import { describe, expect, it, vi } from 'vitest'
import { Context } from '@gyaani/cordis'
import AdminApiWorkbenchIdentity, {
  DEFAULT_CACHE_TTL_MS, DEFAULT_MAX_CACHE_ENTRIES, DEFAULT_NEGATIVE_CACHE_TTL_MS,
  DEFAULT_REQUEST_TIMEOUT_MS, EFFECTIVE_ACCESS_PATH, resolveSpec, validateApiRoot,
} from '@gyaani/dsh-workbench-identity-admin-api'
import type { Config, WorkbenchIdentityPlatform } from '@gyaani/dsh-workbench-identity-admin-api'

const ROOT = 'https://staging.example.com/api/gyaani'

function body(orgs: unknown[] = [{ org_id: 'org-1', membership_type: 'primary' }]): unknown {
  return {
    success: true,
    data: {
      user_id: 'user-1',
      client_id: 'client-1',
      orgs,
      roles: [],
      modules: [],
      permissions: ['kb.read'],
    },
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

interface Harness {
  identity: AdminApiWorkbenchIdentity
  fetch: ReturnType<typeof vi.fn>
  requests: Request[]
  clock: { value: number }
  dispose: () => void
}

async function harness(
  respond: (request: Request) => Promise<Response> | Response = () => jsonResponse(body()),
  config: Partial<Config> = {},
): Promise<Harness> {
  const requests: Request[] = []
  const clock = { value: 1_000 }
  const fetch = vi.fn(async (request: Request) => {
    requests.push(request)
    return await respond(request)
  })
  const platform: WorkbenchIdentityPlatform = { now: () => clock.value, fetch }
  const ctx = new Context()
  // The provider takes its platform seam as a third constructor argument,
  // which a plugin row cannot supply, so tests bind it through a subclass.
  class BoundIdentity extends AdminApiWorkbenchIdentity {
    constructor(scope: Context, bound: Config) {
      super(scope, bound, platform)
    }
  }
  const fiber = await ctx.plugin(BoundIdentity, { apiRoot: ROOT, ...config }).await()
  return {
    identity: ctx.get('workbenchIdentity') as AdminApiWorkbenchIdentity,
    fetch,
    requests,
    clock,
    dispose: () => { void fiber.dispose() },
  }
}

describe('validateApiRoot', () => {
  it('normalizes a valid root by dropping a trailing slash', () => {
    expect(validateApiRoot('https://example.com/api/')).toBe('https://example.com/api')
  })

  it('refuses a value that is not a URL', () => {
    expect(() => validateApiRoot('not a url')).toThrow(/must be an absolute URL/)
  })

  it('refuses a non-http protocol', () => {
    expect(() => validateApiRoot('ftp://example.com')).toThrow(/must use http or https/)
  })

  it('refuses a root carrying userinfo', () => {
    // A root with credentials would put them in every verification request and
    // in any diagnostic echoing the URL.
    expect(() => validateApiRoot('https://user:pass@example.com/api')).toThrow(/must not carry userinfo/)
  })

  it.each([
    ['query', 'https://example.com/api?x=1'],
    ['fragment', 'https://example.com/api#frag'],
  ])('refuses a root carrying a %s', (_label, value) => {
    expect(() => validateApiRoot(value)).toThrow(/must not carry a query or fragment/)
  })
})

describe('resolveSpec', () => {
  it('applies every documented default', () => {
    expect(resolveSpec({ apiRoot: ROOT })).toEqual({
      apiRoot: ROOT,
      cacheTtlMs: DEFAULT_CACHE_TTL_MS,
      negativeCacheTtlMs: DEFAULT_NEGATIVE_CACHE_TTL_MS,
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      maxCacheEntries: DEFAULT_MAX_CACHE_ENTRIES,
    })
  })

  it('keeps explicit values', () => {
    const spec = resolveSpec({
      apiRoot: ROOT,
      cacheTtlMs: 1,
      negativeCacheTtlMs: 2,
      requestTimeoutMs: 3,
      maxCacheEntries: 4,
    })
    expect(spec).toMatchObject({ cacheTtlMs: 1, negativeCacheTtlMs: 2, requestTimeoutMs: 3, maxCacheEntries: 4 })
  })
})

describe('verification', () => {
  it('presents the bearer once and resolves the primary organization', async () => {
    const h = await harness()
    const result = await h.identity.verify({ bearer: 'token-1' })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.principal).toMatchObject({
        clientId: 'client-1',
        organizationId: 'org-1',
        userId: 'user-1',
        verifiedUntil: 1_000 + DEFAULT_CACHE_TTL_MS,
      })
      expect(result.principal.permissions.has('kb.read')).toBe(true)
    }
    const request = h.requests[0]
    expect(request?.url).toBe(`${ROOT}${EFFECTIVE_ACCESS_PATH}`)
    expect(request?.headers.get('authorization')).toBe('Bearer token-1')
    h.dispose()
  })

  it('refuses an empty credential without calling the server', async () => {
    const h = await harness()
    expect(await h.identity.verify({ bearer: '' }))
      .toEqual({ ok: false, failure: { kind: 'unauthenticated', reason: 'missing' } })
    expect(h.fetch).not.toHaveBeenCalled()
    h.dispose()
  })

  it.each([401, 403])('maps HTTP %i onto a rejected credential', async (status) => {
    const h = await harness(() => jsonResponse({ success: false }, status))
    expect(await h.identity.verify({ bearer: 'token-1' }))
      .toEqual({ ok: false, failure: { kind: 'unauthenticated', reason: 'rejected' } })
    h.dispose()
  })

  it('maps a 5xx onto unavailable so the caller retries rather than signing out', async () => {
    const h = await harness(() => jsonResponse({}, 503))
    const result = await h.identity.verify({ bearer: 'token-1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.failure).toEqual({ kind: 'unavailable', detail: 'effective access responded HTTP 503' })
    h.dispose()
  })

  it('maps a transport failure onto unavailable', async () => {
    const h = await harness(() => { throw new Error('socket closed') })
    const result = await h.identity.verify({ bearer: 'token-1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.failure).toEqual({ kind: 'unavailable', detail: 'socket closed' })
    h.dispose()
  })

  it('maps an abort onto a timeout', async () => {
    const h = await harness(() => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    })
    const result = await h.identity.verify({ bearer: 'token-1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.failure).toEqual({ kind: 'unavailable', detail: 'effective access timed out' })
    h.dispose()
  })

  it('aborts a round trip that outlives the configured deadline', async () => {
    const h = await harness(request => new Promise<Response>((_resolve, reject) => {
      request.signal.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      }, { once: true })
    }), { requestTimeoutMs: 100 })
    const result = await h.identity.verify({ bearer: 'token-1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.failure).toEqual({ kind: 'unavailable', detail: 'effective access timed out' })
    h.dispose()
  })

  it('describes a non-Error transport failure', async () => {
    const h = await harness(() => { throw 'plain string failure' })
    const result = await h.identity.verify({ bearer: 'token-1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.failure).toEqual({ kind: 'unavailable', detail: 'plain string failure' })
    h.dispose()
  })

  it('treats a malformed envelope as unavailable, not as evidence about the caller', async () => {
    const h = await harness(() => jsonResponse({ success: true, data: { user_id: '' } }))
    const result = await h.identity.verify({ bearer: 'token-1' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.failure.kind).toBe('unavailable')
    h.dispose()
  })

  it('refuses a credential carrying no membership', async () => {
    const h = await harness(() => jsonResponse(body([])))
    expect(await h.identity.verify({ bearer: 'token-1' }))
      .toEqual({ ok: false, failure: { kind: 'unauthenticated', reason: 'no-organization' } })
    h.dispose()
  })

  it('honours a declared organization the caller belongs to', async () => {
    const h = await harness(() => jsonResponse(body([
      { org_id: 'org-1', membership_type: 'primary' },
      { org_id: 'org-2', membership_type: 'member' },
    ])))
    const result = await h.identity.verify({ bearer: 'token-1', declaredOrganizationId: 'org-2' })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.principal.organizationId).toBe('org-2')
    h.dispose()
  })

  it('refuses a declared organization outside the membership without naming the real ones', async () => {
    const h = await harness()
    const result = await h.identity.verify({ bearer: 'token-1', declaredOrganizationId: 'org-other' })
    expect(result).toEqual({ ok: false, failure: { kind: 'unauthenticated', reason: 'rejected' } })
    expect(JSON.stringify(result)).not.toContain('org-1')
    h.dispose()
  })
})

describe('caching', () => {
  it('serves a repeat verification from cache', async () => {
    const h = await harness()
    await h.identity.verify({ bearer: 'token-1' })
    await h.identity.verify({ bearer: 'token-1' })
    expect(h.fetch).toHaveBeenCalledTimes(1)
    h.dispose()
  })

  it('re-verifies once the positive bound has passed', async () => {
    const h = await harness(undefined, { cacheTtlMs: 1_000 })
    await h.identity.verify({ bearer: 'token-1' })
    h.clock.value += 1_001
    await h.identity.verify({ bearer: 'token-1' })
    expect(h.fetch).toHaveBeenCalledTimes(2)
    h.dispose()
  })

  it('keys separately per declared organization', async () => {
    const h = await harness(() => jsonResponse(body([
      { org_id: 'org-1', membership_type: 'primary' },
      { org_id: 'org-2', membership_type: 'member' },
    ])))
    await h.identity.verify({ bearer: 'token-1', declaredOrganizationId: 'org-1' })
    await h.identity.verify({ bearer: 'token-1', declaredOrganizationId: 'org-2' })
    expect(h.fetch).toHaveBeenCalledTimes(2)
    h.dispose()
  })

  it('caches a refusal for the negative bound only', async () => {
    const h = await harness(() => jsonResponse({}, 401), { negativeCacheTtlMs: 500 })
    await h.identity.verify({ bearer: 'token-1' })
    await h.identity.verify({ bearer: 'token-1' })
    expect(h.fetch).toHaveBeenCalledTimes(1)
    h.clock.value += 501
    await h.identity.verify({ bearer: 'token-1' })
    expect(h.fetch).toHaveBeenCalledTimes(2)
    h.dispose()
  })

  it('never caches unavailable, so one outage cannot pin a caller', async () => {
    const h = await harness(() => jsonResponse({}, 503))
    await h.identity.verify({ bearer: 'token-1' })
    await h.identity.verify({ bearer: 'token-1' })
    expect(h.fetch).toHaveBeenCalledTimes(2)
    h.dispose()
  })

  it('de-duplicates concurrent verifications of one credential into a single round trip', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = await harness(async () => {
      await gate
      return jsonResponse(body())
    })
    const all = Promise.all([
      h.identity.verify({ bearer: 'token-1' }),
      h.identity.verify({ bearer: 'token-1' }),
      h.identity.verify({ bearer: 'token-1' }),
    ])
    release?.()
    const results = await all
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(results.every(result => result.ok)).toBe(true)
    h.dispose()
  })

  it('evicts least-recently-used entries beyond the configured bound', async () => {
    const h = await harness(undefined, { maxCacheEntries: 2 })
    await h.identity.verify({ bearer: 'a' })
    await h.identity.verify({ bearer: 'b' })
    await h.identity.verify({ bearer: 'a' }) // cached; makes 'b' the oldest
    await h.identity.verify({ bearer: 'c' }) // evicts 'b'
    expect(h.fetch).toHaveBeenCalledTimes(3)
    await h.identity.verify({ bearer: 'a' })
    expect(h.fetch).toHaveBeenCalledTimes(3)
    await h.identity.verify({ bearer: 'b' })
    expect(h.fetch).toHaveBeenCalledTimes(4)
    h.dispose()
  })

  it('retains no refusal when the negative bound is zero', async () => {
    // A zero positive bound is unreachable — the schema floors it at 1000 —
    // but a deployment may legitimately choose never to retain a refusal.
    const h = await harness(() => jsonResponse({}, 401), { negativeCacheTtlMs: 0 })
    await h.identity.verify({ bearer: 'token-1' })
    await h.identity.verify({ bearer: 'token-1' })
    expect(h.fetch).toHaveBeenCalledTimes(2)
    h.dispose()
  })

  it('forgets retained verifications at sign-out', async () => {
    const h = await harness()
    await h.identity.verify({ bearer: 'token-1' })
    h.identity.forget('token-1')
    await h.identity.verify({ bearer: 'token-1' })
    expect(h.fetch).toHaveBeenCalledTimes(2)
    h.dispose()
  })
})

describe('credential handling', () => {
  it('retains the bearer in no structure outliving the call', async () => {
    const h = await harness()
    await h.identity.verify({ bearer: 'super-secret-token' })
    // Walk the provider's own retained state: the cache keys are hashes and
    // the values are principals, so the raw token must appear nowhere.
    const seen = new Set<unknown>()
    const findToken = (value: unknown): boolean => {
      if (typeof value === 'string') return value.includes('super-secret-token')
      if (value === null || typeof value !== 'object' || seen.has(value)) return false
      seen.add(value)
      if (value instanceof Map) {
        return [...value.keys(), ...value.values()].some(findToken)
      }
      if (value instanceof Set) return [...value].some(findToken)
      return Object.values(value).some(findToken)
    }
    expect(findToken(h.identity)).toBe(false)
    h.dispose()
  })
})

describe('production defaults', () => {
  it('falls back to the ambient clock and fetch when no platform is supplied', async () => {
    const ctx = new Context()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(body()))
    const before = Date.now()
    try {
      const fiber = await ctx.plugin(AdminApiWorkbenchIdentity, { apiRoot: ROOT }).await()
      const result = await ctx.workbenchIdentity.verify({ bearer: 'token-1' })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(result.ok).toBe(true)
      // `verifiedUntil` proves the ambient clock was consulted, not a stub.
      if (result.ok) expect(result.principal.verifiedUntil).toBeGreaterThanOrEqual(before + DEFAULT_CACHE_TTL_MS)
      void fiber.dispose()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('lifecycle', () => {
  it('rejects a caller whose own signal is already aborted', async () => {
    const h = await harness()
    const controller = new AbortController()
    controller.abort(new Error('caller gone'))
    await expect(h.identity.verify({ bearer: 'token-1' }, controller.signal)).rejects.toThrow('caller gone')
    h.dispose()
  })

  it('abandons one caller without failing the others sharing the verification', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = await harness(async () => {
      await gate
      return jsonResponse(body())
    })
    const controller = new AbortController()
    const abandoned = h.identity.verify({ bearer: 'token-1' }, controller.signal)
    const patient = h.identity.verify({ bearer: 'token-1' })
    controller.abort(new Error('caller gone'))
    await expect(abandoned).rejects.toThrow('caller gone')
    release?.()
    expect((await patient).ok).toBe(true)
    expect(h.fetch).toHaveBeenCalledTimes(1)
    h.dispose()
  })

  it('completes normally for a caller whose signal never fires', async () => {
    const h = await harness()
    const controller = new AbortController()
    expect((await h.identity.verify({ bearer: 'token-1' }, controller.signal)).ok).toBe(true)
    h.dispose()
  })

  it('aborts in-flight verifications and drops retained state on disposal', async () => {
    let seenSignal: AbortSignal | undefined
    let release: (() => void) | undefined
    let entered: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { entered = resolve })
    const h = await harness(async (request) => {
      seenSignal = request.signal
      entered?.()
      await gate
      return jsonResponse(body())
    })
    const pending = h.identity.verify({ bearer: 'token-1' })
    await started
    h.dispose()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(seenSignal?.aborted).toBe(true)
    release?.()
    await pending
  })
})
