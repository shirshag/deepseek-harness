/**
 * The sealed-connection codec: the admin backend's `connection` blob in, one
 * validated {@link ManagedConnection} out.
 *
 * Endpoint and token are sealed together as one opaque value on purpose. The
 * blob is fetched by the browser, where a response body is visible in
 * devtools, so anything left in the clear there is visible to the user no
 * matter how well the token itself is protected. One ciphertext makes the
 * renderer genuinely opaque: it holds a display name and a sealed string it
 * cannot open, and forwards that string verbatim to the host, which holds the
 * secret.
 *
 * This is obfuscation, not a security boundary. The harness ships with the
 * decryption secret, so whoever holds the application can recover a token.
 * What the seal defeats is casual inspection and anything that captures a
 * response body in transit. Bound the residual exposure with a short token
 * TTL and provider-side spend caps, never with a stronger client-side cipher.
 * @module @gyaani/dsh-llm-managed/connection
 */

import { createDecipheriv, createHash } from 'node:crypto'

/** Envelope version this build understands. An unknown version fails loud. */
export const CONNECTION_VERSION = 1

/** Byte lengths of the fixed envelope regions: `version ‖ iv ‖ ciphertext ‖ tag`. */
const VERSION_BYTES = 1
const IV_BYTES = 12
const TAG_BYTES = 16
/** AES-256 key length; the derived key must be exactly this wide. */
const KEY_BYTES = 32

/**
 * How the shared secret becomes the AES-256 key.
 *
 * - `raw` — the base64-decoded secret used directly; must be exactly 32 bytes.
 * - `sha256` — SHA-256 over those decoded bytes; accepts any secret width.
 * - `sha256-text` — SHA-256 over the secret **as written**, its base64 text
 *   hashed as UTF-8 without decoding it first.
 *
 * The last is the one a reader will misjudge, so it is spelled out: for a
 * secret published in base64, `sha256` and `sha256-text` hash different bytes
 * and produce unrelated keys. Backends that treat the secret as an opaque
 * string rather than as encoded key material land on `sha256-text`, and the
 * reference Gyaani Admin backend is one of them.
 *
 * This is a deployment fact that must match the admin backend exactly, so it
 * is configured rather than guessed — a mismatch surfaces as an
 * authentication-tag failure with no other clue.
 */
export type ConnectionKeyDerivation = 'raw' | 'sha256' | 'sha256-text'

/** Every supported derivation, for schema declaration and exhaustive tests. */
export const CONNECTION_KEY_DERIVATIONS: readonly ConnectionKeyDerivation[] = ['raw', 'sha256', 'sha256-text']

/** The sealed facts: everything needed to call one admin-supplied route. */
export interface ManagedConnection {
  /** Endpoint base URL for this route. */
  endpoint: string
  /** Wire protocol the endpoint speaks (`openai-completions` and friends). */
  api: string
  /** Upstream model id sent on the wire. */
  model: string
  /** Bearer credential for the endpoint. Never logged, never persisted, never returned over RPC. */
  token: string
}

/**
 * Derive the AES-256 key from the configured shared secret.
 *
 * Both failure modes are loud: an unparseable secret and a `raw` secret of
 * the wrong width. A silently truncated or zero-padded key would decrypt
 * nothing and report only a tag mismatch, which is the least diagnosable
 * failure this package can produce.
 * @param secretBase64 - the shared secret as the admin backend publishes it.
 * @param derivation - how that secret becomes the key.
 * @returns the 32-byte AES-256 key.
 */
export function deriveConnectionKey(secretBase64: string, derivation: ConnectionKeyDerivation): Buffer {
  // Hashed before decoding, because this derivation treats the secret as the
  // opaque string the backend stores rather than as encoded key material.
  if (derivation === 'sha256-text') {
    if (secretBase64.length === 0) throw new Error('llm-managed: the connection secret is empty')
    return createHash('sha256').update(secretBase64, 'utf8').digest()
  }
  const secret = Buffer.from(secretBase64, 'base64')
  if (secret.length === 0) {
    throw new Error('llm-managed: the connection secret is empty or not valid base64')
  }
  if (derivation === 'sha256') return createHash('sha256').update(secret).digest()
  if (secret.length !== KEY_BYTES) {
    throw new Error(
      `llm-managed: a "raw" connection secret must decode to exactly ${KEY_BYTES} bytes, got ${secret.length};`
      + ' use keyDerivation "sha256" when the backend hashes a secret of another width',
    )
  }
  return secret
}

/** Reject anything that is not a non-empty string, naming the field. */
function requireField(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`llm-managed: the sealed connection has no usable "${field}"`)
  }
  return value
}

/**
 * Open one sealed connection blob.
 *
 * The envelope is `base64( version(1) ‖ iv(12) ‖ ciphertext ‖ tag(16) )` over
 * AES-256-GCM. An unknown version byte is an error and never a fallback: a
 * future format is rotated in by publishing version 2 once a build that
 * understands both is out, and guessing here would turn that rollout into
 * silent misreads.
 * @param blob - the base64 `connection` value exactly as published.
 * @param key - the derived AES-256 key.
 * @returns the validated connection facts.
 */
export function decodeConnection(blob: string, key: Buffer): ManagedConnection {
  if (blob.length === 0) throw new Error('llm-managed: the sealed connection is empty')
  const sealed = Buffer.from(blob, 'base64')
  const minimum = VERSION_BYTES + IV_BYTES + TAG_BYTES
  if (sealed.length <= minimum) {
    throw new Error(
      `llm-managed: the sealed connection is ${sealed.length} bytes, too short to carry an envelope and ciphertext`,
    )
  }
  const version = sealed[0]
  if (version !== CONNECTION_VERSION) {
    throw new Error(
      `llm-managed: sealed-connection version ${String(version)} is not supported`
      + ` (this build reads version ${CONNECTION_VERSION})`,
    )
  }
  const iv = sealed.subarray(VERSION_BYTES, VERSION_BYTES + IV_BYTES)
  const ciphertext = sealed.subarray(VERSION_BYTES + IV_BYTES, sealed.length - TAG_BYTES)
  const tag = sealed.subarray(sealed.length - TAG_BYTES)
  let plaintext: string
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    // Deliberately not chained: the cause carries no diagnosable detail beyond
    // "tag mismatch", and both real causes are configuration, not corruption.
    throw new Error(
      'llm-managed: the sealed connection failed authentication; the shared secret or its key derivation'
      + ' does not match the admin backend, or the blob was altered in transit',
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(plaintext)
  } catch {
    throw new Error('llm-managed: the sealed connection decrypted to something that is not JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('llm-managed: the sealed connection decrypted to a non-object')
  }
  const fields = parsed as Record<string, unknown>
  return {
    endpoint: requireField(fields.endpoint, 'endpoint'),
    api: requireField(fields.api, 'api'),
    model: requireField(fields.model, 'model'),
    token: requireField(fields.token, 'token'),
  }
}
