/** Shell-owned Workbench deployment configuration provider. */

import type { Context } from '@gyaani/cordis'
import type { WorkbenchConfig } from '@gyaani/dsh-client-access/client'

/** Raw Vite deployment variables before validation and normalization. */
export interface WorkbenchEnv {
  /** Absolute API prefix. */
  VITE_API_ROOT?: string
  /** Absolute same-origin application URL used after authentication loss. */
  VITE_MAIN_APP_URL?: string
  /** Browser application mount path. */
  VITE_APP_BASE_PATH?: string
  /** Public Google reCAPTCHA v2 site key; absent enables the loopback-only bypass. */
  VITE_RECAPTCHA_SITE_KEY?: string
}

function required(env: WorkbenchEnv, key: keyof WorkbenchEnv): string {
  const value = env[key]?.trim()
  if (value === undefined || value.length === 0) throw new Error(`web config: ${key} is required`)
  return value
}

function normalizedAbsoluteUrl(value: string, name: keyof WorkbenchEnv, trailingSlash: boolean): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`web config: ${name} must be an absolute HTTP(S) URL`)
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== ''
    || url.search !== '' || url.hash !== '') {
    throw new Error(`web config: ${name} must be an absolute HTTP(S) URL without credentials, query, or fragment`)
  }
  url.pathname = trailingSlash
    ? `${url.pathname.replace(/\/+$/, '')}/`
    : url.pathname.replace(/\/+$/, '')
  return url.toString().replace(trailingSlash ? /$/ : /\/$/, '')
}

/**
 * Validate and normalize the required Vite deployment variables and optional reCAPTCHA key.
 * @param env - Raw environment variables loaded by Vite.
 * @returns deployment values safe to provide to browser plugins.
 */
export function resolveWorkbenchConfig(env: WorkbenchEnv): WorkbenchConfig {
  const rawBase = required(env, 'VITE_APP_BASE_PATH').replaceAll('\\', '/')
  if (!rawBase.startsWith('/') || rawBase.startsWith('//') || rawBase.includes('?') || rawBase.includes('#')) {
    throw new Error('web config: VITE_APP_BASE_PATH must be an absolute URL pathname')
  }
  const segments = rawBase.split('/').filter(Boolean)
  const appBasePath = segments.length === 0 ? '/' : `/${segments.join('/')}/`
  // Optional: an absent key leaves `captchaSiteKey` undefined, which the login route
  // accepts only on a loopback host and refuses everywhere else.
  const captchaSiteKey = env.VITE_RECAPTCHA_SITE_KEY?.trim()
  return Object.freeze({
    apiRoot: normalizedAbsoluteUrl(required(env, 'VITE_API_ROOT'), 'VITE_API_ROOT', false),
    mainAppUrl: normalizedAbsoluteUrl(required(env, 'VITE_MAIN_APP_URL'), 'VITE_MAIN_APP_URL', true),
    appBasePath,
    ...(captchaSiteKey !== undefined && captchaSiteKey.length > 0 ? { captchaSiteKey } : {}),
  })
}

/**
 * Resolve the SPA path of the dedicated Workbench login route.
 * @param appBasePath - Normalized application mount path with a trailing slash.
 * @returns the absolute pathname of the login route.
 */
export function workbenchLoginPath(appBasePath: string): string {
  return `${appBasePath}login`
}

declare module '@gyaani/cordis' {
  interface Context {
    /** Build-validated Workbench deployment configuration. */
    workbenchConfig: WorkbenchConfig
  }
}

/** Provide shell configuration before dynamically loaded plugins activate. */
export const workbenchConfigProvider = {
  name: 'workbench-config',
  apply(ctx: Context, config: WorkbenchConfig): void {
    ctx.provide('workbenchConfig', config)
  },
}
