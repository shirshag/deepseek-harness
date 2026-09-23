import { describe, expect, it } from 'vitest'
import { describeTarget, resolveConnection, validateSchema } from '../src/connection.ts'

const STAGING = 'postgresql://aiwb_app:p%40ssw0rd@127.0.0.1:5432/aiwb_db'

describe('resolveConnection', () => {
  it('decodes a percent-encoded password exactly once', () => {
    // The whole reason the URL is parsed here rather than handed to the driver:
    // a double decode and a missed decode both fail as "wrong credential".
    expect(resolveConnection(STAGING, 'dsh', 'disable')).toMatchObject({
      host: '127.0.0.1',
      port: 5432,
      database: 'aiwb_db',
      user: 'aiwb_app',
      password: 'p@ssw0rd',
      schema: 'dsh',
    })
  })

  it('survives an un-encoded @ or : in a password', () => {
    // WHATWG parsing ends the userinfo at the LAST @ and encodes what it finds
    // there, so these round-trip. The libpq-shaped parsers split at the FIRST @
    // and turn the rest of the password into a hostname, which is why the URL
    // is parsed here and the driver is handed components.
    expect(resolveConnection('postgresql://aiwb_app:p@ssw0rd@127.0.0.1:5432/aiwb_db', 'dsh', 'disable'))
      .toMatchObject({ host: '127.0.0.1', user: 'aiwb_app', password: 'p@ssw0rd' })
    expect(resolveConnection('postgresql://u:a:b@h/db', 'dsh', 'disable').password).toBe('a:b')
  })

  it.each(['/', '?', '#'])('names the encoding rule when %s ends the authority early', (char) => {
    expect(() => resolveConnection(`postgresql://u:a${char}b@h:5432/db`, 'dsh', 'disable'))
      .toThrow(/percent-encode \/ \? # % in the password/)
  })

  it('names the field when a percent-escape is malformed', () => {
    // A bare % parses into the URL fine and then fails to decode, which would
    // otherwise surface as an unhandled URIError from a getter.
    expect(() => resolveConnection('postgresql://u:a%b@h/db', 'dsh', 'disable'))
      .toThrow(/malformed percent-escape in its password; encode a literal % as %25/)
  })

  it('defaults the port when the URL names none', () => {
    expect(resolveConnection('postgresql://u:p@db.example:/app', 'dsh', 'disable').port).toBe(5432)
  })

  it('unwraps an IPv6 literal into the form the socket layer wants', () => {
    expect(resolveConnection('postgresql://u:p@[2001:db8::1]:5432/app', 'dsh', 'disable').host).toBe('2001:db8::1')
  })

  it('decodes a percent-encoded role and database name', () => {
    expect(resolveConnection('postgresql://a%40b:p@h/my%20db', 'dsh', 'disable')).toMatchObject({
      user: 'a@b',
      database: 'my db',
    })
  })

  it.each([
    ['mysql://u:p@h/db', /must use the postgresql: or postgres: protocol/],
    ['not a url', /not a valid URL/],
    ['postgresql:///db', /names no host/],
    ['postgresql://u:p@h/', /names no database/],
    ['postgresql://:p@h/db', /names no role/],
    ['postgresql://u@h/db', /carries no password/],
  ])('refuses %s at resolution rather than at connect time', (url, message) => {
    expect(() => resolveConnection(url, 'dsh', 'disable')).toThrow(message)
  })

  it('accepts the postgres: protocol alias', () => {
    expect(resolveConnection('postgres://u:p@h/db', 'dsh', 'disable').database).toBe('db')
  })

  it('never puts the URL or the password in a refusal', () => {
    // A thrown configuration error is logged, and the URL carries a password.
    try {
      resolveConnection('postgresql://u:s3cr3t@h/', 'dsh', 'disable')
      expect.unreachable('expected a refusal')
    } catch (error) {
      expect((error as Error).message).not.toContain('s3cr3t')
    }
  })

  describe('tls', () => {
    it('verify-full authenticates the server against the trust store', () => {
      expect(resolveConnection('postgresql://u:p@db.example:5432/app', 'dsh', 'verify-full').ssl)
        .toEqual({ rejectUnauthorized: true, servername: 'db.example' })
    })

    it.each(['127.0.0.1', '[2001:db8::1]'])('sends no SNI name for the address literal %s', (host) => {
      // RFC 6066 forbids an IP literal in SNI, and Node warns and will ignore
      // one, so passing it would look like it pinned the identity while pinning
      // nothing. Verification still happens, via the certificate's IP SANs.
      expect(resolveConnection(`postgresql://u:p@${host}:5432/app`, 'dsh', 'verify-full').ssl)
        .toEqual({ rejectUnauthorized: true })
    })

    it('require encrypts without authenticating the server', () => {
      expect(resolveConnection(STAGING, 'dsh', 'require').ssl).toEqual({ rejectUnauthorized: false })
    })

    it('disable sends everything in clear text', () => {
      expect(resolveConnection(STAGING, 'dsh', 'disable').ssl).toBe(false)
    })

    it('ignores sslmode in the URL: the config field is the only control', () => {
      // The driver's own mapping reads sslmode=require as a mode that does not
      // verify the server, which is weaker than the name implies.
      expect(resolveConnection(`${STAGING}?sslmode=require`, 'dsh', 'verify-full').ssl)
        .toEqual({ rejectUnauthorized: true })
    })
  })
})

describe('validateSchema', () => {
  it('accepts a bare lower-case identifier', () => {
    expect(validateSchema('dsh_test_1')).toBe('dsh_test_1')
  })

  it.each([
    'dsh"; DROP TABLE sessions --',
    'DSH',
    '1dsh',
    'dsh-test',
    'dsh test',
    '',
    'd'.repeat(64),
  ])('refuses %j, because the name is interpolated and can never be bound', (schema) => {
    expect(() => validateSchema(schema)).toThrow(/not a bare lower-case identifier/)
  })
})

describe('describeTarget', () => {
  it('names the role, host, port, database and schema but never the password', () => {
    const connection = resolveConnection(STAGING, 'dsh', 'disable')
    expect(describeTarget(connection)).toBe('aiwb_app@127.0.0.1:5432/aiwb_db (schema "dsh")')
    expect(describeTarget(connection)).not.toContain('Staging')
  })
})
