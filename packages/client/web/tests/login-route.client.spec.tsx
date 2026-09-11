// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LoginRoute, type LoginApi } from '../src/LoginRoute.tsx'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

const config = {
  apiRoot: 'https://workbench.test/api/gyaani',
  mainAppUrl: 'https://workbench.test/gyaaniV2/',
  appBasePath: '/',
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

  it('requires both credentials before it hands a successful sign-in to the app', async () => {
    const { client, signIn } = api()
    const navigate = vi.fn()
    render(<LoginRoute config={config} api={client} navigate={navigate} />)
    fireEvent.change(screen.getByLabelText('Sub-tenant Code'), { target: { value: 'GYAANI001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue →' }))
    await screen.findByRole('heading', { name: 'Taabi' })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'anika@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign In →' }))
    expect(await screen.findByText('Enter both Email and Password.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign In →' }))
    await waitFor(() => { expect(navigate).toHaveBeenCalledWith('/') })
    expect(signIn).toHaveBeenCalledWith({
      tenantCode: 'GYAANI001', email: 'anika@example.com', password: 'secret',
    })
    expect(sessionStorage.getItem('gyaani.workbench.mock-session')).toBeNull()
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
