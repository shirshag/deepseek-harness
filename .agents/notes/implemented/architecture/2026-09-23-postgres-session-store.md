# Agent Note: A central session store

Status: implemented

English | [中文](2026-09-23-postgres-session-store.zh.md)

## Problem

Sessions are durable, and they belong to a machine.

Both existing backends write to the host's own disk — JSONL files under `$DSH_HOME`, or one SQLite database beside them. That is the right shape for a laptop and the wrong shape for everything the harness is about to need: a second host cannot see the first host's chats, a restart on different hardware loses them, and per-user scoping has nowhere to live because there is no store to scope.

Moving to a central database is not a matter of swapping a driver. Four things that were free on local storage stop being free, and each of them has an answer that looks correct and is not.

Store identity was an inode. SQLite derives it from `dev`/`ino`/`birthtimeNs`, which is what stops two independently backed stores' revisions from comparing equal. A network database has no inode.

An append was one process writing to one file it held open. Now it is one of several pooled connections, against a server another host may be writing to at the same instant, under an isolation level that does not by itself stop two writers from reading the same next-seq.

Schema setup was a `CREATE TABLE IF NOT EXISTS` against a file the process owned. Now it is DDL against a database owned by somebody else, under a role that may not be allowed to create anything.

And the driver hands back 64-bit integers as strings while typing every result row as `any`, so nothing between the server and the header objects would notice.

## Decision

A new backend package over the `pg` driver, with raw pooled queries and `$n` placeholders — no query builder and no ORM. The backend issues about a dozen fixed statements; an abstraction over them would add a dependency that deletes no owned code.

**The store identity is the stored uuid, and nothing else.** `persistence_state.store_id`, generated once by `gen_random_uuid()` inside the boot transaction, unique per database and surviving restarts. Deriving identity from the connection target instead would make one database look like two stores when reached through a pooler, a replica endpoint or a different hostname.

**The `FOR UPDATE` row lock is taken on every append, not only the materializing one.** Under READ COMMITTED — the default, and what a shared instance will be running — nothing else serializes this transaction's `MAX(seq)` read against a concurrent appender. Taking the lock only when materializing would leave the common case unprotected and the rare case safe, which is exactly backwards. The `(session_id, seq)` primary key is the fence behind it: the loser fails rather than interleaving.

**Events insert through `unnest` over seven parallel arrays.** The extended query protocol caps a statement at 65535 bind parameters. Eight columns per event caps a multi-row `VALUES` insert at 8191 events — reachable in one long tool-heavy turn, and arriving as an opaque driver error. Seven arrays plus the session id is eight parameters whatever the batch size, so the limit is removed rather than managed, and there is no chunk boundary whose atomicity has to be reasoned about.

**Boot is one transaction, and probes before it creates.** PostgreSQL has transactional DDL, so a refusal rolls back rather than leaving half a schema for the next boot to find — strictly better than the SQLite path it is modelled on. A transaction-scoped advisory lock serializes concurrent boots and releases at COMMIT, ROLLBACK and connection loss, so there is no leaked lock and no release step to forget.

`CREATE SCHEMA IF NOT EXISTS` is not used, and this is the subtle one: it still checks `CREATE` on the *database* even when the schema already exists. The deployment we are actually going to run — schema pre-created by a DBA, role granted only `CREATE, USAGE` on it — would therefore fail `42501` on every boot, for a statement that had nothing to do. Probing with `to_regnamespace` asks for the database-level privilege only when the schema genuinely has to be created.

**Every statement names its schema; no statement relies on `search_path`.** The tidier form is one `SET search_path` per pooled connection, and it is wrong here: a connection pooler in transaction mode hands out a different backend connection per transaction, so the setting stops applying against precisely the managed deployments this backend targets. The schema name is validated as a bare lower-case identifier at load, which is what makes interpolating it safe — an identifier can never be a bind parameter, so that validation *is* the injection fence.

**Every `bigint` column goes through one asserting converter.** The driver decodes `int8` to a string deliberately, so precision loss is a decision; it also types rows as `any`, so the compiler catches nothing. `pg.types.setTypeParser(20, Number)` would fix it in four characters and mutate a process-global registry shared by every other consumer of the driver in the graph. The converter refuses anything outside the non-negative safe-integer range instead.

**The payload column is `text`.** `jsonb` reorders object keys, drops duplicates and re-serializes numbers; `json` preserves the text but still validates and rejects input that survives `JSON.stringify`. The contract is the bytes the backend wrote.

## The URL is parsed here, not by the driver

The connection URL carries a password, and a mis-parse does not fail as a parse error. It fails as an authentication error, or as a connection to a host the URL never named.

Both parsers are available. The driver's own connection-string parser follows libpq and splits the userinfo at the *first* `@`, so a password containing an un-encoded `@` silently moves the rest of itself into the hostname — and the resulting error names that hostname, which is why this costs an afternoon the first time. WHATWG `URL` ends the userinfo at the *last* `@` and percent-encodes what it finds there, so `@` and `:` round-trip intact.

So the backend parses with `URL`, once, at `resolve()` time, and hands the driver decoded components rather than the string. What no URL absorbs is `/`, `?` and `#`, which end the authority, and a bare `%`, which begins an escape and then throws from a getter. Each of those is refused at load with a message naming the rule and never the value: no diagnostic in this package prints the password or the URL, and the error mapper names role, host, port, database and schema only.

`sslmode` in the URL is ignored outright, in favour of an explicit `tls` field. The driver's mapping reads `sslmode=require` as a configuration that does not verify the server certificate — weaker than the name implies, and the kind of difference that should be stated in a config field rather than inherited from a query string.

## There is no fake driver

The plan called for one, to reach the per-file coverage gate without a server. Writing it made the problem with it obvious: every question this backend's correctness turns on is a question about what a real server does. Whether `FOR UPDATE` serializes the `MAX(seq)` read. Whether 9000 events in one `unnest` statement clear the bind-parameter ceiling. Whether `COLLATE "C"` makes a case-differing id a different row. Whether a rolled-back boot leaves a schema behind. A hand-written double answers all four by restating the assumption under test.

So the suite runs against a real server and self-skips without `DSH_TEST_POSTGRES_URL`, and the coverage gate exempts the two server-dependent sources under exactly that condition — the same shape as the existing pwsh exemption, whose probe is likewise the suites' own skip condition. With the variable set, the full per-file bar applies. The pure modules stay gated everywhere.

Fault injection remains, narrowly: a handful of boot branches wrap a real connection and force one statement to fail with a chosen SQLSTATE. A shared instance cannot be made to run out of disk on demand, and a refusal the harness has to shape correctly is not excused by being hard to provoke.

## Alternatives considered

- **Port the SQLite backend's `scanRows` into this package.** Rejected: the torn-tail rule is a property of the persistence contract, not of a driver, and a second copy is what the duplication gate exists to catch. It moved to the Service Definition as `scanStoredEvents`, parameterized by each backend's row decoder, and the SQLite copy became a one-line delegation.
- **`jsonb` for payloads and `timestamptz` for times.** Rejected above: both normalize, and this store's contract is verbatim.
- **A query builder or ORM.** Rejected: about a dozen fixed statements, and the dependency would delete no owned code.
- **`setTypeParser` for `int8`.** Rejected: process-global mutation to save a converter.
- **Per-connection `search_path`.** Rejected: it stops applying under a transaction-mode pooler.
- **Deriving store identity from the connection target.** Rejected: one database reached two ways would look like two stores, and revisions from one would stop comparing equal to revisions from the other.
- **Making this the default backend now.** Deferred to the change that gives sessions an owner. A central store without owners is a *shared* store, and shipping that first would make every user's chats visible to every other before the scoping that fixes it exists.

## Consequences

The backend exists and nothing composes it. No bundle row changes here, so every deployment keeps its current local storage and this change is behaviour-neutral by construction. Composing it is the next change's decision, together with the owner columns — which will bump the layout version to 2, and a store created by this version will refuse rather than migrate. That is the pre-release stance applied on purpose: there is no user data to preserve, and the refusal is what stops a new runtime from serving rows it cannot scope.

`pg` is the repository's first runtime database dependency. It is dependency-light and ships its types separately, and the surface used here is `Pool`, `PoolClient`, `query` and `end`.

`scanStoredEvents` is now part of the Service Definition's exported surface. A future row-shaped backend supplies a row decoder rather than a copy of the rule.

`DSH_SESSION_DB_URL` is a new host environment value, and it is the only place the connection string lives. Not a composition file, not a log line, not an error message.

The coverage lane gains a conditional exemption. A contributor without a database sees the same green gate as before; a contributor with one sees the full bar. The condition is the suite's own skip condition, so the exemption is active exactly when the suites do not run.
