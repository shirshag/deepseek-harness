/** Writes the token values consumed by the separately bundled access plugin. */

const ACCESS_TOKEN_KEY = 'access_token'
const REFRESH_TOKEN_KEY = 'refresh_token'
const EXPIRES_AT_KEY = 'token_expires_at'

/** Password-login values that establish an access-plugin browser session. */
export interface PasswordLoginSession {
  /** Bearer token for protected Workbench requests. */
  accessToken: string
  /** Token used only by the refresh endpoint. */
  refreshToken: string
  /** Positive expiry interval returned by the password-login endpoint. */
  expiresInSeconds: number
}

/**
 * Persist a successful password login for the next effective-access bootstrap.
 * @param session - Validated password-login values.
 * @param now - Epoch-millisecond clock, injectable by focused tests.
 * @param storage - Same-origin storage used by the access plugin.
 */
export function persistPasswordLogin(
  session: PasswordLoginSession,
  now: () => number = () => Date.now(),
  storage: Pick<Storage, 'setItem'> = globalThis.localStorage,
): void {
  storage.setItem(ACCESS_TOKEN_KEY, session.accessToken)
  storage.setItem(REFRESH_TOKEN_KEY, session.refreshToken)
  storage.setItem(EXPIRES_AT_KEY, String(now() + session.expiresInSeconds * 1_000))
}
