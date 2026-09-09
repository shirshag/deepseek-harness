import { describe, expect, it } from 'vitest'
import { resolveWorkbenchConfig } from '../src/workbench-config.ts'

describe('Workbench build configuration', () => {
  it('normalizes URL and path separators', () => {
    expect(resolveWorkbenchConfig({
      VITE_API_ROOT: ' https://staging.gyaaniworkbot.com/api/gyaani/// ',
      VITE_MAIN_APP_URL: 'https://staging.gyaaniworkbot.com/gyaaniV2',
      VITE_APP_BASE_PATH: '\\workbench\\',
      VITE_RECAPTCHA_SITE_KEY: 'site-key',
    })).toEqual({
      apiRoot: 'https://staging.gyaaniworkbot.com/api/gyaani',
      mainAppUrl: 'https://staging.gyaaniworkbot.com/gyaaniV2/',
      appBasePath: '/workbench/',
      captchaSiteKey: 'site-key',
    })
    expect(resolveWorkbenchConfig({
      VITE_API_ROOT: 'https://example.test',
      VITE_MAIN_APP_URL: 'https://example.test',
      VITE_APP_BASE_PATH: '/',
      VITE_RECAPTCHA_SITE_KEY: 'site-key',
    }).appBasePath).toBe('/')
  })

  it('requires all three variables and rejects unsafe absolute URLs and base paths', () => {
    const valid = {
      VITE_API_ROOT: 'https://example.test/api',
      VITE_MAIN_APP_URL: 'https://example.test/main/',
      VITE_APP_BASE_PATH: '/workbench/',
      VITE_RECAPTCHA_SITE_KEY: 'site-key',
    }
    for (const key of Object.keys(valid) as Array<keyof typeof valid>) {
      if (key === 'VITE_RECAPTCHA_SITE_KEY') continue
      expect(() => resolveWorkbenchConfig({ ...valid, [key]: '' })).toThrow(`${key} is required`)
    }
    // The reCAPTCHA key is optional: an absent or blank value leaves the field off entirely,
    // which the login route accepts only on a loopback host.
    expect(resolveWorkbenchConfig({ ...valid, VITE_RECAPTCHA_SITE_KEY: '' }))
      .not.toHaveProperty('captchaSiteKey')
    const { VITE_RECAPTCHA_SITE_KEY: _omitted, ...withoutKey } = valid
    expect(resolveWorkbenchConfig(withoutKey)).not.toHaveProperty('captchaSiteKey')
    expect(() => resolveWorkbenchConfig({ ...valid, VITE_API_ROOT: '/api' })).toThrow('absolute HTTP(S)')
    expect(() => resolveWorkbenchConfig({ ...valid, VITE_MAIN_APP_URL: 'https://user@example.test/main/' })).toThrow('without credentials')
    expect(() => resolveWorkbenchConfig({ ...valid, VITE_APP_BASE_PATH: 'workbench' })).toThrow('absolute URL pathname')
  })
})
