/** Token lifecycle, protected fetch, effective-access normalization, and cross-tab synchronization. */

import type {
  AccessPolicy, EffectiveAccessSnapshot, EffectiveModule, OrganizationMembership,
  TokenSnapshot, WorkbenchAccessService, WorkbenchAccessState, WorkbenchClientId,
  WorkbenchConfig, WorkbenchOrgId, WorkbenchUserId,
} from './types.ts'
import { canAccess, WORKBENCH_POLICIES } from './types.ts'

const ACCESS_TOKEN_KEY = 'access_token'
const REFRESH_TOKEN_KEY = 'refresh_token'
const EXPIRES_AT_KEY = 'token_expires_at'
const ACTIVE_ORG_KEY = 'workbench_active_org_id'
const REFRESH_WINDOW_MS = 30_000
const AUTH_CHANNEL = 'auth_channel'

type AuthMessage = { type: 'tokens-updated' | 'tokens-removed' }

interface BroadcastPort {
  postMessage(message: AuthMessage): void
  close(): void
  onmessage: ((event: MessageEvent<unknown>) => void) | null
}

/** Browser dependencies isolated for deterministic tests. */
export interface WorkbenchAccessPlatform {
  /** Current wall-clock epoch milliseconds. */
  now(): number
  /** Fetch implementation used for both refresh and protected calls. */
  fetch(input: Request): Promise<Response>
  /** Same-origin token storage. */
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  /** Redirect after authentication loss. */
  redirect(url: string): void
  /** Publish a value-free DOM authentication event. */
  dispatch(name: 'auth:token-refreshed' | 'auth:unauthorized'): void
  /** Subscribe to same-origin storage changes. */
  onStorage(listener: (event: Pick<StorageEvent, 'key' | 'newValue'>) => void): () => void
  /** Create the optional cross-tab broadcast port. */
  openBroadcast(name: string): BroadcastPort | undefined
}

class UnauthorizedError extends Error {}

/**
 * Resolve the SPA path of the Workbench login route.
 *
 * The Web shell repeats this in `packages/client/web/src/workbench-config.ts`, because the
 * shell and this plugin are bundled separately and cannot share a module.
 * @param appBasePath - Normalized application mount path with a trailing slash.
 * @returns the login route pathname.
 */
export function workbenchLoginPath(appBasePath: string): string {
  return `${appBasePath}login`
}

/**
 * Normalize and validate one root-relative API path without permitting prefix escape.
 * @param apiRoot - Normalized deployment API root.
 * @param path - Root-relative API path.
 * @returns an absolute URL below `apiRoot`.
 */
export function resolveApiPath(apiRoot: string, path: string): URL {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new Error(`workbench access: API path must be root-relative, received ${JSON.stringify(path)}`)
  }
  const root = new URL(apiRoot)
  const prefix = root.pathname.replace(/\/$/, '')
  const suffix = prefix.endsWith('/v1') && path.startsWith('/v1/') ? path.slice(3) : path
  const url = new URL(`${prefix}${suffix}`, root.origin)
  if (url.origin !== root.origin || (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`))) {
    throw new Error(`workbench access: API path escapes configured root: ${JSON.stringify(path)}`)
  }
  return url
}

function asRecord(value: unknown, subject: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`effective access: ${subject} must be an object`)
  }
  return value as Record<string, unknown>
}

function stringField(record: Record<string, unknown>, field: string, subject: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`effective access: ${subject}.${field} must be a non-empty string`)
  }
  return value
}

function stringArray(record: Record<string, unknown>, field: string): readonly string[] {
  const value = record[field]
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`effective access: data.${field} must be a string array`)
  }
  return Object.freeze([...value as string[]])
}

function roleArray(record: Record<string, unknown>): readonly string[] {
  const value = record.roles
  if (!Array.isArray(value)) throw new Error('effective access: data.roles must be an array')
  return Object.freeze(value.map((item, index) => typeof item === 'string'
    ? item
    : stringField(asRecord(item, `data.roles[${String(index)}]`), 'role_code', `data.roles[${String(index)}]`)))
}

/**
 * Validate and normalize the successful effective-access envelope.
 * @param value - Untrusted JSON response returned by the access endpoint.
 * @returns normalized access data without an organization selection.
 */
export function normalizeEffectiveAccess(value: unknown): Omit<EffectiveAccessSnapshot, 'activeOrganization'> {
  const envelope = asRecord(value, 'response')
  if (envelope.success !== true) throw new Error('effective access: response success is not true')
  const data = asRecord(envelope.data, 'data')
  const orgValues = data.orgs
  if (!Array.isArray(orgValues)) throw new Error('effective access: data.orgs must be an array')
  const organizations = Object.freeze(orgValues.map((item, index): OrganizationMembership => {
    const membership = asRecord(item, `data.orgs[${String(index)}]`)
    return Object.freeze({
      ...membership,
      org_id: stringField(membership, 'org_id', `data.orgs[${String(index)}]`) as WorkbenchOrgId,
      membership_type: stringField(membership, 'membership_type', `data.orgs[${String(index)}]`),
    }) as OrganizationMembership
  }))
  const moduleValues = data.modules
  if (!Array.isArray(moduleValues)) throw new Error('effective access: data.modules must be an array')
  const modules = Object.freeze(moduleValues.map((item, index): EffectiveModule => {
    const module = asRecord(item, `data.modules[${String(index)}]`)
    return Object.freeze({
      ...module,
      module_code: stringField(module, 'module_code', `data.modules[${String(index)}]`),
    }) as EffectiveModule
  }))
  const modulesByCode: Record<string, EffectiveModule> = {}
  for (const module of modules) modulesByCode[module.module_code] = module
  const permissions = stringArray(data, 'permissions')
  return Object.freeze({
    userId: stringField(data, 'user_id', 'data') as WorkbenchUserId,
    clientId: stringField(data, 'client_id', 'data') as WorkbenchClientId,
    organizations,
    roles: roleArray(data),
    modules,
    modulesByCode: Object.freeze(modulesByCode),
    permissions,
    permissionSet: new Set(permissions),
  })
}

/**
 * Create the production browser dependencies for the access service.
 * @returns browser operations bound to this tab.
 */
export function createBrowserAccessPlatform(): WorkbenchAccessPlatform {
  return {
    now: () => Date.now(),
    fetch: request => globalThis.fetch(request),
    storage: globalThis.localStorage,
    redirect: (url) => { globalThis.location.assign(url) },
    dispatch: (name) => { globalThis.dispatchEvent(new Event(name)) },
    onStorage: (listener) => {
      const handler = (event: StorageEvent): void => { listener(event) }
      globalThis.addEventListener('storage', handler)
      return () => { globalThis.removeEventListener('storage', handler) }
    },
    openBroadcast: name => typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(name),
  }
}

function nonEmpty(value: string | null): string | undefined {
  return value === null || value.length === 0 ? undefined : value
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/** Browser implementation of the Workbench access service. */
export class WorkbenchAccess implements WorkbenchAccessService {
  /** @inheritdoc */
  readonly policies = WORKBENCH_POLICIES
  private state: WorkbenchAccessState = Object.freeze({ status: 'loading' })
  private readonly listeners = new Set<() => void>()
  private tokens: TokenSnapshot = Object.freeze({})
  private refreshInFlight: Promise<void> | undefined
  private generation = 0
  private generationAbort = new AbortController()
  private broadcast: BroadcastPort | undefined
  private started = false
  private externalSyncScheduled = false

  /**
   * @param config - Build-validated deployment configuration.
   * @param platform - Browser operations; tests supply a deterministic implementation.
   */
  constructor(
    private readonly config: WorkbenchConfig,
    private readonly platform: WorkbenchAccessPlatform = createBrowserAccessPlatform(),
  ) {}

  /**
   * Start browser listeners and the initial token/access bootstrap.
   * @returns a disposer for browser listeners and in-flight work.
   */
  start(): () => void {
    if (this.started) throw new Error('workbench access: service already started')
    this.started = true
    this.broadcast = this.platform.openBroadcast(AUTH_CHANNEL)
    if (this.broadcast !== undefined) {
      this.broadcast.onmessage = (event) => { this.onBroadcast(event.data) }
    }
    const offStorage = this.platform.onStorage((event) => { this.onStorage(event) })
    void this.retryEffectiveAccess()
    return () => {
      offStorage()
      this.broadcast?.close()
      this.broadcast = undefined
      this.generationAbort.abort()
      this.started = false
    }
  }

  /** @inheritdoc */
  getSnapshot(): WorkbenchAccessState { return this.state }

  /** @inheritdoc */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @inheritdoc */
  can(policy: AccessPolicy): boolean {
    return this.state.status === 'ready' && canAccess(this.state.access, policy)
  }

  /** @inheritdoc */
  signOut(): void {
    // A deliberate sign-out and a rejected session end the same way, so this
    // reuses that teardown rather than repeating it: an in-flight reload is
    // abandoned, the tokens are cleared, the other tabs on this origin are
    // told, and the login route takes over.
    this.generationAbort.abort()
    this.unauthorized()
  }

  /** @inheritdoc */
  async retryEffectiveAccess(): Promise<void> {
    this.generationAbort.abort()
    this.generationAbort = new AbortController()
    const generation = ++this.generation
    const signal = this.generationAbort.signal
    this.tokens = this.hydrateTokens()
    this.publish(Object.freeze({ status: 'loading' }))
    try {
      const response = await this.requestProtected('/v1/access/effective', { signal })
      if (!response.ok) throw new Error(`effective access: HTTP ${String(response.status)}`)
      const normalized = normalizeEffectiveAccess(await response.json())
      if (signal.aborted || generation !== this.generation) return
      const activeOrganization = this.selectOrganization(normalized.organizations)
      const access = Object.freeze({ ...normalized, ...(activeOrganization === undefined ? {} : { activeOrganization }) })
      this.publish(Object.freeze({ status: 'ready', access }))
    } catch (error) {
      if (signal.aborted || generation !== this.generation || isAbort(error)) return
      if (error instanceof UnauthorizedError) return
      this.publish(Object.freeze({
        status: 'retryable-error',
        message: error instanceof Error ? error.message : String(error),
      }))
    }
  }

  /** @inheritdoc */
  async requestProtected(path: string, init: RequestInit = {}): Promise<Response> {
    const url = resolveApiPath(this.config.apiRoot, path)
    const headers = new Headers(init.headers)
    headers.delete('authorization')
    headers.delete('cookie')
    const template = new Request(url, { ...init, headers })
    await this.ensureFreshToken()
    const first = await this.platform.fetch(this.authorizedClone(template))
    if (first.status !== 401) return first
    await this.refreshTokens()
    const retried = await this.platform.fetch(this.authorizedClone(template))
    if (retried.status !== 401) return retried
    this.unauthorized()
    throw new UnauthorizedError('workbench access: protected request remained unauthorized after refresh')
  }

  private publish(next: WorkbenchAccessState): void {
    if (Object.is(this.state, next)) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  private hydrateTokens(): TokenSnapshot {
    const accessToken = nonEmpty(this.safeRead(ACCESS_TOKEN_KEY))
    const refreshToken = nonEmpty(this.safeRead(REFRESH_TOKEN_KEY))
    const rawExpiry = this.safeRead(EXPIRES_AT_KEY)
    const parsedExpiry = rawExpiry === null || !/^\d+$/.test(rawExpiry) ? undefined : Number(rawExpiry)
    const expiresAt = parsedExpiry !== undefined && Number.isSafeInteger(parsedExpiry) ? parsedExpiry : undefined
    return Object.freeze({
      ...(accessToken === undefined ? {} : { accessToken }),
      ...(refreshToken === undefined ? {} : { refreshToken }),
      ...(expiresAt === undefined ? {} : { expiresAt }),
    })
  }

  private safeRead(key: string): string | null {
    try {
      return this.platform.storage.getItem(key)
    } catch {
      return null
    }
  }

  private safeWrite(key: string, value: string | undefined): void {
    try {
      if (value === undefined) this.platform.storage.removeItem(key)
      else this.platform.storage.setItem(key, value)
    } catch {
      // Browser storage denial leaves the in-memory session usable in this tab.
    }
  }

  private authorizedClone(template: Request): Request {
    const token = this.tokens.accessToken
    if (token === undefined) {
      this.unauthorized()
      throw new UnauthorizedError('workbench access: access token unavailable')
    }
    const headers = new Headers(template.headers)
    headers.set('authorization', `Bearer ${token}`)
    return new Request(template.clone(), { headers })
  }

  private async ensureFreshToken(): Promise<void> {
    const { accessToken, refreshToken, expiresAt } = this.tokens
    if (accessToken === undefined) {
      if (refreshToken === undefined) {
        this.unauthorized()
        throw new UnauthorizedError('workbench access: no recoverable session')
      }
      await this.refreshTokens()
      return
    }
    if (expiresAt === undefined || expiresAt <= this.platform.now() + REFRESH_WINDOW_MS) {
      if (refreshToken !== undefined) await this.refreshTokens()
      else {
        this.unauthorized()
        throw new UnauthorizedError('workbench access: expiring access token has no refresh token')
      }
    }
  }

  private async refreshTokens(): Promise<void> {
    if (this.refreshInFlight !== undefined) return await this.refreshInFlight
    const promise = this.performRefresh().catch((error: unknown) => {
      if (isAbort(error)) throw error
      this.unauthorized()
      throw new UnauthorizedError('workbench access: token refresh failed')
    }).finally(() => {
      if (this.refreshInFlight === promise) this.refreshInFlight = undefined
    })
    this.refreshInFlight = promise
    return await promise
  }

  private async performRefresh(): Promise<void> {
    const refreshToken = this.tokens.refreshToken
    if (refreshToken === undefined) throw new Error('refresh token unavailable')
    const request = new Request(resolveApiPath(this.config.apiRoot, '/v1/auth/refresh'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    })
    const response = await this.platform.fetch(request)
    if (!response.ok) throw new Error(`refresh HTTP ${String(response.status)}`)
    const envelope = asRecord(await response.json(), 'refresh response')
    if (envelope.success !== true) throw new Error('refresh response success is not true')
    const data = asRecord(envelope.data, 'refresh data')
    const accessToken = stringField(data, 'access_token', 'refresh data')
    const expiresAt = data.token_expires_at
    if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
      throw new Error('refresh data.token_expires_at must be a positive epoch millisecond integer')
    }
    const rotated = data.refresh_token
    if (rotated !== undefined && (typeof rotated !== 'string' || rotated.length === 0)) {
      throw new Error('refresh data.refresh_token must be a non-empty string when present')
    }
    this.tokens = Object.freeze({
      accessToken,
      refreshToken: typeof rotated === 'string' ? rotated : refreshToken,
      expiresAt,
    })
    this.safeWrite(ACCESS_TOKEN_KEY, this.tokens.accessToken)
    this.safeWrite(REFRESH_TOKEN_KEY, this.tokens.refreshToken)
    this.safeWrite(EXPIRES_AT_KEY, String(expiresAt))
    this.platform.dispatch('auth:token-refreshed')
    this.broadcast?.postMessage({ type: 'tokens-updated' })
  }

  private selectOrganization(organizations: readonly OrganizationMembership[]): OrganizationMembership | undefined {
    const prior = this.safeRead(ACTIVE_ORG_KEY)
    const selected = organizations.find(org => org.org_id === prior)
      ?? organizations.find(org => org.membership_type === 'primary')
      ?? organizations[0]
    this.safeWrite(ACTIVE_ORG_KEY, selected?.org_id)
    return selected
  }

  private unauthorized(): void {
    if (this.state.status === 'unauthorized') return
    this.tokens = Object.freeze({})
    this.safeWrite(ACCESS_TOKEN_KEY, undefined)
    this.safeWrite(REFRESH_TOKEN_KEY, undefined)
    this.safeWrite(EXPIRES_AT_KEY, undefined)
    this.publish(Object.freeze({ status: 'unauthorized' }))
    this.platform.dispatch('auth:unauthorized')
    this.broadcast?.postMessage({ type: 'tokens-removed' })
    this.platform.redirect(workbenchLoginPath(this.config.appBasePath))
  }

  private onStorage(event: Pick<StorageEvent, 'key' | 'newValue'>): void {
    if (event.key !== null
      && event.key !== ACCESS_TOKEN_KEY
      && event.key !== REFRESH_TOKEN_KEY
      && event.key !== EXPIRES_AT_KEY) return
    if ((event.key === ACCESS_TOKEN_KEY || event.key === null) && event.newValue === null) {
      this.externalUnauthorized()
      return
    }
    this.scheduleExternalSync()
  }

  private onBroadcast(value: unknown): void {
    if (typeof value !== 'object' || value === null) return
    const type = (value as Record<string, unknown>).type
    if (type === 'tokens-removed') this.externalUnauthorized()
    else if (type === 'tokens-updated') this.scheduleExternalSync()
  }

  private scheduleExternalSync(): void {
    if (this.externalSyncScheduled) return
    this.externalSyncScheduled = true
    queueMicrotask(() => {
      this.externalSyncScheduled = false
      void this.retryEffectiveAccess()
    })
  }

  private externalUnauthorized(): void {
    this.generationAbort.abort()
    this.tokens = Object.freeze({})
    this.publish(Object.freeze({ status: 'unauthorized' }))
    this.platform.dispatch('auth:unauthorized')
    this.platform.redirect(workbenchLoginPath(this.config.appBasePath))
  }
}
