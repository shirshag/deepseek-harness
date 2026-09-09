// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LoginRoute, isLoopbackHost, type LoginApi } from '../src/LoginRoute.tsx'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  delete window.grecaptcha
  vi.restoreAllMocks()
})

const config = {
  apiRoot: 'https://workbench.test/api/gyaani',
  mainAppUrl: 'https://workbench.test/gyaaniV2/',
  appBasePath: '/',
  captchaSiteKey: 'test-site-key',
}

function api(): { client: LoginApi; validateTenant: LoginApi['validateTenant']; signIn: LoginApi['signIn'] } {
  const validateTenant = vi.fn(async (code: string) => ({ code, name: 'Taabi' }))
  const signIn = vi.fn(async () => ({ kind: 'mock' as const }))
  return { client: { validateTenant, signIn }, validateTenant, signIn }
}

describe('LoginRoute', () => {
  it('validates the tenant through the mock API before showing credentials', async () => {
    const { client, validateTenant } = api()
    render(<LoginRoute config={config} api={client} />)
    fireEvent.change(screen.getByLabelText('Sub-tenant Code'), { target: { value: 'GYAANI001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue →' }))
    await screen.findByRole('heading', { name: 'Taabi' })
    expect(validateTenant).toHaveBeenCalledWith('GYAANI001')
    expect(screen.getByLabelText('Email')).toBeTruthy()
  })

  it('requires a completed Google reCAPTCHA before it hands a successful sign-in to the app', async () => {
    const { client, signIn } = api()
    const navigate = vi.fn()
    let verify: ((token: string) => void) | undefined
    window.grecaptcha = {
      render: (_mount, options) => {
        verify = options.callback
        return 1
      },
      reset: vi.fn(),
    }
    render(<LoginRoute config={config} api={client} navigate={navigate} />)
    fireEvent.change(screen.getByLabelText('Sub-tenant Code'), { target: { value: 'GYAANI001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue →' }))
    await screen.findByRole('heading', { name: 'Taabi' })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'anika@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign In →' }))
    expect(await screen.findByText('Complete the CAPTCHA before signing in.')).toBeTruthy()
    // The loader waits for reCAPTCHA's own `onload` callback, not the script element's
    // load event: `grecaptcha` exists before `render` is installed on it.
    const script = document.querySelector('script[src*="recaptcha"]')!
    expect(script.getAttribute('src')).toContain('onload=__gyaaniCaptchaReady')
    await act(async () => { window.__gyaaniCaptchaReady!() })
    await waitFor(() => { expect(verify).toBeDefined() })
    await act(async () => { verify!('verified-captcha-token') })
    fireEvent.click(screen.getByRole('button', { name: 'Sign In →' }))
    await waitFor(() => { expect(navigate).toHaveBeenCalledWith('/') })
    expect(signIn).toHaveBeenCalledWith({
      tenantCode: 'GYAANI001', email: 'anika@example.com', password: 'secret', captchaToken: 'verified-captcha-token',
    })
    expect(sessionStorage.getItem('gyaani.workbench.mock-session')).toBeNull()
  })

  it('reports a reCAPTCHA object that never installed its explicit-render API', async () => {
    const { client } = api()
    window.grecaptcha = { reset: vi.fn() } as never
    render(<LoginRoute config={config} api={client} />)
    fireEvent.change(screen.getByLabelText('Sub-tenant Code'), { target: { value: 'GYAANI001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue →' }))
    await screen.findByRole('heading', { name: 'Taabi' })
    expect(await screen.findByText('Google reCAPTCHA could not be initialized.')).toBeTruthy()
  })

  it('offers a loopback-only bypass when the deployment has no reCAPTCHA key', async () => {
    const { client, signIn } = api()
    const navigate = vi.fn()
    const { captchaSiteKey: _omitted, ...keyless } = config
    render(<LoginRoute config={keyless} api={client} navigate={navigate} />)
    fireEvent.change(screen.getByLabelText('Sub-tenant Code'), { target: { value: 'GYAANI001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue →' }))
    await screen.findByRole('heading', { name: 'Taabi' })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'anika@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByText('Development CAPTCHA'))
    fireEvent.click(screen.getByRole('button', { name: 'Sign In →' }))
    await waitFor(() => { expect(navigate).toHaveBeenCalledWith('/') })
    expect(signIn).toHaveBeenCalledWith({
      tenantCode: 'GYAANI001', email: 'anika@example.com', password: 'secret', captchaToken: 'development-bypass',
    })
  })

  it('limits the keyless bypass to loopback hosts', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', '[::1]']) expect(isLoopbackHost(host)).toBe(true)
    for (const host of ['workbench.example.com', 'staging.gyaaniworkbot.com', '127.0.0.1.example.com', '']) {
      expect(isLoopbackHost(host)).toBe(false)
    }
  })

  it('toggles password visibility and lets the user change the selected tenant', async () => {
    const { client } = api()
    render(<LoginRoute config={config} api={client} />)
    fireEvent.change(screen.getByLabelText('Sub-tenant Code'), { target: { value: 'GYAANI001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue →' }))
    await screen.findByRole('heading', { name: 'Taabi' })
    const password = screen.getByLabelText('Password')
    expect(password.getAttribute('type')).toBe('password')
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(password.getAttribute('type')).toBe('text')
    fireEvent.click(screen.getByRole('button', { name: '← Change Sub-tenant Code' }))
    expect(screen.getByLabelText('Sub-tenant Code')).toBeTruthy()
  })
})
