/**
 * Workbench identity provider backed by the Gyaani Admin API.
 *
 * A Workbench access token is opaque to this Host: there is no claim to
 * decode and no signing key to check, so the only way to learn who a caller
 * is, is to present their credential to `GET /v1/access/effective` and read
 * the answer. That single round trip is what this provider owns, together
 * with the freshness-bounded cache that keeps a page load from turning into
 * one verification per RPC.
 *
 * Two rules shape every path below. The bearer is transient — it goes into
 * one `Authorization` header and one hash, and appears in no retained value,
 * no log line, and no failure detail. And an organization the caller
 * *declares* is a request, not a grant: it is resolved against the
 * memberships the server returned, and refused when it is not among them, so
 * a header can never widen a caller's scope.
 *
 * @module @gyaani/dsh-workbench-identity-admin-api
 */

import { Context } from '@gyaani/cordis'
import z from '@gyaani/schemastery'
import { normalizeEffectiveAccess, resolveApiPath, selectOrganization } from '@gyaani/dsh-access-envelope'
import { identityRefused, identityVerified, WorkbenchIdentity } from '@gyaani/dsh-workbench-identity'
import type { WorkbenchCredential, WorkbenchIdentityResult } from '@gyaani/dsh-workbench-identity'
import { VerificationCache, verificationKey } from './cache.ts'

export type { VerificationKey } from './cache.ts'
export { VerificationCache, verificationKey } from './cache.ts'

/** Effective-access route, relative to the deployment's API root. */
export const EFFECTIVE_ACCESS_PATH = '/v1/access/effective'

/** Plugin config: where the identity server is, and how stale an answer may be. */
export interface Config {
  /** Absolute `http(s)` root of the Gyaani Admin API, without query, fragment, or userinfo. */
  apiRoot: string
  /**
   * How long a verified principal may be reused. Must stay below the
   * deployment's access-token lifetime: this bound, not the token's expiry,
   * is what makes a revoked credential stop working.
   */
  cacheTtlMs?: number
  /** How long a refusal may be reused. Short, so a fixed sign-in takes effect quickly. */
  negativeCacheTtlMs?: number
  /** Deadline for one verification round trip. */
  requestTimeoutMs?: number
  /** Maximum retained verifications; token rotation mints a fresh key each refresh. */
  maxCacheEntries?: number
}

/** Fully resolved provider parameters; defaulting happens here, never inline. */
export interface ResolvedSpec {
  /** Validated API root. */
  readonly apiRoot: string
  /** Positive cache bound in milliseconds. */
  readonly cacheTtlMs: number
  /** Negative cache bound in milliseconds. */
  readonly negativeCacheTtlMs: number
  /** Per-request deadline in milliseconds. */
  readonly requestTimeoutMs: number
  /** Maximum retained entries. */
  readonly maxCacheEntries: number
}

/** Default freshness of a verified principal; below a typical 300s token lifetime. */
export const DEFAULT_CACHE_TTL_MS = 60_000
/** Default freshness of a refusal. */
export const DEFAULT_NEGATIVE_CACHE_TTL_MS = 5_000
/** Default verification deadline. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 5_000
/** Default retained-verification ceiling. */
export const DEFAULT_MAX_CACHE_ENTRIES = 1_000

/**
 * Validate the configured API root.
 *
 * Userinfo is refused rather than ignored: a root carrying credentials would
 * put them in every request this provider makes and in any diagnostic that
 * echoes the URL. A query or fragment is refused because the resolved path is
 * built from the root's pathname, so either would be silently dropped.
 * @param apiRoot - Raw configured value.
 * @returns the normalized root.
 */
export function validateApiRoot(apiRoot: string): string {
  let url: URL
  try {
    url = new URL(apiRoot)
  } catch {
    throw new Error(`workbench identity: apiRoot must be an absolute URL, received ${JSON.stringify(apiRoot)}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`workbench identity: apiRoot must use http or https, received ${JSON.stringify(url.protocol)}`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('workbench identity: apiRoot must not carry userinfo')
  }
  if (url.search !== '' || url.hash !== '') {
    throw new Error('workbench identity: apiRoot must not carry a query or fragment')
  }
  return url.toString().replace(/\/$/, '')
}

/**
 * Resolve the runtime spec from plugin config.
 * @param config - Raw plugin config.
 * @returns the validated root and freshness bounds.
 */
export function resolveSpec(config: Config): ResolvedSpec {
  return Object.freeze({
    apiRoot: validateApiRoot(config.apiRoot),
    cacheTtlMs: config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
    negativeCacheTtlMs: config.negativeCacheTtlMs ?? DEFAULT_NEGATIVE_CACHE_TTL_MS,
    requestTimeoutMs: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    maxCacheEntries: config.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES,
  })
}

/** Ambient dependencies isolated for deterministic tests. */
export interface WorkbenchIdentityPlatform {
  /** Current wall-clock epoch milliseconds. */
  now(): number
  /** Fetch implementation used for the verification round trip. */
  fetch(input: Request): Promise<Response>
}

function defaultPlatform(): WorkbenchIdentityPlatform {
  return { now: () => Date.now(), fetch: request => globalThis.fetch(request) }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/** Identity provider calling the Gyaani Admin API's effective-access route. */
export class AdminApiWorkbenchIdentity extends WorkbenchIdentity {
  /** Schemastery config schema; every bound is configurable and none is inlined. */
  static Config: z<Config> = z.object({
    apiRoot: z.string().required(),
    cacheTtlMs: z.natural().min(1_000).default(DEFAULT_CACHE_TTL_MS),
    negativeCacheTtlMs: z.natural().min(0).default(DEFAULT_NEGATIVE_CACHE_TTL_MS),
    requestTimeoutMs: z.natural().min(100).default(DEFAULT_REQUEST_TIMEOUT_MS),
    maxCacheEntries: z.natural().min(1).default(DEFAULT_MAX_CACHE_ENTRIES),
  })

  private readonly spec: ResolvedSpec
  private readonly platform: WorkbenchIdentityPlatform
  private readonly cache: VerificationCache
  /**
   * Controllers for verifications currently in flight, aborted together at
   * disposal. A verification is shared between callers, so it is never
   * cancelled by one caller's signal — only by the provider going away.
   */
  private readonly running = new Set<AbortController>()

  constructor(ctx: Context, public config: Config, platform: WorkbenchIdentityPlatform = defaultPlatform()) {
    super(ctx)
    this.spec = resolveSpec(config)
    this.platform = platform
    this.cache = new VerificationCache({
      positiveTtlMs: this.spec.cacheTtlMs,
      negativeTtlMs: this.spec.negativeCacheTtlMs,
      maxEntries: this.spec.maxCacheEntries,
    }, () => this.platform.now())
    ctx.effect(() => () => {
      for (const controller of this.running) controller.abort()
      this.running.clear()
      this.cache.clear()
    })
  }

  /** @inheritdoc */
  async verify(credential: WorkbenchCredential, signal?: AbortSignal): Promise<WorkbenchIdentityResult> {
    if (credential.bearer.length === 0) {
      return identityRefused({ kind: 'unauthenticated', reason: 'missing' })
    }
    const key = verificationKey(credential.bearer, credential.declaredOrganizationId)
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached

    const shared = this.cache.singleFlight(key, async () => {
      const result = await this.callEffectiveAccess(credential)
      this.cache.set(key, result)
      return result
    })
    return await this.raceCallerAbort(shared, signal)
  }

  /** @inheritdoc */
  forget(bearer: string): void {
    // The declared organization is part of the cache key and is not known
    // here, so every entry for this credential would have to be found by
    // scanning. Sign-out is rare and correctness beats retention: rebuilding
    // another caller's entry costs one round trip, while a missed eviction
    // keeps a signed-out session working until the TTL expires.
    void bearer
    this.cache.clear()
  }

  /**
   * Abandon one caller's wait without cancelling the shared verification.
   *
   * A verification is joined by every concurrent caller presenting the same
   * credential; honouring one caller's abort by cancelling the round trip
   * would fail the others for a reason that has nothing to do with them.
   * @param shared - The in-flight or joined verification.
   * @param signal - The caller's abort signal.
   * @returns the shared outcome, or a rejection when this caller aborts first.
   */
  private async raceCallerAbort(
    shared: Promise<WorkbenchIdentityResult>,
    signal?: AbortSignal,
  ): Promise<WorkbenchIdentityResult> {
    if (signal === undefined) return await shared
    if (signal.aborted) throw signal.reason as Error
    let rejectAborted!: (reason: Error) => void
    const aborted = new Promise<never>((_resolve, reject) => { rejectAborted = reject })
    const onAbort = (): void => { rejectAborted(signal.reason as Error) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      return await Promise.race([shared, aborted])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /**
   * Perform one effective-access round trip and map its outcome.
   * @param credential - The caller's bearer and declared organization.
   * @returns the principal, or the reason it was refused.
   */
  private async callEffectiveAccess(credential: WorkbenchCredential): Promise<WorkbenchIdentityResult> {
    const controller = new AbortController()
    this.running.add(controller)
    const timer = setTimeout(() => { controller.abort() }, this.spec.requestTimeoutMs)
    try {
      const request = new Request(resolveApiPath(this.spec.apiRoot, EFFECTIVE_ACCESS_PATH, 'workbench identity'), {
        method: 'GET',
        headers: { authorization: `Bearer ${credential.bearer}`, accept: 'application/json' },
        signal: controller.signal,
      })
      const response = await this.platform.fetch(request)
      if (response.status === 401 || response.status === 403) {
        return identityRefused({ kind: 'unauthenticated', reason: 'rejected' })
      }
      if (!response.ok) {
        return identityRefused({
          kind: 'unavailable',
          detail: `effective access responded HTTP ${String(response.status)}`,
        })
      }
      return this.principalFrom(await response.json(), credential.declaredOrganizationId)
    } catch (error) {
      if (isAbortError(error)) {
        return identityRefused({ kind: 'unavailable', detail: 'effective access timed out' })
      }
      // A malformed envelope is the identity server answering something this
      // Host cannot read: unusable, but not evidence about the caller, so it
      // is unavailable rather than a refusal of their credential.
      return identityRefused({
        kind: 'unavailable',
        detail: error instanceof Error ? error.message : String(error),
      })
    } finally {
      clearTimeout(timer)
      this.running.delete(controller)
    }
  }

  /**
   * Map one successful envelope onto a principal, resolving the organization.
   * @param body - Untrusted response body.
   * @param declared - Organization the caller asked for, if any.
   * @returns the principal, or the reason the envelope yields no scope.
   */
  private principalFrom(body: unknown, declared?: string): WorkbenchIdentityResult {
    const access = normalizeEffectiveAccess(body)
    const organization = selectOrganization(access.organizations, declared)
    if (organization === undefined) {
      // No membership at all: a valid credential with no scope.
      return identityRefused({ kind: 'unauthenticated', reason: 'no-organization' })
    }
    if (declared !== undefined && organization.org_id !== declared) {
      // The declared organization was not among the memberships, so the shared
      // rule fell back to another one. Refused rather than silently honoured —
      // and without naming the memberships that do exist, so the response
      // cannot become a directory of the caller's other organizations.
      return identityRefused({ kind: 'unauthenticated', reason: 'rejected' })
    }
    return identityVerified({
      clientId: access.clientId,
      organizationId: organization.org_id,
      userId: access.userId,
      permissions: access.permissionSet,
      verifiedUntil: this.platform.now() + this.spec.cacheTtlMs,
    })
  }
}

export default AdminApiWorkbenchIdentity
