/**
 * PostgreSQL durable session-persistence backend. It maps each session header
 * and event to rows in a central database and delegates write-path
 * orchestration to {@link PersistenceCoordinator}. It has no independent
 * per-session artifact, so its locator returns `undefined`.
 * @module @gyaani/dsh-session-persistence-postgres
 */

import { Context } from '@gyaani/cordis'
import z from '@gyaani/schemastery'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import {
  DEFAULT_PREPARED_SESSION_CACHE_SIZE, DEFAULT_WRITE_BATCH_MAX_DELAY_MS, MAX_WRITE_BATCH_DELAY_MS,
  SessionPersistence, SessionPersistenceRevision, PersistenceCoordinator, scanStoredEvents,
  type PersistenceBackend, type SessionLocation, type SessionPersistenceSnapshot,
  type SessionInspection, type SessionPersistenceRevision as PersistenceRevision,
  type StoredPrefix, type StoredSuffix,
} from '@gyaani/dsh-session-persistence'
import type { SessionEvent, SurfaceEventType, SessionId, SessionHeader, SessionOwner, SessionPreparation } from '@gyaani/dsh-session'
import {
  APPLICATION_NAME, describeTarget, resolveConnection,
  type ResolvedConnection, type TlsMode,
} from './connection.ts'
import { mapPostgresError } from './errors.ts'
import {
  ensureSchema, qualify, rowToEvent, rowToMeta,
  type EventRow, type QualifiedNames, type SessionRow, type SqlClient,
} from './schema.ts'

export { SCHEMA_VERSION, SCHEMA_LOCK_KEY, MIN_SERVER_VERSION_NUM } from './schema.ts'
export { PostgresPersistenceError } from './errors.ts'
export type { TlsMode } from './connection.ts'

/** The event columns every read and write names, in one order. */
const EVENT_COLUMNS = 'seq, type, time, data, source_event_seqs, surface_op, ignorable'

/** Defaults sized for a managed instance shared with an application's own pool. */
const DEFAULT_MAX_CONNECTIONS = 8
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000
const DEFAULT_IDLE_TIMEOUT_MS = 30_000
const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000
const DEFAULT_SCHEMA_LOCK_TIMEOUT_MS = 15_000

/**
 * Serialize an event's optional envelope fields for SQL binding. The surface
 * fields are nullable `text` columns — null when the event has no surface
 * metadata (non-surface events, events written before surface support); the
 * ignorable marker is a nullable `boolean` column, `true` iff the envelope
 * carries `ignorable: true`.
 */
function envelopeBindings(event: SessionEvent): [string | null, string | null, boolean | null] {
  const se = event as SessionEvent<SurfaceEventType>
  return [
    se.sourceEventSeqs ? JSON.stringify(se.sourceEventSeqs) : null,
    se.surfaceOp !== undefined ? JSON.stringify(se.surfaceOp) : null,
    event.ignorable === true ? true : null,
  ]
}

/** Build the source-qualified revision shared by full and lightweight reads. */
function postgresRevision(storeIdentity: string, row: SessionRow): PersistenceRevision {
  return SessionPersistenceRevision(
    `${storeIdentity}:incarnation:${row.incarnation}:revision:${row.revision}`,
  )
}

/** Plugin configuration. */
export interface Config {
  /**
   * PostgreSQL connection URL, `postgresql://role:password@host:port/database`.
   * Never a literal in a composition file — read it from the environment. Every
   * reserved character in the password (`@ : / ? # %`) must be percent-encoded:
   * an un-encoded `@` re-splits the userinfo, and the connection is then
   * attempted against a host the URL never named.
   */
  url: string
  /**
   * Schema holding this backend's tables. A bare lower-case identifier,
   * validated at load, interpolated into every statement and never a bind
   * parameter. Never `public`, which an application database already owns.
   */
  schema?: string
  /**
   * How the connection is encrypted and the server authenticated. `verify-full`
   * (the default) is the only mode that survives an active network attacker;
   * `require` encrypts without authenticating the server; `disable` sends the
   * password in clear text and is defensible only over a loopback socket. Any
   * `sslmode` in the URL is ignored in favour of this field.
   */
  tls?: TlsMode
  /**
   * Maximum pooled connections. Budget it against the server's
   * `max_connections`, which an application sharing the instance also draws on.
   */
  maxConnections?: number
  /** Deadline for acquiring a pooled connection. */
  connectionTimeoutMs?: number
  /** Idle pooled connections are closed after this long. */
  idleTimeoutMs?: number
  /** Server-side statement deadline, applied per transaction via `SET LOCAL`. */
  statementTimeoutMs?: number
  /** Deadline for the boot-time advisory lock. */
  schemaLockTimeoutMs?: number
  /** Maximum cold Session preparations retained for history-to-resume reuse. */
  preparedSessionCacheSize?: number
  /** Fixed live-event coalescing window; not a backend completion deadline. */
  writeBatchMaxDelayMs?: number
}

/**
 * The PostgreSQL persistence backend. Load as a plugin; it registers as
 * `ctx.sessionPersistence` and (via the coordinator) installs the write-path
 * listeners. Its torn-tail marker is the seq to delete from.
 */
export class PostgresSessionPersistence extends SessionPersistence implements PersistenceBackend<number> {
  override readonly supportsRawArtifacts = false

  static inject = ['sessions']

  static Config: z<Config> = z.object({
    url: z.string().required(),
    schema: z.string().default('dsh'),
    tls: z.union(['verify-full', 'require', 'disable'] as const).default('verify-full'),
    maxConnections: z.number().step(1).min(1).default(DEFAULT_MAX_CONNECTIONS),
    connectionTimeoutMs: z.number().step(1).min(1).default(DEFAULT_CONNECTION_TIMEOUT_MS),
    idleTimeoutMs: z.number().step(1).min(0).default(DEFAULT_IDLE_TIMEOUT_MS),
    statementTimeoutMs: z.number().step(1).min(1).default(DEFAULT_STATEMENT_TIMEOUT_MS),
    schemaLockTimeoutMs: z.number().step(1).min(1).default(DEFAULT_SCHEMA_LOCK_TIMEOUT_MS),
    preparedSessionCacheSize: z.number().step(1).min(1).default(DEFAULT_PREPARED_SESSION_CACHE_SIZE),
    writeBatchMaxDelayMs: z.number().step(1).min(1).max(MAX_WRITE_BATCH_DELAY_MS)
      .default(DEFAULT_WRITE_BATCH_MAX_DELAY_MS),
  })

  /**
   * Backend label for the coordinator's dispose diagnostics. Intentionally
   * shadows cordis `Service.name` (set to `'sessionPersistence'` by the base);
   * see the JSONL backend for why this does not affect service resolution.
   */
  override readonly name = 'session-persistence-postgres'

  private readonly connection: ResolvedConnection
  private readonly names: QualifiedNames
  private readonly statementTimeoutMs: number
  private readonly pool: pg.Pool
  private storeIdentity!: string
  private ready: Promise<void>
  private coordinator: PersistenceCoordinator<number>

  constructor(ctx: Context, public config: Config) {
    super(ctx)
    // Programmatic wrappers may construct the backend without Schemastery normalization.
    const preparedSessionCacheSize = config.preparedSessionCacheSize ?? DEFAULT_PREPARED_SESSION_CACHE_SIZE
    const writeBatchMaxDelayMs = config.writeBatchMaxDelayMs ?? DEFAULT_WRITE_BATCH_MAX_DELAY_MS
    this.statementTimeoutMs = config.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS
    // Parsed once, here, at the earliest point the value is resolvable: a
    // malformed URL must fail as a configuration error, not later as an
    // unreachable host.
    this.connection = resolveConnection(config.url, config.schema ?? 'dsh', config.tls ?? 'verify-full')
    this.names = qualify(this.connection.schema)
    this.pool = new pg.Pool({
      host: this.connection.host,
      port: this.connection.port,
      database: this.connection.database,
      user: this.connection.user,
      password: this.connection.password,
      ssl: this.connection.ssl,
      application_name: APPLICATION_NAME,
      max: config.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
      connectionTimeoutMillis: config.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS,
      idleTimeoutMillis: config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
    })
    // An idle client erroring out with no listener is an unhandled 'error'
    // event, which takes the process down. The pool discards the client itself;
    // this only has to observe it.
    this.pool.on('error', (error) => {
      this.ctx.logger.warn(
        `session persistence: idle connection to ${describeTarget(this.connection)} failed: ${error.message}`,
      )
    })
    // Boot asynchronously so schema setup does not block plugin apply; every
    // storage hook awaits the same readiness promise.
    this.ready = this.boot()
    this.coordinator = new PersistenceCoordinator<number>(this.ctx, this, {
      preparedSessionCacheSize,
      writeBatchMaxDelayMs,
    })
  }

  private async boot(): Promise<void> {
    const client = await this.pool.connect().catch((error: unknown) => {
      throw mapPostgresError(error, this.connection, 'connect')
    })
    try {
      const storeId = await ensureSchema(client, this.connection, {
        schemaLockTimeoutMs: this.config.schemaLockTimeoutMs ?? DEFAULT_SCHEMA_LOCK_TIMEOUT_MS,
        statementTimeoutMs: this.statementTimeoutMs,
      })
      // A network database has no inode to derive identity from, so the stored
      // uuid alone is the store identity: unique per database and surviving
      // restarts, which is what keeps revisions from comparing equal across
      // independently backed stores.
      this.storeIdentity = `postgres:store:${storeId}`
    } finally {
      client.release()
    }
  }

  // --- SessionPersistence service API (delegated to the coordinator) ---
  //
  // These seven are a structural echo of the Service Definition's own method
  // list, so they read identically in every coordinator-backed backend. Folding
  // them into a shared base is deferred to the change that gives sessions an
  // owner: that rewrites all seven signatures at once, and extracting a base
  // now would only mean extracting it twice.
  /* jscpd:ignore-start */

  /** One database serves every session; there is no per-session artifact. */
  locate(_owner: SessionOwner, _meta: SessionHeader): SessionLocation | undefined {
    return undefined
  }

  /** No per-session artifact to point a refusal diagnostic at. */
  locateStored(_meta: SessionHeader): SessionLocation | undefined {
    return undefined
  }

  create(meta: SessionHeader): Promise<void> {
    return this.coordinator.create(meta)
  }

  append(id: SessionId, events: readonly SessionEvent[]): Promise<void> {
    return this.coordinator.append(id, events)
  }

  override prepare(owner: SessionOwner, id: SessionId, signal?: AbortSignal): Promise<SessionPreparation> {
    return this.coordinator.prepare(owner, id, signal)
  }

  load(owner: SessionOwner, id: SessionId): Promise<SessionInspection> {
    return this.coordinator.load(owner, id)
  }

  inspect(owner: SessionOwner, id: SessionId, signal?: AbortSignal): Promise<SessionInspection> {
    return this.coordinator.inspect(owner, id, signal)
  }

  readFrom(owner: SessionOwner, id: SessionId, fromSeq: number, signal?: AbortSignal): Promise<{ meta: SessionHeader; events: SessionEvent[] }> {
    return this.coordinator.readFrom(owner, id, fromSeq, signal)
  }

  /** List this owner's materialized sessions (the coordinator applies the scope). */
  list(owner: SessionOwner, signal?: AbortSignal): Promise<SessionHeader[]> {
    return this.coordinator.list(owner, signal)
  }

  /** List this owner's materialized sessions with their change tokens. */
  listSnapshots(owner: SessionOwner, signal?: AbortSignal): Promise<SessionPersistenceSnapshot[]> {
    return this.coordinator.listSnapshots(owner, signal)
  }


  // --- PersistenceBackend hooks (the PostgreSQL storage primitives) ---

  /** Read a stored prefix by id (ids are globally unique — no scope to scan). */
  loadStored(id: SessionId, signal?: AbortSignal): Promise<StoredPrefix<number> | undefined> {
    return this.readPrefix(id, signal)
  }
  /* jscpd:ignore-end */

  /** Read one row's revision without loading its events. */
  async readStoredRevision(id: SessionId, signal?: AbortSignal): Promise<PersistenceRevision | undefined> {
    signal?.throwIfAborted()
    await this.ready
    signal?.throwIfAborted()
    const row = await this.rowFor(id)
    signal?.throwIfAborted()
    return row === undefined ? undefined : postgresRevision(this.storeIdentity, row)
  }

  /**
   * Seek-capable suffix read: the primary key `(session_id, seq)` serves
   * `seq >= fromSeq` directly, so the read scales with the suffix rather than
   * the log. Over a network that is the difference between a projection cache
   * reading its tail and pulling every event of every session. Torn rows past
   * the preserved region are dropped, never repaired (non-mutating read).
   */
  async loadStoredFrom(id: SessionId, fromSeq: number, signal?: AbortSignal): Promise<StoredSuffix | undefined> {
    signal?.throwIfAborted()
    await this.ready
    signal?.throwIfAborted()
    const row = await this.rowFor(id)
    if (row === undefined) return undefined
    const events = await this.query<EventRow>(
      `SELECT ${EVENT_COLUMNS} FROM ${this.names.events} WHERE session_id = $1 AND seq >= $2 ORDER BY seq`,
      [id, fromSeq], 'suffix read',
    )
    signal?.throwIfAborted()
    const { preserved } = scanStoredEvents(events, rowToEvent, fromSeq)
    return { meta: rowToMeta(row), events: preserved }
  }

  /**
   * Read a session's row plus its ordered events into a {@link StoredPrefix}.
   * Both reads run in ONE repeatable-read transaction so the revision the
   * prefix is labelled with cannot belong to a different state than the events
   * returned with it — a concurrent appender on another host makes that a live
   * race rather than a theoretical one. The torn-tail marker is the seq from
   * which a never-committed tail must be deleted.
   */
  private async readPrefix(id: SessionId, signal?: AbortSignal): Promise<StoredPrefix<number> | undefined> {
    signal?.throwIfAborted()
    await this.ready
    signal?.throwIfAborted()
    const snapshot = await this.transaction('prefix read', async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const rows = await this.run<SessionRow>(client, `SELECT * FROM ${this.names.sessions} WHERE id = $1`, [id])
      const row = rows[0]
      if (row === undefined) return undefined
      const eventRows = await this.run<EventRow>(
        client,
        `SELECT ${EVENT_COLUMNS} FROM ${this.names.events} WHERE session_id = $1 ORDER BY seq`,
        [id],
      )
      return { row, eventRows }
    })
    signal?.throwIfAborted()
    if (snapshot === undefined) return undefined
    const { row, eventRows } = snapshot
    const { preserved, tornFrom } = scanStoredEvents(eventRows, rowToEvent)
    return {
      meta: rowToMeta(row),
      events: preserved,
      revision: postgresRevision(this.storeIdentity, row),
      ...tornFrom !== undefined ? { tornMarker: tornFrom } : {},
    }
  }

  /**
   * Durably append a batch in ONE transaction: materialize the sessions row (if
   * lazy) and INSERT every event, or roll back entirely. The transaction is the
   * atomicity and durability boundary, so a mid-batch failure leaves the stored
   * log untouched.
   *
   * The `FOR UPDATE` row lock is taken on EVERY append, not only the
   * materializing one: under the default READ COMMITTED isolation it is what
   * serializes this transaction's `MAX(seq)` read against a concurrent
   * appender, so a second writer blocks rather than interleaving. The
   * `(session_id, seq)` primary key is the second fence behind it.
   */
  async appendBatch(meta: SessionHeader, events: readonly SessionEvent[], isMaterialized: boolean): Promise<void> {
    await this.ready
    const first = events[0]
    await this.transaction('append', async (client) => {
      if (isMaterialized) {
        const locked = await this.run<{ revision: string }>(
          client, `SELECT revision FROM ${this.names.sessions} WHERE id = $1 FOR UPDATE`, [meta.id],
        )
        if (locked.length === 0) {
          throw new Error(`session ${meta.id} is marked materialized but has no stored row`)
        }
      } else {
        await this.writeRow(client, meta)
      }
      if (first !== undefined) {
        const next = await this.run<{ next: string }>(
          client, `SELECT COALESCE(MAX(seq) + 1, 0) AS next FROM ${this.names.events} WHERE session_id = $1`,
          [meta.id],
        )
        /* v8 ignore next -- a COALESCE aggregate always returns exactly one row. */
        const expected = Number(next[0]?.next ?? 0)
        if (expected !== first.seq) {
          throw new Error(
            `session ${meta.id} append is not contiguous: stored log expects seq ${expected}, batch starts at ${first.seq}`,
          )
        }
        await this.insertEvents(client, meta.id, events)
      }
      await client.query(`UPDATE ${this.names.sessions} SET revision = revision + 1 WHERE id = $1`, [meta.id])
    })
  }

  /**
   * Make a crash repair durable in ONE transaction: DELETE the torn tail (from
   * `tornMarker`) and INSERT the synthetic `closers`. After COMMIT the stored
   * rows are the balanced log.
   */
  async commitRepair(meta: SessionHeader, tornMarker: number | undefined, closers: readonly SessionEvent[]): Promise<void> {
    await this.ready
    if (tornMarker === undefined && closers.length === 0) return
    await this.transaction('repair', async (client) => {
      if (tornMarker !== undefined) {
        await client.query(
          `DELETE FROM ${this.names.events} WHERE session_id = $1 AND seq >= $2`, [meta.id, tornMarker],
        )
      }
      if (closers.length > 0) await this.insertEvents(client, meta.id, closers)
      await client.query(`UPDATE ${this.names.sessions} SET revision = revision + 1 WHERE id = $1`, [meta.id])
    })
  }

  /** Every stored session's metadata, unscoped: the physical read the coordinator narrows. */
  async listStored(signal?: AbortSignal): Promise<SessionHeader[]> {
    signal?.throwIfAborted()
    await this.ready
    signal?.throwIfAborted()
    const rows = await this.query<SessionRow>(`SELECT * FROM ${this.names.sessions}`, [], 'list')
    signal?.throwIfAborted()
    return rows.map(rowToMeta)
  }

  /** Every stored session's metadata with a source-qualified revision, unscoped. */
  async listStoredSnapshots(signal?: AbortSignal): Promise<SessionPersistenceSnapshot[]> {
    signal?.throwIfAborted()
    await this.ready
    signal?.throwIfAborted()
    const rows = await this.query<SessionRow>(`SELECT * FROM ${this.names.sessions}`, [], 'snapshot list')
    signal?.throwIfAborted()
    return rows.map(row => ({
      header: rowToMeta(row),
      revision: postgresRevision(this.storeIdentity, row),
    }))
  }

  /**
   * Drain the pool (awaited by the coordinator's dispose, post-drain). A boot
   * that never completed still leaves sockets to close, so the readiness
   * failure is absorbed here rather than leaking a connection.
   */
  async close(): Promise<void> {
    await this.ready.catch(() => undefined)
    await this.pool.end()
  }

  // --- row and statement helpers ---

  /** Fetch a session's row, or undefined if absent. */
  private async rowFor(id: SessionId): Promise<SessionRow | undefined> {
    const rows = await this.query<SessionRow>(
      `SELECT * FROM ${this.names.sessions} WHERE id = $1`, [id], 'metadata read',
    )
    return rows[0]
  }

  /** Run one statement on the pool, translating any driver failure. */
  private async query<Row>(text: string, values: readonly unknown[], operation: string): Promise<Row[]> {
    try {
      const result = await this.pool.query(text, values as unknown[])
      return result.rows as Row[]
    } catch (error: unknown) {
      throw mapPostgresError(error, this.connection, operation)
    }
  }

  /** Run one statement on a held connection; the caller owns the translation. */
  private async run<Row>(client: SqlClient, text: string, values: readonly unknown[]): Promise<Row[]> {
    const result = await client.query(text, values)
    return result.rows as Row[]
  }

  /**
   * Run `body` inside one transaction on one pooled connection, with the
   * configured server-side statement deadline. A failure rolls back and is
   * translated; the connection is always returned to the pool.
   */
  private async transaction<T>(operation: string, body: (client: SqlClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect().catch((error: unknown) => {
      throw mapPostgresError(error, this.connection, operation)
    })
    try {
      await client.query('BEGIN')
      try {
        await client.query(`SET LOCAL statement_timeout = '${Math.trunc(this.statementTimeoutMs)}ms'`)
        const value = await body(client)
        await client.query('COMMIT')
        return value
      } catch (error: unknown) {
        try {
          await client.query('ROLLBACK')
        } catch {
          // The original failure remains the actionable cause.
        }
        throw mapPostgresError(error, this.connection, operation)
      }
    } finally {
      client.release()
    }
  }

  /**
   * Insert a batch of events as ONE statement, passing seven parallel arrays
   * through `unnest` rather than one placeholder per column per row.
   *
   * The extended query protocol caps a statement at 65535 bind parameters, and
   * eight columns per event would cap a multi-row `VALUES` insert at 8191
   * events — a ceiling a long tool-heavy turn reaches, and one that would
   * surface as an opaque driver error. Seven arrays plus the session id is
   * eight parameters whatever the batch size, so the limit disappears rather
   * than being managed, and there is no chunk boundary to reason about.
   */
  private async insertEvents(client: SqlClient, id: SessionId, events: readonly SessionEvent[]): Promise<void> {
    const seqs: number[] = []
    const types: string[] = []
    const times: number[] = []
    const payloads: string[] = []
    const sourceSeqs: (string | null)[] = []
    const surfaceOps: (string | null)[] = []
    const ignorables: (boolean | null)[] = []
    for (const event of events) {
      const [source, surfaceOp, ignorable] = envelopeBindings(event)
      seqs.push(event.seq)
      types.push(event.type)
      times.push(event.time)
      payloads.push(JSON.stringify(event.data))
      sourceSeqs.push(source)
      surfaceOps.push(surfaceOp)
      ignorables.push(ignorable)
    }
    await client.query(
      `INSERT INTO ${this.names.events} (session_id, ${EVENT_COLUMNS})
       SELECT $1, u.seq, u.type, u.time, u.data, u.source_event_seqs, u.surface_op, u.ignorable
       FROM unnest($2::bigint[], $3::text[], $4::bigint[], $5::text[], $6::text[], $7::text[], $8::boolean[])
         AS u(seq, type, time, data, source_event_seqs, surface_op, ignorable)`,
      [id, seqs, types, times, payloads, sourceSeqs, surfaceOps, ignorables],
    )
  }

  /**
   * Insert-or-update a session's metadata row. The only caller is the first
   * materializing `appendBatch`, so writing the row IS the materialization (its
   * existence is the signal `list` reads).
   */
  private async writeRow(client: SqlClient, meta: SessionHeader): Promise<void> {
    await client.query(
      `INSERT INTO ${this.names.sessions}
         (id, version, created_at, owner_client_id, owner_org_id, owner_user_id,
          cwd, parent_session, seed_length, origin, delegation_depth, agent_preset, incarnation, revision)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0)
       ON CONFLICT (id) DO UPDATE SET
         version = excluded.version,
         created_at = excluded.created_at,
         cwd = excluded.cwd,
         parent_session = excluded.parent_session,
         seed_length = excluded.seed_length,
         origin = excluded.origin,
         delegation_depth = excluded.delegation_depth,
         agent_preset = excluded.agent_preset
       WHERE ${this.names.sessions}.owner_client_id = excluded.owner_client_id
         AND ${this.names.sessions}.owner_org_id = excluded.owner_org_id
         AND ${this.names.sessions}.owner_user_id = excluded.owner_user_id`,
      [
        meta.id,
        meta.version,
        meta.createdAt,
        meta.owner.clientId,
        meta.owner.organizationId,
        meta.owner.userId,
        meta.cwd ?? null,
        meta.parentSession ?? null,
        meta.seedLength ?? null,
        meta.origin ?? null,
        meta.delegationDepth ?? null,
        meta.agentPreset ?? null,
        randomUUID(),
      ],
    )
  }
}

export default PostgresSessionPersistence
