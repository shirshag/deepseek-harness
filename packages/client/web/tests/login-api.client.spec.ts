import { describe, expect, it, vi } from 'vitest'
import { createPasswordLoginApi } from '../src/login-api.ts'

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

describe('password login API', () => {
  it('resolves the organization brand and submits the documented password fields', async () => {
    const fetcher = vi.fn(async (request: Request) => new URL(request.url).pathname.endsWith('/organization_logo')
      ? json({ success: true, data: {
        organisation_code: 'TAABI', organisation_id: 'bd49c992', organisation_name: 'Taabi',
        client_code: 'ACME', logo_url: 'https://storage.test/taabi.png',
      } })
      : json({ success: true, data: {
        access_token: 'access', refresh_token: 'refresh', expires_in: 3600,
      } }))
    const api = createPasswordLoginApi('https://staging.example.test/api/gyaani/v1', fetcher)

    await expect(api.validateTenant('taabi')).resolves.toEqual({
      code: 'TAABI', name: 'Taabi', logoUrl: 'https://storage.test/taabi.png',
    })
    await expect(api.signIn({
      tenantCode: 'TAABI', email: 'user@example.com', password: 'secret', captchaToken: 'captcha-token',
    })).resolves.toEqual({ kind: 'password', accessToken: 'access', refreshToken: 'refresh', expiresInSeconds: 3600 })

    expect(fetcher).toHaveBeenCalledTimes(2)
    const organization = fetcher.mock.calls[0]![0]
    const password = fetcher.mock.calls[1]![0]
    expect(organization.url).toBe('https://staging.example.test/api/gyaani/v1/organization_logo?organisation_code=taabi')
    expect(password.method).toBe('POST')
    expect(password.headers.get('content-type')).toBe('application/json')
    await expect(password.json()).resolves.toEqual({
      login_name: 'user@example.com', password: 'secret', org_code: 'TAABI',
    })
  })

  it('treats an empty logo as absent and falls back to the organization code for the heading', async () => {
    const api = createPasswordLoginApi('https://staging.example.test/api/gyaani', async () => json({
      success: true,
      message: 'organisation logo doesnt exist for this organisation code',
      data: { organisation_code: 'TAABI', logo_url: '' },
    }))
    await expect(api.validateTenant('taabi')).resolves.toEqual({ code: 'TAABI', name: 'TAABI' })
  })

  it('surfaces the API message for rejected credentials', async () => {
    const api = createPasswordLoginApi('https://staging.example.test/api/gyaani', async () => json({
      success: false, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password',
    }, 401))
    await expect(api.signIn({
      tenantCode: 'TAABI', email: 'user@example.com', password: 'wrong', captchaToken: 'captcha-token',
    })).rejects.toThrow('Invalid email or password')
  })

  it('rejects an organization response without a code', async () => {
    const api = createPasswordLoginApi('https://staging.example.test/api/gyaani', async () => json({
      success: true, data: { organisation_name: 'Taabi' },
    }))
    await expect(api.validateTenant('taabi'))
      .rejects.toThrow('login: organization logo data.organisation_code must be a non-empty string')
  })
})
