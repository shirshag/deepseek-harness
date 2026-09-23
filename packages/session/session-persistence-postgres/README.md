# @gyaani/dsh-session-persistence-postgres

English | [中文](README.zh.md)

A PostgreSQL durable session-persistence backend — a `SessionPersistence` provider ([session persistence](../../../.agents/notes/implemented/architecture/2026-06-14-session-persistence.md)) satisfying the same contract as the JSONL and SQLite backends (append-only, contiguous-seq, lazy materialization, interrupted-turn close on load), expressed over rows in a central database rather than bytes on the host's own disk.

The difference that matters is not the dialect. The other two backends store sessions on the machine that serves them, so a session belongs to a host; this one stores them in a database several hosts can reach, so a session belongs to the store. Everything below that reads as paranoia — one transaction per append, a row lock taken on every write, a store identity that survives a restart — is what that change costs. Decision record: [the central session store Agent Note](../../../.agents/notes/implemented/architecture/2026-09-23-postgres-session-store.md).

`locate(meta)` returns `undefined`: all sessions share one database, so there is no honest independent per-session transcript path.

## Storage model

Each `SessionEvent` maps 1:1 onto a row in an `events` table `(session_id, seq, type, time, data, source_event_seqs, surface_op, ignorable)`, with `(session_id, seq)` as the primary key and an `ON DELETE CASCADE` reference to `sessions`. Out-of-log metadata (`SessionHeader`), a per-materialization incarnation id and a monotonic per-log revision live in a `sessions` row. A singleton `persistence_state` row carries the immutable store id and the layout version, with `CHECK (singleton = 1)` making the single-row rule a constraint rather than a convention. A `sessions` row is written only by the first `append` — its existence is the lazy-materialization signal, so `list` reports exactly the sessions that have one.

Four column choices differ from a direct port of the SQLite layout, each because the naive answer is wrong here:

- **`data text`, not `jsonb`.** `jsonb` reorders object keys, drops duplicates and re-serializes numbers; `json` preserves the text but still validates and rejects input that survives `JSON.stringify`. The contract is the payload verbatim, so the column is `text` and the 1 GB per-value limit is the only ceiling.
- **`bigint` epoch milliseconds, not `timestamptz`.** `createdAt`, `time` and `seq` are non-negative safe integers. A timestamp round trip re-quantizes to microseconds and adds a timezone question with no right answer.
- **`COLLATE "C"` on every identifier column.** PostgreSQL's default collation is already case- and pad-sensitive, so this is not fixing an unsafe default: it pins comparison to byte equality, so a database created with a nondeterministic or case-insensitive default collation cannot quietly widen an id match. The check becomes load-bearing once sessions carry an owner.
- **`uuid`, not a char column.** `gen_random_uuid()` is built in from PostgreSQL 13, so the store identity needs no extension and no `CREATE EXTENSION` privilege. The backend asserts the server version at boot rather than waiting for an unknown-function error.

### `bigint` arrives as a string

The driver decodes `int8` to a JavaScript **string**, deliberately, so that precision loss is a decision rather than an accident — and it types result rows as `any`, so the compiler catches nothing. Every `bigint` column therefore passes through one asserting converter that refuses anything outside the non-negative safe-integer range. `pg.types.setTypeParser` is not used: it mutates a process-global registry shared with every other consumer of the driver in the graph.

## Contract semantics over rows

- **Append is one transaction.** `appendBatch` materializes the `sessions` row (when still lazy), asserts the contiguous-seq contract against the stored `MAX(seq)`, inserts every event and bumps the revision, or rolls back entirely. The `SELECT … FOR UPDATE` row lock is taken on **every** append, not only the materializing one: under the default READ COMMITTED isolation that lock is what serializes this transaction's `MAX(seq)` read against a concurrent appender, and the `(session_id, seq)` primary key is the fence behind it. Two writers therefore block or collide; they never interleave.
- **One statement per batch, whatever its size.** Events are inserted through `unnest` over seven parallel arrays rather than one placeholder per column per row. The extended query protocol caps a statement at 65535 bind parameters, and eight columns per event would cap a multi-row `VALUES` insert at 8191 events — a ceiling a long tool-heavy turn reaches, surfacing as an opaque driver error. Eight parameters whatever the batch size removes the limit instead of managing it, and leaves no chunk boundary to reason about.
- **A prefix read is one repeatable-read transaction.** The metadata row and the event rows are read together, so the revision a prefix is labelled with cannot describe a different state than the events returned beside it. With another host appending, that is a live race rather than a theoretical one.
- **Suffix reads seek.** `readFrom` is served by `WHERE session_id = $1 AND seq >= $2` straight off the primary key. Over a network the alternative is pulling every event of every session to serve a projection cache's tail read.
- **Lazy materialization** and **interrupted-turn close on load** follow the shared [crash-recovery contract](../../../.agents/notes/implemented/architecture/2026-06-14-session-persistence.md), through the same coordinator and the same torn-tail scan the row-shaped backends share.
- **Revisions** are `postgres:store:<uuid>:incarnation:<uuid>:revision:<n>`. A network database has no inode, so the stored `store_id` alone is the store identity — unique per database and surviving restarts, which is what keeps revisions from comparing equal across independently backed stores.

## Boot: one transaction, one advisory lock

PostgreSQL has transactional DDL, so the whole of schema setup is atomic: probe the schema, create it when absent, ensure the three tables and the index, insert the singleton state row, and read back the store id and layout version. A version the build was not written for refuses loudly naming both versions, and because the refusal rolls back, it leaves no partial schema for the next boot to find. There is no migration and no in-place upgrade.

A transaction-scoped advisory lock serializes concurrent boots — it releases at `COMMIT`, `ROLLBACK` and connection loss, so there is no leaked lock and no release step to forget. Without it concurrent `CREATE TABLE IF NOT EXISTS` statements can still raise a unique violation on the system catalogue.

`CREATE SCHEMA IF NOT EXISTS` is deliberately **not** used. It still checks `CREATE` on the *database* even when the schema already exists, so the common deployment — schema pre-created by a DBA, the role granted only `CREATE, USAGE` on it — would fail `42501` on every boot for a statement that had nothing to do. Probing with `to_regnamespace` first means the database-level privilege is asked for only when the schema genuinely has to be created.

Every statement names its schema explicitly rather than relying on a per-connection `search_path`. A connection pooler in transaction mode hands out a different backend connection per transaction, so that setting would silently stop applying against exactly the managed deployments this backend targets. The schema name is validated as a bare lower-case identifier at load, which is what makes interpolating it safe — it cannot be a bind parameter.

## Configuration (schemastery)

```ts
interface Config {
  url: string                      // postgresql://role:password@host:port/database — required, no default
  schema?: string                  // bare lower-case identifier; default 'dsh', never 'public'
  tls?: 'verify-full' | 'require' | 'disable'   // default 'verify-full'
  maxConnections?: number          // default 8
  connectionTimeoutMs?: number     // default 10_000
  idleTimeoutMs?: number           // default 30_000
  statementTimeoutMs?: number      // default 30_000
  schemaLockTimeoutMs?: number     // default 15_000
  preparedSessionCacheSize?: number  // positive integer; default 5
  writeBatchMaxDelayMs?: number      // positive integer; default 200; maximum 2_147_483_647
}
```

`url` carries a password, so it comes from the environment and never from a literal in a composition file:

```yml
config:
  url: !!js process.env.DSH_SESSION_DB_URL
  schema: dsh
```

**The URL is parsed here, once, with WHATWG semantics, and the driver is handed the decoded components.** That is the safer of the two parsers: WHATWG ends the userinfo at the *last* `@` in the authority and encodes what it finds there, so a password containing `@` or `:` round-trips intact, while the libpq-shaped connection-string parsers split at the *first* `@` and quietly turn the rest of the password into a hostname — a failure whose error names a host the URL never contained. What no URL can absorb is `/`, `?` or `#`, which end the authority, and a bare `%`, which begins an escape: percent-encode those four in a password. A malformed URL, an absent password, a foreign protocol and a bad escape each fail at load with a message naming the rule, and no diagnostic anywhere in this package prints the password or the URL — the error mapper names role, host, port, database and schema only.

**`tls` is the only TLS control, and any `sslmode` in the URL is ignored.** The driver's own mapping reads `sslmode=require` as a configuration that does *not* verify the server certificate, which is weaker than the name implies. `verify-full` (the default) encrypts and authenticates the server against the trust store, and is the only mode that survives an active network attacker. `require` encrypts without authenticating, so any proxy able to answer the connection reads and rewrites every statement; it exists for servers whose certificate the trust store cannot verify. `disable` sends the password and every statement in clear text and is defensible only over a loopback socket. Under `verify-full` an SNI server name is sent only for a named host: RFC 6066 forbids an IP literal there, and Node warns and will eventually ignore one, so passing an address through would look like it pinned the server's identity while pinning nothing. Verifying against an address still works, through the certificate's IP subject-alternative names.

`maxConnections` is budgeted rather than defaulted large: on an instance shared with an application, the harness's pool competes for the same `max_connections`.

## Deployment

The role must be able to create objects in its schema. From PostgreSQL 15 the `public` schema grants `CREATE` to nobody by default, and `CREATE SCHEMA` needs `CREATE` on the database, so the harness cannot bootstrap that privilege for itself. One DBA step, run once:

```sql
CREATE SCHEMA IF NOT EXISTS dsh AUTHORIZATION aiwb_app;
-- or, when the schema is pre-created by someone else:
GRANT CREATE, USAGE ON SCHEMA dsh TO aiwb_app;
```

A `42501` at boot is answered with a named error quoting exactly that grant, because the server's own message is "permission denied for schema" and names no remedy — and this is the most likely first-run failure.

Prefer `127.0.0.1` over `localhost` for a same-host server: `localhost` resolves to `::1` first on Windows and on dual-stack Linux, while a default installation listens only on `127.0.0.1`. The symptom is `ECONNREFUSED ::1:5432`, and the `08006` mapping repeats the advice.

## Tests

There is no fake driver. A storage backend's contract *is* what a real server does with the statements it is sent — isolation, lock ordering, the bind-parameter ceiling, collation, 64-bit decoding — and a hand-written double answers those questions by assumption rather than by observation. The behaviour suite therefore runs against a real server and self-skips without `DSH_TEST_POSTGRES_URL`, exactly as the end-to-end lane self-skips without an API key; the per-file coverage gate exempts the two server-dependent sources under that same condition and applies in full when the variable is set. The pure modules (URL and schema validation, error translation, the invariant companion) are gated on every host.

```sh
DSH_TEST_POSTGRES_URL='postgresql://aiwb_app:…@host:5432/aiwb_db' \
  DSH_TEST_POSTGRES_SCHEMA=dsh_test \
  pnpm vitest run packages/session/session-persistence-postgres
```

The suite owns its schema and truncates it between fixtures, so it can be pointed at a shared instance without touching real session rows. It runs both backend-agnostic contracts the other backends are held to, plus the mechanics only a server can answer: a batch past the bind-parameter ceiling, two concurrent appends where exactly one wins, a case-differing id that does not match, a verbatim payload round trip, and a boot refusal that rolls back leaving no schema behind.

## Model Experience

### Resumed conversation history

#### What the model sees

Row storage contributes no live prompt or schema. Loading restores the same surface history as the other backends and preserves prior headers for reconstruction; the new loop composes its current envelope. Recovery balances an assistant request without a durable call with `TOOL_NOT_STARTED`; a durable call without a result becomes `TOOL_OUTCOME_UNKNOWN`, which tells the model to retry only read-only or idempotent work and to verify possible side effects or ask the user. Row metadata and raw chunks are not messages.

#### Token effect

Zero live-request tokens. Resume restores retained history and pays the current envelope, plus the quoted repair result for each interrupted call.

#### KV Cache effect

Row storage does not mutate live request prefixes. A resumed loop can reuse provider cache only when its reconstructed history, current envelope and model route match; crash-repair results append.

## Known Limitations and Deferred Work

- **No session lease** — two hosts can hold the same session live. The transactional append prevents log corruption (the loser fails on the primary key), but the user-visible result is a failed turn rather than a clean handoff. Run one instance until leasing lands; advisory locks or a `leased_by`/`lease_expires_at` column are the candidate mechanisms, with `LISTEN`/`NOTIFY` as the invalidation channel.
- **Sessions carry no owner yet** — every row in the store is visible to every caller of this backend. The owner columns and the read-path scoping are a separate change; until then a central store is a *shared* store.
- **Boot-time DDL stops being tenable once real chats exist** — it cannot be dropped and recreated. Versioned migrations are the eventual answer; today a layout version the build was not written for refuses rather than migrating.
- **The harness does not own its database** — a dedicated schema makes the boundary visible, but it is a convention, not isolation: a `pg_dump` restore or a migration tool owned by the application team can drop or recreate the schema underneath a running host, and the two pools compete for one `max_connections`. A separate database remains the right end state.
- **Nothing deletes stored sessions** — rows accumulate until removed externally. The seam has no deletion API; `ON DELETE CASCADE` is wired for such out-of-band cleanup.
- **`readRaw` is unavailable** — `supportsRawArtifacts` is `false`, so a consumer wanting the verbatim durable bytes (session log export) has no backing here. Synthesizing JSONL text from rows would not be the bytes the backend wrote.
- **A dropped connection mid-transaction is routine, not exceptional** — the coordinator's write-behind retains buffered events on a failed background write, but a network store makes that path ordinary rather than rare.
