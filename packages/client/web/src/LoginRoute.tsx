/** Two-step tenant login route with Google reCAPTCHA and browser authentication. */

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { WorkbenchConfig } from '@gyaani/dsh-client-access/client'
import { FishLogo } from '@gyaani/dsh-client-ui-primitives'
import { createPasswordLoginApi, type LoginApi, type Tenant } from './login-api.ts'
import { persistPasswordLogin } from './password-session.ts'
import css from './LoginRoute.module.css'

export type { LoginApi, LoginResult, SignInRequest, Tenant } from './login-api.ts'

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(() => { resolve() }, 350) })

/** Test-only provider for deterministic form coverage. */
export const mockLoginApi: LoginApi = {
  async validateTenant(code) {
    await settle()
    return { code, name: 'Taabi' }
  },
  async signIn() {
    await settle()
    return Object.freeze({ kind: 'mock' as const })
  },
}

interface Grecaptcha {
  // Function-typed properties, not method shorthand: tests read `options.callback` off the object.
  render: (container: HTMLElement, parameters: {
    sitekey: string
    callback: (token: string) => void
    'expired-callback': () => void
    'error-callback': () => void
  }) => number
  reset: (widgetId?: number) => void
}

declare global {
  interface Window {
    grecaptcha?: Grecaptcha
    __gyaaniCaptchaReady?: () => void
  }
}

/** Global the reCAPTCHA loader calls once the explicit-render API is installed. */
const CAPTCHA_READY_CALLBACK = '__gyaaniCaptchaReady'

let captchaScript: Promise<void> | undefined

function loadCaptchaScript(): Promise<void> {
  captchaScript ??= new Promise((resolve, reject) => {
    // The API defines `window.grecaptcha` before `render` exists on it, so the script's own
    // load event is too early: rendering there fails with `render is not a function`. Only
    // the documented `onload` callback reports that the explicit-render entry points are up.
    window[CAPTCHA_READY_CALLBACK] = () => { resolve() }
    const script = document.createElement('script')
    script.src = `https://www.google.com/recaptcha/api.js?render=explicit&onload=${CAPTCHA_READY_CALLBACK}`
    script.async = true
    script.defer = true
    script.onerror = () => { reject(new Error('Google reCAPTCHA could not be loaded.')) }
    document.head.append(script)
  })
  return captchaScript
}

/**
 * Report whether a hostname is a loopback address that may use the development bypass.
 * @param hostname - Hostname of the page serving the login route.
 * @returns whether the host is loopback.
 */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1'
}

interface CaptchaControlProps {
  siteKey: string | undefined
  onChange: (token: string | undefined) => void
}

function CaptchaControl({ siteKey, onChange }: CaptchaControlProps): ReactNode {
  const mount = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | undefined>()
  const [bypassed, setBypassed] = useState(false)
  const widget = useRef<number>()

  useEffect(() => {
    if (siteKey === undefined || mount.current === null) return
    let active = true
    void loadCaptchaScript().then(() => {
      const captcha = window.grecaptcha
      if (!active || mount.current === null) return
      if (typeof captcha?.render !== 'function') {
        setError('Google reCAPTCHA could not be initialized.')
        return
      }
      widget.current = captcha.render(mount.current, {
        sitekey: siteKey,
        callback: (token) => { if (active) onChange(token) },
        'expired-callback': () => { if (active) onChange(undefined) },
        'error-callback': () => { if (active) setError('Google reCAPTCHA verification is unavailable.') },
      })
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Google reCAPTCHA could not be loaded.')
    })
    return () => {
      active = false
      if (widget.current !== undefined) window.grecaptcha?.reset(widget.current)
    }
  }, [onChange, siteKey])

  if (siteKey === undefined) {
    // No key: a loopback host gets an explicit, labelled bypass so local development can sign
    // in; every other host is refused, so a deployed build without a key has nothing to enable.
    if (!isLoopbackHost(globalThis.location.hostname)) {
      return <p className={css.fieldError} role="alert">Google reCAPTCHA is not configured for this deployment.</p>
    }
    return (
      <label className={css.captchaBypass}>
        <input type="checkbox" checked={bypassed} onChange={(event) => {
          const next = event.target.checked
          setBypassed(next)
          onChange(next ? 'development-bypass' : undefined)
        }} />
        <span><strong>Development CAPTCHA</strong><small>Local-only verification bypass</small></span>
      </label>
    )
  }
  return <><div ref={mount} className={css.captchaWidget} />{error === undefined ? null : <p className={css.fieldError} role="alert">{error}</p>}</>
}

/** Inputs for the dedicated SPA login page. */
export interface LoginRouteProps {
  /** Deployment values provided by the shell. */
  config: WorkbenchConfig
  /** Browser adapter used by the route. */
  api?: LoginApi
  /** Route navigation, injectable for tests. */
  navigate?: (path: string) => void
}

/** Render the tenant lookup and sign-in forms at the Workbench login route. */
export function LoginRoute({ config, api, navigate = (path) => { location.assign(path) } }: LoginRouteProps): ReactNode {
  const productionApi = useMemo(() => createPasswordLoginApi(config.apiRoot), [config.apiRoot])
  const loginApi = api ?? productionApi
  const tenantInput = useRef<HTMLInputElement>(null)
  const loginInput = useRef<HTMLInputElement>(null)
  const tenantId = useId()
  const loginId = useId()
  const passwordId = useId()
  const [tenantCode, setTenantCode] = useState('')
  const [tenant, setTenant] = useState<Tenant | undefined>()
  const [loginName, setLoginName] = useState('')
  const [password, setPassword] = useState('')
  const [captchaToken, setCaptchaToken] = useState<string | undefined>()
  const [showPassword, setShowPassword] = useState(false)
  const [pending, setPending] = useState<'tenant' | 'sign-in' | undefined>()
  const [error, setError] = useState<string | undefined>()

  useEffect(() => { tenantInput.current?.focus() }, [])
  useEffect(() => { if (tenant !== undefined) loginInput.current?.focus() }, [tenant])

  const changeTenant = (): void => {
    setTenant(undefined)
    setPassword('')
    setCaptchaToken(undefined)
    setError(undefined)
  }

  const submitTenant = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const code = tenantCode.trim()
    if (code.length === 0) {
      setError('Enter your Sub-tenant Code to continue.')
      return
    }
    setPending('tenant')
    setError(undefined)
    try {
      setTenant(await loginApi.validateTenant(code))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The Sub-tenant Code could not be verified.')
    } finally {
      setPending(undefined)
    }
  }

  const submitSignIn = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (tenant === undefined) return
    if (loginName.trim().length === 0 || password.length === 0) {
      setError('Enter both Email and Password.')
      return
    }
    if (captchaToken === undefined) {
      setError('Complete the CAPTCHA before signing in.')
      return
    }
    setPending('sign-in')
    setError(undefined)
    try {
      const result = await loginApi.signIn({ tenantCode: tenant.code, email: loginName.trim(), password, captchaToken })
      if (result.kind === 'password') persistPasswordLogin(result)
      navigate(config.appBasePath)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Sign in could not be completed.')
    } finally {
      setPending(undefined)
    }
  }

  return (
    <main className={css.page}>
      <section className={css.story} aria-label="GYAANI platform introduction">
        <div className={css.network} aria-hidden="true"><span /><span /><span /><span /><span /></div>
        <div className={css.storyContent}>
          <div className={css.platform}><FishLogo size={15} /> GYAANI Platform</div>
          <h1>GYAANI Solution GPT</h1>
          <p>Intelligent business automation powered by Generative AI</p>
          <div className={css.pager} aria-hidden="true"><i /><i /><i /></div>
        </div>
      </section>
      <section className={css.panel}>
        <div className={css.formWrap}>
          <div className={css.brandMark}><FishLogo size={28} /></div>
          {tenant === undefined ? (
            <>
              <header className={css.heading}>
                <h2>Welcome to GYAANI</h2>
                <p>Enter your Sub-tenant Code to continue</p>
              </header>
              <form onSubmit={(event) => { void submitTenant(event) }} noValidate>
                <label htmlFor={tenantId}>Sub-tenant Code</label>
                <input ref={tenantInput} id={tenantId} value={tenantCode} onChange={(event) => { setTenantCode(event.target.value) }} placeholder="e.g. GYAANI001" autoComplete="organization" disabled={pending !== undefined} />
                {error === undefined ? null : <p className={css.fieldError} role="alert">{error}</p>}
                <button className={css.primary} type="submit" disabled={pending !== undefined}>{pending === 'tenant' ? 'Verifying…' : 'Continue →'}</button>
              </form>
            </>
          ) : (
            <>
              <header className={css.heading}>
                {tenant.logoUrl === undefined ? null : <img className={css.tenantLogo} src={tenant.logoUrl} alt="" />}
                <h2>{tenant.name}</h2>
                <p>Sign in to your account</p>
              </header>
              <form onSubmit={(event) => { void submitSignIn(event) }} noValidate>
                <label htmlFor={loginId}>Email</label>
                <input ref={loginInput} id={loginId} type="email" value={loginName} onChange={(event) => { setLoginName(event.target.value) }} placeholder="Enter your email address" autoComplete="username" disabled={pending !== undefined} />
                <label htmlFor={passwordId}>Password</label>
                <div className={css.passwordField}>
                  <input id={passwordId} type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => { setPassword(event.target.value) }} placeholder="Enter your password" autoComplete="current-password" disabled={pending !== undefined} />
                  <button type="button" className={css.passwordToggle} onClick={() => { setShowPassword(value => !value) }} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? '◉' : '○'}</button>
                </div>
                <span className={css.captchaLabel}>Captcha</span>
                <CaptchaControl siteKey={config.captchaSiteKey} onChange={setCaptchaToken} />
                {error === undefined ? null : <p className={css.fieldError} role="alert">{error}</p>}
                <button className={css.primary} type="submit" disabled={pending !== undefined}>{pending === 'sign-in' ? 'Signing in…' : 'Sign In →'}</button>
              </form>
              <div className={css.recovery}><span>Forgot Password?</span><span>Forgot User Id?</span></div>
              <button className={css.changeTenant} type="button" onClick={changeTenant}>← Change Sub-tenant Code</button>
            </>
          )}
        </div>
        <footer><FishLogo size={16} /> Powered by <strong>iFIX tech Global</strong></footer>
      </section>
    </main>
  )
}
