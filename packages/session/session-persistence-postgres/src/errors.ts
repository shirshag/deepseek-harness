/**
 * Driver-error translation for the PostgreSQL session-persistence backend.
 *
 * Every failure that leaves this package passes through {@link mapPostgresError}
 * so no caller receives a bare driver error. The two rules that matter: a
 * diagnostic names the connection target but never the password or the URL,
 * and an unmapped SQLSTATE still names its code rather than arriving as an
 * anonymous failure.
 *
 * @module dsh-session-persistence-postgres/errors
 */

import { describeTarget, type ResolvedConnection } from './connection.ts'

/** A backend failure carrying the originating SQLSTATE, when the server gave one. */
export class PostgresPersistenceError extends Error {
  override readonly name = 'PostgresPersistenceError'

  constructor(message: string, readonly sqlstate: string | undefined, options?: { cause?: unknown }) {
    super(message, options)
  }
}

/**
 * SQLSTATEs the backend can say something more useful about than the server
 * does. Everything else keeps the server's own message and gains its code.
 */
const EXPLAINED: Readonly<Record<string, string>> = {
  '23505': 'a conflicting row already exists (a concurrent writer appended the same seq)',
  '23503': 'a referenced session row is absent',
  '40001': 'the transaction was rolled back to preserve serializability; retry it',
  '40P01': 'the transaction was chosen as a deadlock victim; retry it',
  '55P03': 'the schema lock could not be acquired before schemaLockTimeoutMs elapsed',
  '57014': 'the statement was cancelled (statementTimeoutMs elapsed, or the caller aborted)',
  '53300': 'the server refused the connection: max_connections is exhausted; lower maxConnections '
    + 'or raise the server limit',
  '3F000': 'the configured schema does not exist and could not be created',
  '28P01': 'the server rejected the password for this role',
  '28000': 'the server rejected this role for this database',
  '08006': 'the connection failed; on a dual-stack host "localhost" resolves to ::1 first while a '
    + 'server may listen only on 127.0.0.1',
  '08003': 'the connection was already closed',
  '08001': 'the client could not establish the connection',
  '57P01': 'the server terminated the connection (administrator shutdown)',
}

/**
 * The permission failure worth its own sentence: it is the single most likely
 * first-run failure, and the server's own message is "permission denied for
 * schema", which names no remedy.
 * @param connection - the target whose role and schema the grant must name.
 * @returns the actionable remedy text.
 */
export function schemaPermissionRemedy(connection: ResolvedConnection): string {
  return `role "${connection.user}" may not create objects in schema "${connection.schema}" of database `
    + `"${connection.database}". Run once as a role that may create schemas:\n`
    + `  CREATE SCHEMA IF NOT EXISTS ${connection.schema} AUTHORIZATION ${connection.user};\n`
    + 'or, when the schema already exists:\n'
    + `  GRANT CREATE, USAGE ON SCHEMA ${connection.schema} TO ${connection.user};`
}

/** Read a SQLSTATE off a driver error without asserting the driver's shape. */
function sqlstateOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** Read a driver error's message without asserting the driver's shape. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Translate a driver error into a backend error naming the target and the
 * SQLSTATE. Already-translated errors pass through unchanged so a rethrow does
 * not nest a diagnostic inside itself.
 * @param error - whatever the driver or the pool raised.
 * @param connection - the resolved target, for the diagnostic.
 * @param operation - what the backend was doing, named in the message.
 * @returns the error to throw.
 */
export function mapPostgresError(
  error: unknown,
  connection: ResolvedConnection,
  operation: string,
): Error {
  if (error instanceof PostgresPersistenceError) return error
  // An abort is the caller's own decision, not a storage failure; it must
  // reach the caller as the reason it supplied.
  if (error instanceof Error && error.name === 'AbortError') return error
  const sqlstate = sqlstateOf(error)
  const target = describeTarget(connection)
  if (sqlstate === '42501') {
    return new PostgresPersistenceError(
      `session persistence ${operation} failed on ${target}: ${schemaPermissionRemedy(connection)}`,
      sqlstate,
      { cause: error },
    )
  }
  const explained = sqlstate === undefined ? undefined : EXPLAINED[sqlstate]
  const detail = explained ?? messageOf(error)
  const code = sqlstate === undefined ? '' : ` [${sqlstate}]`
  return new PostgresPersistenceError(
    `session persistence ${operation} failed on ${target}${code}: ${detail}`,
    sqlstate,
    { cause: error },
  )
}
