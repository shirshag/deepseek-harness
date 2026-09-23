/**
 * Connection resolution for the PostgreSQL session-persistence backend: parse
 * and validate the connection URL, resolve the TLS mode into a driver option,
 * and validate the schema identifier that every statement is qualified with.
 *
 * Nothing here accepts a value it cannot check. The URL carries a password, so
 * a mis-parse is not a cosmetic failure: it ends as an authentication error or
 * a connection to a host the URL never named.
 *
 * The URL is parsed with WHATWG semantics rather than handed to the driver's
 * own connection-string parser. That is the safer of the two: WHATWG ends the
 * userinfo at the LAST `@` in the authority and percent-encodes what it finds
 * there, so a password containing `@` or `:` survives verbatim, while the
 * libpq-shaped parsers split at the first `@` and quietly turn the rest of the
 * password into a hostname. What WHATWG cannot absorb is `/`, `?` or `#`,
 * which end the authority, and a bare `%`, which is the start of an escape.
 *
 * @module dsh-session-persistence-postgres/connection
 */

import type { ConnectionOptions } from 'node:tls'

/**
 * How the backend encrypts and authenticates the server.
 *
 * - `verify-full` encrypts and verifies the server certificate chain against
 *   the trust store, including the hostname. The only mode that survives an
 *   active network attacker, and the default.
 * - `require` encrypts without authenticating the server, so a proxy able to
 *   answer the connection reads and rewrites every statement. It exists for
 *   servers presenting a certificate the trust store cannot verify.
 * - `disable` sends the password and every statement in clear text. Only
 *   defensible over a loopback socket.
 */
export type TlsMode = 'verify-full' | 'require' | 'disable'

/** Schema identifiers the backend will qualify statements with. */
const SCHEMA_IDENTIFIER = /^[a-z_][a-z0-9_]*$/

/** PostgreSQL truncates identifiers past `NAMEDATALEN - 1`. */
const MAX_IDENTIFIER_LENGTH = 63

/** Connection URL protocols PostgreSQL itself accepts. */
const PROTOCOLS = new Set(['postgresql:', 'postgres:'])

/** The default server port, used when the URL names none. */
const DEFAULT_PORT = 5432

/**
 * Reported to the server as `application_name`, so harness connections are
 * identifiable in `pg_stat_activity` on an instance shared with other tenants.
 */
export const APPLICATION_NAME = 'dsh-session-persistence'

/** A resolved, validated connection target. Carries no raw URL. */
export interface ResolvedConnection {
  readonly host: string
  readonly port: number
  readonly database: string
  readonly user: string
  readonly password: string
  readonly ssl: ConnectionOptions | false
  readonly schema: string
}

/**
 * A connection target rendered for a diagnostic: host, port, database and
 * role, never the password and never the URL.
 * @param connection - the resolved target to describe.
 * @returns a stable single-line description safe to log.
 */
export function describeTarget(connection: ResolvedConnection): string {
  return `${connection.user}@${connection.host}:${connection.port}/${connection.database} (schema "${connection.schema}")`
}

/**
 * Validate a schema name as a bare lower-case identifier. The name cannot be a
 * bind parameter — it is interpolated into every statement — so this check is
 * the injection fence, not a style rule.
 * @param schema - the configured schema name.
 * @returns the same name, once validated.
 */
export function validateSchema(schema: string): string {
  if (!SCHEMA_IDENTIFIER.test(schema) || schema.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(
      `session persistence schema ${JSON.stringify(schema)} is not a bare lower-case identifier `
      + `matching ${String(SCHEMA_IDENTIFIER)} of at most ${MAX_IDENTIFIER_LENGTH} characters`,
    )
  }
  return schema
}

/**
 * Percent-decode one URL component, naming the field when the escape sequence
 * is malformed. A bare `%` in a password parses into the URL fine and then
 * fails to decode, which is otherwise an unhandled `URIError` from a getter.
 * @param value - the raw component as `URL` produced it.
 * @param field - the component's name, for the refusal.
 * @returns the decoded value.
 */
function decodeComponent(value: string, field: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new Error(
      `session persistence url has a malformed percent-escape in its ${field}; `
      + 'encode a literal % as %25',
    )
  }
}

/**
 * Whether a host is an IP literal rather than a name. SNI carries names only,
 * so this decides whether a `servername` may be sent at all.
 */
function isAddressLiteral(host: string): boolean {
  // IPv6 arrives unbracketed here; a colon cannot appear in a DNS name.
  return host.includes(':') || /^[0-9.]+$/.test(host)
}

/**
 * Map the TLS mode onto the driver's socket options.
 *
 * `servername` is set only for a named host. RFC 6066 forbids an IP literal in
 * SNI, and Node warns and will eventually ignore one — so passing the address
 * through would look like it pinned the identity while quietly pinning nothing.
 * Verification against an address still happens, through the certificate's IP
 * subject-alternative names rather than through SNI.
 */
function resolveTls(mode: TlsMode, host: string): ConnectionOptions | false {
  if (mode === 'disable') return false
  if (mode === 'require') return { rejectUnauthorized: false }
  return {
    rejectUnauthorized: true,
    ...isAddressLiteral(host) ? {} : { servername: host },
  }
}

/**
 * Parse and validate the connection URL into driver components.
 *
 * The URL is parsed exactly once, here, and the decoded components are handed
 * to the driver — never the raw string — so a password can never be decoded
 * twice or left encoded. Any `sslmode` in the query string is ignored: the
 * driver's own mapping treats `sslmode=require` as a mode that does not verify
 * the server, which is weaker than the name implies, so the `tls` config field
 * is the only control.
 *
 * @param url - the `postgresql://` connection URL, password percent-encoded.
 * @param schema - the schema every statement will be qualified with.
 * @param tls - how to encrypt and authenticate the connection.
 * @returns the validated components the pool is built from.
 */
export function resolveConnection(url: string, schema: string, tls: TlsMode): ResolvedConnection {
  const validatedSchema = validateSchema(schema)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    // The URL itself must not reach the message: it carries the password.
    // `/`, `?` and `#` end the authority, so an unencoded one in a password is
    // by far the most likely cause of a URL that will not parse at all.
    throw new Error(
      'session persistence url is not a valid URL; percent-encode / ? # % in the password',
    )
  }
  if (!PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `session persistence url must use the postgresql: or postgres: protocol, not ${parsed.protocol}`,
    )
  }
  if (parsed.hostname.length === 0) {
    throw new Error('session persistence url names no host')
  }
  // `URL` accepts only numeric ports and normalizes the default away, so an
  // empty port is "unspecified" rather than "malformed".
  const port = parsed.port === '' ? DEFAULT_PORT : Number(parsed.port)
  const database = decodeComponent(parsed.pathname.replace(/^\//, ''), 'database')
  if (database.length === 0) {
    throw new Error('session persistence url names no database')
  }
  const user = decodeComponent(parsed.username, 'role')
  if (user.length === 0) {
    throw new Error('session persistence url names no role')
  }
  if (parsed.password.length === 0) {
    // Refused rather than treated as a trust/peer authentication setup: this
    // backend always presents a password, so an absent one is a mistake in the
    // value, and a mistake there is far cheaper to report here than as an
    // authentication failure from the server.
    throw new Error(
      `session persistence url for role ${JSON.stringify(user)} carries no password`,
    )
  }
  // WHATWG parsing keeps an IPv6 literal's brackets in `hostname`; the socket
  // layer wants the address alone.
  const host = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname
  return {
    host,
    port,
    database,
    user,
    password: decodeComponent(parsed.password, 'password'),
    ssl: resolveTls(tls, host),
    schema: validatedSchema,
  }
}
