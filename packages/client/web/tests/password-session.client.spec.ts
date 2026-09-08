import { describe, expect, it } from 'vitest'
import { persistPasswordLogin } from '../src/password-session.ts'

describe('password session handoff', () => {
  it('writes the exact snapshot consumed by effective-access bootstrap', () => {
    const values = new Map<string, string>()
    persistPasswordLogin({ accessToken: 'access', refreshToken: 'refresh', expiresInSeconds: 3600 }, () => 2_000, {
      setItem: (key, value) => { values.set(key, value) },
    })
    expect(values).toEqual(new Map([
      ['access_token', 'access'], ['refresh_token', 'refresh'], ['token_expires_at', '3602000'],
    ]))
  })
})
