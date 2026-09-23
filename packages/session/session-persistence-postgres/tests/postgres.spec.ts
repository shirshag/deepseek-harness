/**
 * The PostgreSQL backend's behaviour suite, run against a REAL server.
 *
 * There is no fake driver. A storage backend's whole contract is what the
 * server does with the statements it is sent — isolation, lock ordering, bind
 * parameter limits, collation, 64-bit decoding — and a hand-written double
 * answers those questions by assumption rather than by observation. So the
 * suite self-skips when `DSH_TEST_POSTGRES_URL` is unset, exactly as the
 * end-to-end lane self-skips without an API key, and the coverage gate exempts
 * the server-dependent sources under the same condition (vitest.config.ts).
 *
 * Set:
 *   DSH_TEST_POSTGRES_URL     the connection URL; the password percent-encoded
 *   DSH_TEST_POSTGRES_SCHEMA  the schema to use, default `dsh_test`
 *   DSH_TEST_POSTGRES_TLS     verify-full (default), require, or disable
 *
 * The suite owns its schema and truncates it between fixtures, so it can be
 * pointed at a shared instance without touching real session rows.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@gyaani/cordis'
import pg from 'pg'
import SessionStore, { SessionId } from '@gyaani/dsh-session'
import type { SessionEvent } from '@gyaani/dsh-session'
import PostgresSessionPersistence, { PostgresPersistenceError, SCHEMA_VERSION } from '@gyaani/dsh-session-persistence-postgres'
import { ensureSchema, qualify, type SqlClient } from '../src/schema.ts'
import { resolveConnection, type TlsMode } from '../src/connection.ts'
import FixedSessionOwner from '@gyaani/dsh-session-owner-fixed'
import { CONTRACT_OWNER, CONTRACT_OWNER_CONFIG, runPersistenceContract, meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'
import { runCoordinatorContract, type CoordinatorFixture } from '../../session-persistence/tests/coordinator-contract.ts'

// The shared contracts were written against local storage, where an append is
// a syscall. Here each one is a network round trip, and the cases that write a
// whole log make hundreds: the default per-test deadline expires on latency
// rather than on anything the backend did. Raised for this file only.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const url = process.env.DSH_TEST_POSTGRES_URL
const schema = process.env.DSH_TEST_POSTGRES_SCHEMA ?? 'dsh_test'
const tls = (process.env.DSH_TEST_POSTGRES_TLS ?? 'verify-full') as TlsMode

// `describe.skip` still needs a body, so the whole suite is guarded once here
// rather than per block; an unset URL leaves one skipped placeholder behind.
if (url === undefined) {
  describe.skip('PostgresSessionPersistence (set DSH_TEST_POSTGRES_URL to run)', () => {
    it('is skipped without a server', () => { expect(true).toBe(true) })
  })
} else {
  runSuite(url)
}

function runSuite(connectionUrl: string): void {
  const connection = resolveConnection(connectionUrl, schema, tls)
  const names = qualify(schema)
  const config = { url: connectionUrl, schema, tls, writeBatchMaxDelayMs: 1 }

  /** A pool used only by the suite itself, for setup and direct inspection. */
  const admin = new pg.Pool({
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    password: connection.password,
    ssl: connection.ssl,
    max: 4,
  })
  admin.on('error', () => { /* the suite's own pool; a dropped idle client is not a failure */ })

  afterAll(async () => { await admin.end() })

  /** Empty the suite's schema. `sessions` cascades to `events`. */
  async function reset(): Promise<void> {
    const present = await admin.query('SELECT to_regclass($1) IS NOT NULL AS present', [`${schema}.sessions`])
    if ((present.rows[0] as { present: boolean }).present) {
      await admin.query(`TRUNCATE ${names.sessions} CASCADE`)
    }
  }

  /** Mount the backend on a fresh context over the shared schema. */
  async function mount(): Promise<{ ctx: Context; dispose: () => Promise<void> }> {
    const ctx = new Context()
    await ctx.plugin(FixedSessionOwner, CONTRACT_OWNER_CONFIG)
    await ctx.plugin(SessionStore)
    const fiber = await ctx.plugin(PostgresSessionPersistence, config)
    return { ctx, dispose: async () => { await fiber.dispose() } }
  }

  // The same backend-agnostic contracts the other backends are held to. Running
  // them here is what pins identical semantics across storage media.
  runPersistenceContract('postgres', async () => {
    await reset()
    const { ctx, dispose } = await mount()
    return { persistence: ctx.sessionPersistence, dispose }
  })

  runCoordinatorContract('postgres', async (): Promise<CoordinatorFixture> => {
    await reset()
    return {
      mount: async ctx => await ctx.plugin(PostgresSessionPersistence, config),
      corruptTail: async (id) => {
        // A row past the committed region whose payload does not parse: the
        // shared torn-tail scan locates the boundary and the coordinator
        // repairs from it.
        const next = await admin.query(
          `SELECT COALESCE(MAX(seq) + 1, 0) AS next FROM ${names.events} WHERE session_id = $1`, [id],
        )
        await admin.query(
          `INSERT INTO ${names.events} (session_id, seq, type, time, data) VALUES ($1, $2, 'assistant/chunk', 1, '{')`,
          [id, (next.rows[0] as { next: string }).next],
        )
      },
      cleanup: reset,
    }
  })

  describe('PostgresSessionPersistence: storage mechanics', () => {
    beforeEach(reset)

    it('has no independent per-session artifact', async () => {
      const { ctx, dispose } = await mount()
      expect(ctx.sessionPersistence.locate(CONTRACT_OWNER, meta('pg-locate'))).toBeUndefined()
      await dispose()
    })

    it('stores the payload verbatim, preserving key order and duplicate-looking text', async () => {
      // The payload column is `text`, not `jsonb`, precisely for this: `jsonb`
      // reorders keys and re-serializes numbers, and the contract is a verbatim
      // round trip.
      const { ctx, dispose } = await mount()
      const m = meta('pg-verbatim')
      const data = { z: 1, a: { nested: 'value' }, big: 1e21, text: 'ünï\u0000code' }
      await ctx.sessionPersistence.create(m)
      await ctx.sessionPersistence.append(m.id, [
        { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
        { type: 'assistant/chunk', seq: 1, time: 2, data: data as never },
        { type: 'turn/end', seq: 2, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
      ])
      const stored = await admin.query(`SELECT data FROM ${names.events} WHERE session_id = $1 AND seq = 1`, [m.id])
      expect((stored.rows[0] as { data: string }).data).toBe(JSON.stringify(data))
      await dispose()
    })

    it('refuses a non-contiguous batch inside the transaction, leaving the log untouched', async () => {
      const { ctx, dispose } = await mount()
      const m = meta('pg-contiguous')
      await ctx.sessionPersistence.create(m)
      await ctx.sessionPersistence.append(m.id, oneTurnLog())
      const backend = ctx.sessionPersistence as PostgresSessionPersistence
      await expect(backend.appendBatch(m, [
        { type: 'turn/start', seq: 99, time: 1, data: { turn: 2 } },
      ], true)).rejects.toThrow(/append is not contiguous: stored log expects seq 6, batch starts at 99/)
      const count = await admin.query(`SELECT count(*)::int AS n FROM ${names.events} WHERE session_id = $1`, [m.id])
      expect((count.rows[0] as { n: number }).n).toBe(6)
      await dispose()
    })

    it('refuses an append claiming a materialized row that is not there', async () => {
      const { ctx, dispose } = await mount()
      const m = meta('pg-phantom')
      const backend = ctx.sessionPersistence as PostgresSessionPersistence
      await expect(backend.appendBatch(m, oneTurnLog(), true))
        .rejects.toThrow(/marked materialized but has no stored row/)
      await dispose()
    })

    it('appends a batch far past the 65535 bind-parameter ceiling in one statement', async () => {
      // Eight columns per event would cap a multi-row VALUES insert at 8191
      // events. The unnest array form is eight parameters whatever the batch
      // size, so the ceiling is removed rather than managed — and this asserts
      // it against the server's real protocol limit, not against a double's.
      const { ctx, dispose } = await mount()
      const m = meta('pg-large-batch')
      const events: SessionEvent[] = [{ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }]
      for (let seq = 1; seq <= 9000; seq++) {
        events.push({ type: 'assistant/chunk', seq, time: seq + 1, data: { text: `c${seq}` } as never })
      }
      events.push({ type: 'turn/end', seq: 9001, time: 9002, data: { turn: 1, reason: { kind: 'completed' } } })
      await ctx.sessionPersistence.create(m)
      await ctx.sessionPersistence.append(m.id, events)
      const count = await admin.query(`SELECT count(*)::int AS n FROM ${names.events} WHERE session_id = $1`, [m.id])
      expect((count.rows[0] as { n: number }).n).toBe(9002)
      await dispose()
    })

    it('serializes two concurrent appends: exactly one wins and the log stays contiguous', async () => {
      // The FOR UPDATE row lock is what serializes the MAX(seq) read under READ
      // COMMITTED; the (session_id, seq) primary key is the fence behind it.
      const { ctx, dispose } = await mount()
      const m = meta('pg-concurrent')
      await ctx.sessionPersistence.create(m)
      await ctx.sessionPersistence.append(m.id, oneTurnLog())
      const backend = ctx.sessionPersistence as PostgresSessionPersistence
      const batch = (turn: number): SessionEvent[] => [
        { type: 'turn/start', seq: 6, time: turn, data: { turn } },
        { type: 'turn/end', seq: 7, time: turn + 1, data: { turn, reason: { kind: 'completed' } } },
      ]
      const results = await Promise.allSettled([
        backend.appendBatch(m, batch(2), true),
        backend.appendBatch(m, batch(3), true),
      ])
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
      const count = await admin.query(`SELECT count(*)::int AS n FROM ${names.events} WHERE session_id = $1`, [m.id])
      expect((count.rows[0] as { n: number }).n).toBe(8)
      await dispose()
    })

    it('compares session ids by bytes: a case-differing id is a different session', async () => {
      // COLLATE "C" pins this. A database created with a case-insensitive or
      // nondeterministic default collation would otherwise match across ids —
      // and after the owner columns land, across users.
      const { ctx, dispose } = await mount()
      const lower = meta('pg-case')
      const upper = meta('PG-CASE')
      await ctx.sessionPersistence.create(lower)
      await ctx.sessionPersistence.append(lower.id, oneTurnLog())
      await ctx.sessionPersistence.create(upper)
      await ctx.sessionPersistence.append(upper.id, oneTurnLog())
      const rows = await admin.query(`SELECT id FROM ${names.sessions} WHERE id = $1`, ['pg-case'])
      expect(rows.rowCount).toBe(1)
      expect((await ctx.sessionPersistence.list(CONTRACT_OWNER)).map(h => h.id).sort()).toEqual(['PG-CASE', 'pg-case'])
      await dispose()
    })

    it('reads a suffix by seq rather than the whole log', async () => {
      const { ctx, dispose } = await mount()
      const m = meta('pg-suffix')
      await ctx.sessionPersistence.create(m)
      await ctx.sessionPersistence.append(m.id, oneTurnLog())
      const suffix = await ctx.sessionPersistence.readFrom(CONTRACT_OWNER, m.id, 3)
      expect(suffix.events.map(e => e.seq)).toEqual([3, 4, 5])
      expect(await ctx.sessionPersistence.readFrom(CONTRACT_OWNER, SessionId('pg-absent'), 0).then(() => 'resolved', () => 'rejected'))
        .toBe('rejected')
      await dispose()
    })

    it('gives independently backed stores different revision identities', async () => {
      const { ctx, dispose } = await mount()
      const m = meta('pg-revision')
      await ctx.sessionPersistence.create(m)
      await ctx.sessionPersistence.append(m.id, oneTurnLog())
      const [snapshot] = await ctx.sessionPersistence.listSnapshots(CONTRACT_OWNER)
      expect(snapshot?.revision).toMatch(/^postgres:store:[0-9a-f-]{36}:incarnation:[0-9a-f-]{36}:revision:\d+$/)
      await dispose()
    })

    it('observes an idle connection failure instead of letting it take the process down', async () => {
      // An 'error' event on a pool with no listener is an unhandled error event.
      const { ctx, dispose } = await mount()
      const pool = (ctx.sessionPersistence as unknown as { pool: pg.Pool }).pool
      expect(() => pool.emit('error', new Error('idle client died'), undefined as never)).not.toThrow()
      await dispose()
    })
  })


  describe('boot', () => {
    beforeEach(reset)

    const TIMEOUTS = { schemaLockTimeoutMs: 15_000, statementTimeoutMs: 30_000 }

    interface QueryResult { rows: unknown[]; rowCount: number | null }

    /**
     * A real connection with one statement intercepted. The server stays the
     * substrate; only the branch under test is forced, because a refusal a
     * shared instance cannot be made to produce is still a refusal the harness
     * has to shape correctly.
     */
    function intercept(
      client: SqlClient,
      hook: (text: string, run: () => Promise<QueryResult>) => Promise<QueryResult>,
    ): SqlClient {
      return { query: (text, values) => hook(text, () => client.query(text, values)) }
    }

    async function withClient<T>(body: (client: SqlClient) => Promise<T>): Promise<T> {
      const client = await admin.connect()
      try {
        return await body(client)
      } finally {
        client.release()
      }
    }

    it('ensures the schema once and keeps returning the same store identity', async () => {
      const storeId = await withClient(client => ensureSchema(client, connection, TIMEOUTS))
      expect(storeId).toMatch(/^[0-9a-f-]{36}$/)
      expect(await withClient(client => ensureSchema(client, connection, TIMEOUTS))).toBe(storeId)
    })

    it('creates an absent schema and leaves a present one alone', async () => {
      // `CREATE SCHEMA IF NOT EXISTS` would still demand CREATE on the DATABASE
      // even with nothing to do, so the probe is what lets a role holding only
      // CREATE and USAGE on its own schema boot at all.
      await admin.query('DROP SCHEMA IF EXISTS dsh_probe CASCADE')
      const target = { ...connection, schema: 'dsh_probe' }
      const creates: string[] = []
      const watch = (client: SqlClient): SqlClient => intercept(client, async (text, run) => {
        if (text.startsWith('CREATE SCHEMA')) creates.push(text)
        return await run()
      })
      await withClient(client => ensureSchema(watch(client), target, TIMEOUTS))
      expect(creates).toHaveLength(1)
      await withClient(client => ensureSchema(watch(client), target, TIMEOUTS))
      expect(creates).toHaveLength(1)
      await admin.query('DROP SCHEMA IF EXISTS dsh_probe CASCADE')
    })

    it('refuses a stored schema version it was not built for', async () => {
      await withClient(client => ensureSchema(client, connection, TIMEOUTS))
      await admin.query(`UPDATE ${names.state} SET schema_version = $1 WHERE singleton = 1`, [SCHEMA_VERSION + 1])
      try {
        await expect(withClient(client => ensureSchema(client, connection, TIMEOUTS)))
          .rejects.toThrow(/incompatible with this build/)
      } finally {
        await admin.query(`UPDATE ${names.state} SET schema_version = $1 WHERE singleton = 1`, [SCHEMA_VERSION])
      }
    })

    it('rolls the whole boot back on refusal, leaving no partial schema behind', async () => {
      // PostgreSQL has transactional DDL, which is what makes this possible at
      // all: a refusal must not leave half a schema for the next boot to find.
      await admin.query('DROP SCHEMA IF EXISTS dsh_rollback CASCADE')
      const target = { ...connection, schema: 'dsh_rollback' }
      await expect(withClient(client => ensureSchema(
        intercept(client, async (text, run) => {
          if (!text.startsWith('INSERT INTO')) return await run()
          throw Object.assign(new Error('disk full'), { code: '53100' })
        }),
        target, TIMEOUTS,
      ))).rejects.toThrow(/\[53100\]: disk full/)
      const present = await admin.query('SELECT to_regnamespace($1) IS NOT NULL AS present', ['dsh_rollback'])
      expect((present.rows[0] as { present: boolean }).present).toBe(false)
    })

    it('refuses when the state row is gone after the insert believed it had ensured one', async () => {
      await withClient(client => ensureSchema(client, connection, TIMEOUTS))
      await expect(withClient(client => ensureSchema(
        intercept(client, async (text, run) => {
          const result = await run()
          // A concurrent transaction can delete the row between the insert and
          // the read, so the read is the check that matters.
          if (text.startsWith('INSERT INTO')) await admin.query(`DELETE FROM ${names.state}`)
          return result
        }),
        connection, TIMEOUTS,
      ))).rejects.toThrow(/state row is missing/)
    })

    it('refuses a server too old for its own gen_random_uuid()', async () => {
      await expect(withClient(client => ensureSchema(
        intercept(client, async (text, run) => text.includes('server_version_num')
          ? { rows: [{ v: '120000' }], rowCount: 1 }
          : await run()),
        connection, TIMEOUTS,
      ))).rejects.toThrow(/requires PostgreSQL 13 or newer/)
    })

    it('refuses a server whose version setting reads back as nothing', async () => {
      await expect(withClient(client => ensureSchema(
        intercept(client, async (text, run) => text.includes('server_version_num')
          ? { rows: [], rowCount: 0 }
          : await run()),
        connection, TIMEOUTS,
      ))).rejects.toThrow(/server_version_num undefined/)
    })

    it('answers a permission refusal with the grant to run', async () => {
      // The server says only "permission denied for schema", which names no
      // remedy — and this is the most likely first-run failure.
      const target = { ...connection, schema: 'dsh_absent' }
      await admin.query('DROP SCHEMA IF EXISTS dsh_absent CASCADE')
      await expect(withClient(client => ensureSchema(
        intercept(client, async (text, run) => {
          if (!text.startsWith('CREATE SCHEMA')) return await run()
          throw Object.assign(new Error('permission denied for database'), { code: '42501' })
        }),
        target, TIMEOUTS,
      ))).rejects.toThrow(/CREATE SCHEMA IF NOT EXISTS dsh_absent AUTHORIZATION/)
    })

    it('describes a boot failure that is not even an Error', async () => {
      // A driver or a pooler can reject with a plain value; the diagnostic must
      // still name the target rather than printing nothing useful.
      await expect(withClient(client => ensureSchema(
        intercept(client, async (text, run) => {
          if (!text.startsWith('CREATE TABLE')) return await run()
          throw 'the pooler closed the channel'
        }),
        connection, TIMEOUTS,
      ))).rejects.toThrow(/schema setup failed on .*: the pooler closed the channel/)
    })

    it('fails the load on a malformed URL, before any connection is attempted', async () => {
      const ctx = new Context()
      await ctx.plugin(FixedSessionOwner, CONTRACT_OWNER_CONFIG)
      await ctx.plugin(SessionStore)
      await expect(ctx.plugin(PostgresSessionPersistence, { ...config, url: 'mysql://u:p@h/db' }))
        .rejects.toThrow(/must use the postgresql: or postgres: protocol/)
    })

    it('fails the load on a schema name that is not a bare identifier', async () => {
      const ctx = new Context()
      await ctx.plugin(FixedSessionOwner, CONTRACT_OWNER_CONFIG)
      await ctx.plugin(SessionStore)
      await expect(ctx.plugin(PostgresSessionPersistence, { ...config, schema: 'dsh"; DROP TABLE sessions --' }))
        .rejects.toThrow(/not a bare lower-case identifier/)
    })

    it('reports an unreachable server as a translated error, not a driver stack', async () => {
      const ctx = new Context()
      await ctx.plugin(FixedSessionOwner, CONTRACT_OWNER_CONFIG)
      await ctx.plugin(SessionStore)
      const fiber = await ctx.plugin(PostgresSessionPersistence, {
        ...config,
        url: `postgresql://${connection.user}:x@127.0.0.1:1/${connection.database}`,
        tls: 'disable',
        connectionTimeoutMs: 2000,
      })
      await expect(ctx.sessionPersistence.list(CONTRACT_OWNER)).rejects.toBeInstanceOf(PostgresPersistenceError)
      await fiber.dispose()
    })
  })
  describe('edges the coordinator does not drive', () => {
    beforeEach(reset)

    it('prepares a cold session for resume', async () => {
      const first = await mount()
      const m = meta('pg-prepare', '/w')
      await first.ctx.sessionPersistence.create(m)
      await first.ctx.sessionPersistence.append(m.id, oneTurnLog())
      await first.dispose()

      const second = await mount()
      const prepared = await second.ctx.sessionPersistence.prepare(CONTRACT_OWNER, m.id)
      expect(prepared.session.id).toBe(m.id)
      prepared[Symbol.dispose]()
      await second.dispose()
    })

    it('reports no revision for an absent session', async () => {
      const { ctx, dispose } = await mount()
      const backend = ctx.sessionPersistence as PostgresSessionPersistence
      expect(await backend.readStoredRevision(SessionId('pg-never-stored'))).toBeUndefined()
      await dispose()
    })

    it('materializes on an empty batch without touching the event log', async () => {
      // The coordinator never sends one, but the hook is public and the
      // materialize half must still be the durable half.
      const { ctx, dispose } = await mount()
      const backend = ctx.sessionPersistence as PostgresSessionPersistence
      const m = meta('pg-empty-batch')
      await backend.appendBatch(m, [], false)
      expect((await backend.list(CONTRACT_OWNER)).map(h => h.id)).toContain(m.id)
      await dispose()
    })

    it('does no work when a repair has neither a torn tail nor closers', async () => {
      const { ctx, dispose } = await mount()
      const backend = ctx.sessionPersistence as PostgresSessionPersistence
      const m = meta('pg-noop-repair')
      await backend.appendBatch(m, oneTurnLog(), false)
      const before = await backend.readStoredRevision(m.id)
      await backend.commitRepair(m, undefined, [])
      // A revision bump would tell every reader the log changed when it did not.
      expect(await backend.readStoredRevision(m.id)).toBe(before)
      await dispose()
    })

    it('translates a statement failure on the pool, not only inside a transaction', async () => {
      const { ctx, dispose } = await mount()
      // Boot runs off the apply path, so `plugin` resolves before the schema
      // is ensured; one completed call is what proves it has settled, and
      // without it the boot's own CREATE TABLE races the DROP below.
      expect(await ctx.sessionPersistence.list(CONTRACT_OWNER)).toEqual([])
      await admin.query(`DROP TABLE ${names.events}, ${names.sessions}`)
      try {
        await expect(ctx.sessionPersistence.list(CONTRACT_OWNER)).rejects.toThrow(/session persistence list failed on .*\[42P01\]/)
      } finally {
        await dispose()
        // Leave the schema as the next fixture expects to find it.
        await (await mount()).dispose()
      }
    })

    it('translates a failure to acquire a connection for a transaction', async () => {
      const { ctx, dispose } = await mount()
      const backend = ctx.sessionPersistence as PostgresSessionPersistence
      await backend.close()
      await expect(backend.appendBatch(meta('pg-after-close'), oneTurnLog(), false))
        .rejects.toBeInstanceOf(PostgresPersistenceError)
      await dispose()
    })

    it('applies its own defaults when constructed without schemastery normalization', async () => {
      // Programmatic wrappers build the backend directly, so every `?? DEFAULT`
      // is a real path rather than a formality.
      const ctx = new Context()
      await ctx.plugin(FixedSessionOwner, CONTRACT_OWNER_CONFIG)
      await ctx.plugin(SessionStore)
      const backend = new PostgresSessionPersistence(ctx, { url: connectionUrl, schema, tls })
      expect(await backend.list(CONTRACT_OWNER)).toBeInstanceOf(Array)
      await backend.close()
    })

    it('defaults an omitted schema and TLS mode without reaching the database', async () => {
      // Asserted through the diagnostic rather than through a connection: the
      // default TLS mode authenticates the server, so this target's self-signed
      // certificate refuses the handshake before any statement — which is the
      // point. Nothing is created in the default `dsh` schema.
      const ctx = new Context()
      await ctx.plugin(FixedSessionOwner, CONTRACT_OWNER_CONFIG)
      await ctx.plugin(SessionStore)
      const backend = new PostgresSessionPersistence(ctx, { url: connectionUrl })
      await expect(backend.list(CONTRACT_OWNER)).rejects.toThrow(/schema "dsh"\)/)
      await backend.close()
    })
  })

}
