/**
 * Schema, boot and row mapping for the PostgreSQL session-persistence backend:
 * the DDL (a singleton store-identity row, `sessions` metadata, and a 1:1
 * `events` row per `SessionEvent`), the one-transaction boot that ensures and
 * validates it, and the row decoders.
 *
 * Every statement names its schema explicitly. A per-connection `search_path`
 * would be the tidier form, but a connection pooler in transaction mode hands
 * out a different backend connection per transaction, so that setting would
 * silently stop applying against exactly the managed deployments this backend
 * targets.
 *
 * @module dsh-session-persistence-postgres/schema
 */

import { sessionEventFrom, sessionHeaderFrom } from '@gyaani/dsh-session-persistence'
import type { SessionEvent, SessionHeader } from '@gyaani/dsh-session'
import { describeTarget, type ResolvedConnection } from './connection.ts'
import { PostgresPersistenceError, schemaPermissionRemedy } from './errors.ts'

/**
 * The stored layout version. Bumped only on a breaking change to the table
 * layout; orthogonal to a session's own `version` (which versions the EVENT
 * vocabulary, stored per session in the `sessions` row). A mismatch refuses —
 * this format has no in-place migration.
 */
export const SCHEMA_VERSION = 2

/**
 * The advisory-lock key the boot transaction serializes on. Two harness
 * processes booting against one database must not run their DDL concurrently:
 * `CREATE TABLE IF NOT EXISTS` is not itself race-free and can raise a unique
 * violation on the system catalogue. Derived from the ASCII of `DSHP`, and
 * fixed forever — a changed key would stop serializing against a running peer.
 */
export const SCHEMA_LOCK_KEY = 0x44534850

/**
 * The lowest server this backend runs on. `gen_random_uuid()` is built in from
 * PostgreSQL 13; below that it needs the `pgcrypto` extension, which needs a
 * privilege this backend's role should not have.
 */
export const MIN_SERVER_VERSION_NUM = 130000

/** The narrow slice of the driver this module uses. */
export interface SqlClient {
  query(text: string, values?: readonly unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>
}

/**
 * A row of the `sessions` table — the out-of-log metadata
 * ({@link SessionHeader}). The row's EXISTENCE is the materialization signal:
 * it is written only by the first `append`, so a created-but-never-appended
 * session has no row and is absent from `list`, matching the other backends'
 * "nothing stored until the first append".
 *
 * `bigint` columns arrive as strings; see {@link toSafeInteger}.
 */
export interface SessionRow {
  id: string
  version: number
  created_at: string
  owner_client_id: string
  owner_org_id: string
  owner_user_id: string
  cwd: string | null
  parent_session: string | null
  seed_length: number | null
  origin: 'subagent' | null
  delegation_depth: number | null
  agent_preset: string | null
  /** Stable identity assigned when this log is materialized. */
  incarnation: string
  /** Monotonic log-change token incremented in each mutating transaction. */
  revision: string
}

/** An `events` table row: one `SessionEvent` mapped 1:1 (`data` is JSON text). */
export interface EventRow {
  seq: string
  type: string
  time: string
  data: string
  /** JSON-encoded `number[]` — the event's sourceEventSeqs, or null. */
  source_event_seqs: string | null
  /** JSON-encoded `SurfaceOp` — how the event entered the surface, or null. */
  surface_op: string | null
  /** `true` iff the event carries the envelope's `ignorable: true` marker. */
  ignorable: boolean | null
}

/**
 * Decode a `bigint` column into a JavaScript number, refusing anything that
 * would lose precision.
 *
 * The driver decodes `int8` to a **string** rather than a number, precisely so
 * that precision loss is a decision rather than an accident — and it types
 * result rows as `any`, so the compiler catches nothing here. Converting in one
 * asserting helper is what makes that decision explicit; the alternative,
 * registering a global type parser, mutates a process-wide registry every other
 * consumer of the driver shares.
 *
 * @param value - the column value as the driver produced it.
 * @param column - the column name, for the refusal.
 * @returns the value as a non-negative safe integer.
 */
export function toSafeInteger(value: unknown, column: string): number {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error(`stored session column ${column} is not a numeric value`)
  }
  const asNumber = Number(value)
  if (!Number.isSafeInteger(asNumber) || asNumber < 0) {
    throw new Error(
      `stored session column ${column} is not a non-negative safe integer (got ${String(value)})`,
    )
  }
  return asNumber
}

/**
 * Reconstruct the {@link SessionHeader} from a `sessions` row.
 * @param row - the `sessions` table row.
 * @returns the header, `NULL` columns mapped to omitted optional fields.
 */
/* jscpd:ignore-start -- Column-name adapters: mapping this backend's snake_case
   columns onto the shared decoders IS the whole body, so the two row-shaped
   backends read alike by construction. The rules they feed are already shared
   (sessionHeaderFrom, sessionEventFrom); only the column names differ. */
export function rowToMeta(row: SessionRow): SessionHeader {
  return sessionHeaderFrom({
    version: row.version,
    id: row.id,
    createdAt: toSafeInteger(row.created_at, 'created_at'),
    ownerClientId: row.owner_client_id,
    ownerOrgId: row.owner_org_id,
    ownerUserId: row.owner_user_id,
    cwd: row.cwd,
    parentSession: row.parent_session,
    seedLength: row.seed_length,
    origin: row.origin,
    delegationDepth: row.delegation_depth,
    agentPreset: row.agent_preset,
  })
}

/**
 * Reconstruct a {@link SessionEvent} from an `events` row (parses `data`).
 * @param row - the `events` table row; `data` and the surface columns hold JSON text.
 * @returns the reconstructed event; throws when a column fails to decode, which
 *   the shared torn-tail scan reads as a hole rather than as corruption in a tail.
 */
export function rowToEvent(row: EventRow): SessionEvent {
  return sessionEventFrom({
    type: row.type,
    seq: toSafeInteger(row.seq, 'seq'),
    time: toSafeInteger(row.time, 'time'),
    data: row.data,
    sourceEventSeqs: row.source_event_seqs,
    surfaceOp: row.surface_op,
    ignorable: row.ignorable === true,
  })
}
/* jscpd:ignore-end */

/**
 * The quoted, schema-qualified names of this backend's objects. The schema is
 * validated as a bare identifier before it reaches here, which is what makes
 * interpolating it safe.
 */
export interface QualifiedNames {
  readonly state: string
  readonly sessions: string
  readonly events: string
}

/**
 * Qualify this backend's object names with a validated schema.
 * @param schema - the validated schema identifier.
 * @returns the names every statement uses.
 */
export function qualify(schema: string): QualifiedNames {
  return {
    state: `"${schema}"."persistence_state"`,
    sessions: `"${schema}"."sessions"`,
    events: `"${schema}"."events"`,
  }
}

/**
 * The DDL, issued inside the boot transaction.
 *
 * The choices that differ from a direct port of the SQLite layout, each for a
 * reason:
 *
 * - `text` rather than a length-capped type: PostgreSQL has no index-prefix
 *   limit to fit, and `text` is the same storage with no truncation footgun.
 * - `COLLATE "C"` on every identifier column: the default collation is already
 *   case- and pad-sensitive, so this is not fixing an unsafe default — it pins
 *   comparison to byte equality so a database created with a nondeterministic
 *   or case-insensitive default collation cannot quietly widen an id match.
 * - `text` rather than `jsonb` for payloads: `jsonb` reorders object keys,
 *   drops duplicates and re-serializes numbers, and `json` still validates and
 *   rejects input that survives `JSON.stringify`. The contract is a verbatim
 *   round trip.
 * - `bigint` epoch milliseconds rather than `timestamptz`: a timestamp round
 *   trip re-quantizes to microseconds and adds a timezone question with no
 *   right answer.
 * - `uuid` rather than a char column, so `gen_random_uuid()` needs no extension.
 * - `CHECK (singleton = 1)` makes the single-row invariant a constraint rather
 *   than a convention.
 */
function ddl(names: QualifiedNames): readonly string[] {
  return [
    `CREATE TABLE IF NOT EXISTS ${names.state} (
       singleton      smallint NOT NULL PRIMARY KEY CHECK (singleton = 1),
       store_id       uuid     NOT NULL,
       schema_version integer  NOT NULL
     )`,
    `CREATE TABLE IF NOT EXISTS ${names.sessions} (
       id               text COLLATE "C" NOT NULL PRIMARY KEY,
       version          integer          NOT NULL,
       created_at       bigint           NOT NULL,
       owner_client_id  text COLLATE "C" NOT NULL,
       owner_org_id     text COLLATE "C" NOT NULL,
       owner_user_id    text COLLATE "C" NOT NULL,
       cwd              text             NULL,
       parent_session   text COLLATE "C" NULL,
       seed_length      integer          NULL,
       origin           text             NULL,
       delegation_depth integer          NULL,
       agent_preset     text             NULL,
       incarnation      uuid             NOT NULL,
       revision         bigint           NOT NULL
     )`,
    // Every read that is not by id is a read within one owner, so the index
    // leads with the scope and orders inside it.
    `CREATE INDEX IF NOT EXISTS sessions_owner
       ON ${names.sessions} (owner_client_id, owner_org_id, owner_user_id, created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS ${names.events} (
       session_id        text COLLATE "C" NOT NULL REFERENCES ${names.sessions}(id) ON DELETE CASCADE,
       seq               bigint           NOT NULL,
       type              text COLLATE "C" NOT NULL,
       time              bigint           NOT NULL,
       data              text             NOT NULL,
       source_event_seqs text             NULL,
       surface_op        text             NULL,
       ignorable         boolean          NULL,
       PRIMARY KEY (session_id, seq)
     )`,
  ]
}

/** Deadlines the boot transaction applies to itself. */
export interface BootTimeouts {
  /** Deadline for acquiring the boot advisory lock. */
  readonly schemaLockTimeoutMs: number
  /** Server-side deadline for each statement in the transaction. */
  readonly statementTimeoutMs: number
}

/**
 * Ensure and validate the schema in ONE transaction, and return the store
 * identity.
 *
 * PostgreSQL has transactional DDL, so a refusal rolls the whole thing back
 * rather than leaving half a schema behind. The transaction-scoped advisory
 * lock releases at COMMIT, ROLLBACK and connection loss, so there is no leaked
 * lock and no release step to forget.
 *
 * `CREATE SCHEMA IF NOT EXISTS` is deliberately not used: it still checks
 * CREATE on the *database* even when the schema already exists, so the common
 * deployment — schema pre-created by a DBA, the role granted only CREATE and
 * USAGE on it — would fail on every boot for a statement with nothing to do.
 * Probing first means the database-level privilege is requested only when the
 * schema genuinely has to be created.
 *
 * @param client - a single pooled connection; the whole boot runs on it.
 * @param connection - the resolved target, for diagnostics.
 * @param timeouts - the lock and statement deadlines.
 * @returns the store identity uuid recorded in the singleton row.
 */
export async function ensureSchema(
  client: SqlClient,
  connection: ResolvedConnection,
  timeouts: BootTimeouts,
): Promise<string> {
  const names = qualify(connection.schema)
  await client.query('BEGIN')
  try {
    await client.query(`SET LOCAL lock_timeout = '${Math.trunc(timeouts.schemaLockTimeoutMs)}ms'`)
    await client.query(`SET LOCAL statement_timeout = '${Math.trunc(timeouts.statementTimeoutMs)}ms'`)
    await assertServerVersion(client, connection)
    await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK_KEY])
    const probe = await client.query('SELECT to_regnamespace($1) IS NOT NULL AS present', [connection.schema])
    if ((probe.rows[0] as { present: boolean } | undefined)?.present !== true) {
      // Interpolated, not bound: a schema name cannot be a bind parameter. The
      // identifier validation at load is what makes this safe.
      await client.query(`CREATE SCHEMA "${connection.schema}"`)
    }
    for (const statement of ddl(names)) await client.query(statement)
    await client.query(
      `INSERT INTO ${names.state} (singleton, store_id, schema_version)
       VALUES (1, gen_random_uuid(), $1) ON CONFLICT (singleton) DO NOTHING`,
      [SCHEMA_VERSION],
    )
    const state = await client.query(`SELECT store_id, schema_version FROM ${names.state} WHERE singleton = 1`)
    const row = state.rows[0] as { store_id: string; schema_version: number } | undefined
    if (row === undefined) {
      throw new PostgresPersistenceError(
        `session persistence state row is missing on ${describeTarget(connection)}`, undefined,
      )
    }
    if (row.schema_version !== SCHEMA_VERSION) {
      throw new PostgresPersistenceError(
        `session persistence schema on ${describeTarget(connection)} is version ${row.schema_version}, `
        + `incompatible with this build (${SCHEMA_VERSION}); this format has no migration`,
        undefined,
      )
    }
    await client.query('COMMIT')
    return row.store_id
  } catch (error: unknown) {
    // Roll the DDL back so a refusal leaves no partial schema. A rollback that
    // itself fails must not replace the actionable cause.
    try {
      await client.query('ROLLBACK')
    } catch {
      // The original failure remains the actionable cause.
    }
    throw bootError(error, connection)
  }
}

/**
 * Refuse a server too old for the DDL, by version rather than by waiting for an
 * unknown-function error from `gen_random_uuid()`.
 */
async function assertServerVersion(client: SqlClient, connection: ResolvedConnection): Promise<void> {
  const result = await client.query("SELECT current_setting('server_version_num') AS v")
  const raw = (result.rows[0] as { v: string } | undefined)?.v
  const version = Number(raw)
  if (!Number.isInteger(version) || version < MIN_SERVER_VERSION_NUM) {
    throw new PostgresPersistenceError(
      `session persistence requires PostgreSQL ${MIN_SERVER_VERSION_NUM / 10000} or newer for its built-in `
      + `gen_random_uuid(); ${describeTarget(connection)} reports server_version_num ${String(raw)}`,
      undefined,
    )
  }
}

/**
 * Shape a boot failure. A permission refusal is the most likely first-run
 * failure and the server's own message names no remedy, so this one names the
 * grant to run.
 */
function bootError(error: unknown, connection: ResolvedConnection): Error {
  if (error instanceof PostgresPersistenceError) return error
  const code = typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined
  if (code === '42501') {
    return new PostgresPersistenceError(
      `session persistence could not create its schema: ${schemaPermissionRemedy(connection)}`,
      code,
      { cause: error },
    )
  }
  return new PostgresPersistenceError(
    `session persistence schema setup failed on ${describeTarget(connection)}`
    + `${code === undefined ? '' : ` [${code}]`}: ${error instanceof Error ? error.message : String(error)}`,
    code,
    { cause: error },
  )
}
