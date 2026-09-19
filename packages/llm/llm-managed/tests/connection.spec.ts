/**
 * The sealed-connection codec, driven by locally sealed fixtures. No real
 * secret or token appears here: every case seals its own blob with a key it
 * generates, so the suite pins the envelope format rather than any
 * deployment's material.
 */

import { describe, expect, it } from 'vitest'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { CONNECTION_VERSION, decodeConnection, deriveConnectionKey } from '@gyaani/dsh-llm-managed'
import type { ManagedConnection } from '@gyaani/dsh-llm-managed'

const CONNECTION: ManagedConnection = {
  endpoint: 'https://gateway.example.test/v1',
  api: 'openai-completions',
  model: 'upstream-chat',
  token: 'test-token-not-a-credential',
}

/** Seal one payload exactly as the admin backend is specified to. */
function seal(payload: unknown, key: Buffer, version = CONNECTION_VERSION): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from([version]), iv, body, cipher.getAuthTag()]).toString('base64')
}

describe('deriveConnectionKey', () => {
  it('uses a 32-byte raw secret directly', () => {
    const secret = randomBytes(32)
    expect(deriveConnectionKey(secret.toString('base64'), 'raw')).toEqual(secret)
  })

  it('hashes a secret of any width under sha256', () => {
    const secret = randomBytes(17)
    const derived = deriveConnectionKey(secret.toString('base64'), 'sha256')
    expect(derived).toEqual(createHash('sha256').update(secret).digest())
    expect(derived).toHaveLength(32)
  })

  it('refuses a raw secret that is not 32 bytes, naming the width it got', () => {
    expect(() => deriveConnectionKey(randomBytes(16).toString('base64'), 'raw'))
      .toThrow(/must decode to exactly 32 bytes, got 16/)
  })

  it('hashes the secret as written under sha256-text, without decoding it', () => {
    const secret = randomBytes(32).toString('base64')
    expect(deriveConnectionKey(secret, 'sha256-text'))
      .toEqual(createHash('sha256').update(secret, 'utf8').digest())
  })

  it('derives unrelated keys for sha256 and sha256-text, which is why the choice must be configured', () => {
    const secret = randomBytes(32).toString('base64')
    expect(deriveConnectionKey(secret, 'sha256')).not.toEqual(deriveConnectionKey(secret, 'sha256-text'))
  })

  it('accepts a sha256-text secret that is not base64 at all', () => {
    expect(deriveConnectionKey('not base64 ☃', 'sha256-text')).toHaveLength(32)
  })

  it('refuses an empty or unparseable secret', () => {
    expect(() => deriveConnectionKey('', 'raw')).toThrow(/empty or not valid base64/)
    expect(() => deriveConnectionKey('!!!', 'sha256')).toThrow(/empty or not valid base64/)
    expect(() => deriveConnectionKey('', 'sha256-text')).toThrow(/the connection secret is empty/)
  })
})

describe('decodeConnection', () => {
  it('round-trips the sealed facts', () => {
    const key = randomBytes(32)
    expect(decodeConnection(seal(CONNECTION, key), key)).toEqual(CONNECTION)
  })

  it('pins the envelope layout: version(1) then iv(12) then ciphertext then tag(16)', () => {
    const key = randomBytes(32)
    const sealed = Buffer.from(seal(CONNECTION, key), 'base64')
    const plaintextBytes = Buffer.byteLength(JSON.stringify(CONNECTION), 'utf8')
    expect(sealed.at(0)).toBe(CONNECTION_VERSION)
    // GCM is a stream cipher, so ciphertext and plaintext are the same width.
    expect(sealed.length).toBe(1 + 12 + plaintextBytes + 16)
  })

  it('fails loud on an unknown version instead of falling back', () => {
    const key = randomBytes(32)
    expect(() => decodeConnection(seal(CONNECTION, key, 2), key))
      .toThrow(/version 2 is not supported \(this build reads version 1\)/)
  })

  it('rejects a tampered authentication tag', () => {
    const key = randomBytes(32)
    const sealed = Buffer.from(seal(CONNECTION, key), 'base64')
    // Flip one bit of the authentication tag: GCM must refuse the whole blob.
    sealed.writeUInt8(sealed.readUInt8(sealed.length - 1) ^ 0xff, sealed.length - 1)
    expect(() => decodeConnection(sealed.toString('base64'), key)).toThrow(/failed authentication/)
  })

  it('rejects the wrong key with the derivation hint, because a tag mismatch says nothing else', () => {
    const key = randomBytes(32)
    expect(() => decodeConnection(seal(CONNECTION, key), randomBytes(32)))
      .toThrow(/shared secret or its key derivation does not match/)
  })

  it('refuses an empty or too-short envelope', () => {
    const key = randomBytes(32)
    expect(() => decodeConnection('', key)).toThrow(/sealed connection is empty/)
    expect(() => decodeConnection(randomBytes(29).toString('base64'), key))
      .toThrow(/too short to carry an envelope and ciphertext/)
  })

  it('refuses a payload that is not JSON, or not an object', () => {
    const key = randomBytes(32)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update('not json at all', 'utf8'), cipher.final()])
    const sealed = Buffer.concat([Buffer.from([CONNECTION_VERSION]), iv, body, cipher.getAuthTag()])
    expect(() => decodeConnection(sealed.toString('base64'), key)).toThrow(/not JSON/)
    expect(() => decodeConnection(seal([CONNECTION], key), key)).toThrow(/non-object/)
    expect(() => decodeConnection(seal('a string', key), key)).toThrow(/non-object/)
  })

  it.each(['endpoint', 'api', 'model', 'token'] as const)('names the missing field %s', (field) => {
    const key = randomBytes(32)
    const { [field]: _dropped, ...rest } = CONNECTION
    expect(() => decodeConnection(seal(rest, key), key)).toThrow(new RegExp(`no usable "${field}"`))
    expect(() => decodeConnection(seal({ ...CONNECTION, [field]: '' }, key), key))
      .toThrow(new RegExp(`no usable "${field}"`))
  })
})
