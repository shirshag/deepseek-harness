/** Browser adapter for the Workbench organization lookup and password-login APIs. */

/** Organization identity and optional brand image resolved before sign-in. */
export interface Tenant {
  /** Identifier supplied to the organization lookup endpoint. */
  code: string
  /** Display label for the sign-in heading. */
  name: string
  /** Organization logo supplied by the lookup endpoint. */
  logoUrl?: string
}

/** Values collected by the login route before password authentication. */
export interface SignInRequest {
  /** Organization selected in the first step, sent as `org_code`. */
  tenantCode: string
  /** Email entered on the form, sent as `login_name`. */
  email: string
  /** Plain-text password sent only in the password-login request body. */
  password: string
  /** Completed CAPTCHA token, retained client-side until the API accepts it. */
  captchaToken: string
}

/** Authentication result consumed by the login route. */
export type LoginResult =
  | { kind: 'mock' }
  | { kind: 'password'; accessToken: string; refreshToken: string; expiresInSeconds: number }

/** Browser-facing organization and sign-in calls. */
export interface LoginApi {
  /** Resolve the organization brand before credential entry. */
  validateTenant(code: string): Promise<Tenant>
  /** Authenticate the submitted credentials. */
  signIn(request: SignInRequest): Promise<LoginResult>
}

type Fetcher = (request: Request) => Promise<Response>

function asRecord(value: unknown, subject: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`login: ${subject} must be an object`)
  return value as Record<string, unknown>
}

function nonEmptyString(record: Record<string, unknown>, field: string, subject: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value.length === 0) throw new Error(`login: ${subject}.${field} must be a non-empty string`)
  return value
}

function message(record: Record<string, unknown>, fallback: string): string {
  return typeof record.message === 'string' && record.message.length > 0 ? record.message : fallback
}

function resolveLoginPath(apiRoot: string, path: string): URL {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new Error(`login: API path must be root-relative, received ${JSON.stringify(path)}`)
  }
  const root = new URL(apiRoot)
  const prefix = root.pathname.replace(/\/$/, '')
  const suffix = prefix.endsWith('/v1') && path.startsWith('/v1/') ? path.slice(3) : path
  const url = new URL(`${prefix}${suffix}`, root.origin)
  if (url.origin !== root.origin || (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`))) {
    throw new Error(`login: API path escapes configured root: ${JSON.stringify(path)}`)
  }
  return url
}

async function responseEnvelope(response: Response, fallback: string): Promise<Record<string, unknown>> {
  let value: unknown
  try {
    value = await response.json()
  } catch {
    throw new Error(fallback)
  }
  const envelope = asRecord(value, 'response')
  if (!response.ok || envelope.success !== true) throw new Error(message(envelope, fallback))
  return envelope
}

/**
 * Create the provider that calls the configured Workbench API.
 * @param apiRoot - Build-validated API prefix, with or without the `/v1` route segment.
 * @param fetcher - Request function, injected by focused tests.
 * @returns the production login provider.
 */
export function createPasswordLoginApi(apiRoot: string, fetcher: Fetcher = request => globalThis.fetch(request)): LoginApi {
  return {
    async validateTenant(code) {
      const url = resolveLoginPath(apiRoot, '/v1/organization_logo')
      url.searchParams.set('organisation_code', code)
      const envelope = await responseEnvelope(await fetcher(new Request(url)), 'The Sub-tenant Code could not be verified.')
      const data = asRecord(envelope.data, 'organization logo data')
      const resolvedCode = nonEmptyString(data, 'organisation_code', 'organization logo data')
      const name = data.organisation_name
      const logoUrl = data.logo_url
      if (logoUrl !== undefined && typeof logoUrl !== 'string') {
        throw new Error('login: organization logo data.logo_url must be a string when present')
      }
      // An organization without a logo answers with an empty `logo_url`, not an absent one.
      return Object.freeze({
        code: resolvedCode,
        name: typeof name === 'string' && name.length > 0 ? name : resolvedCode,
        ...(typeof logoUrl === 'string' && logoUrl.length > 0 ? { logoUrl } : {}),
      })
    },
    async signIn(request) {
      const response = await fetcher(new Request(resolveLoginPath(apiRoot, '/v1/auth/login/password'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ login_name: request.email, password: request.password, org_code: request.tenantCode }),
      }))
      const envelope = await responseEnvelope(response, 'Sign in could not be completed.')
      const data = asRecord(envelope.data, 'password login data')
      const expiresInSeconds = data.expires_in
      if (typeof expiresInSeconds !== 'number' || !Number.isSafeInteger(expiresInSeconds) || expiresInSeconds <= 0) {
        throw new Error('login: password login data.expires_in must be a positive integer')
      }
      return Object.freeze({
        kind: 'password' as const,
        accessToken: nonEmptyString(data, 'access_token', 'password login data'),
        refreshToken: nonEmptyString(data, 'refresh_token', 'password login data'),
        expiresInSeconds,
      })
    },
  }
}
