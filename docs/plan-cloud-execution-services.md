# Plan: self-developed cloud execution services (`dsh-cloud` family)

English | [中文](plan-cloud-execution-services.zh.md)

Decisions locked: **Docker on own VMs**, **WebSocket streaming**, full scope (fs + subprocess + PTY/LSP + `run_code`), sandbox image with **Node + Python + LibreOffice**.

## Architecture

```
Harness (host process)                    Your VMs (Docker hosts)
+---------------------------+   WebSocket  +------------------------------+
| dsh-cloud          owner   |<----------->| gateway  (container lifecycle)|
| dsh-fs-cloud      ctx.fs   |  JSON-RPC   |   +--> docker run sandbox     |
| dsh-subprocess-cloud      |  + streams   |         +- guest agent --+    |
| dsh-code-runtime-cloud    |             |   container = one session      |
+---------------------------+             +------------------------------+
Consumers unchanged: dsh-bash-local, dsh-terminal-bash, dsh-lsp-stdio,
dsh-tool-bash, dsh-tool-fs, dsh-tool-terminal, Code Mode tool
```

Three new artifacts, all under a new package group `packages/cloud/` (mirror of `packages/e2b/`):

| Artifact | Type | Role |
|---|---|---|
| `dsh-cloud` | Cordis plugin (owner) | WebSocket session handle, one container per session, destroy on timeout/dispose |
| `dsh-cloud-protocol` | shared lib | Wire messages, framing, guest API surface — imported by host + guest |
| `dsh-fs-cloud` / `dsh-subprocess-cloud` / `dsh-code-runtime-cloud` | Cordis plugins | Implement the three Service Definitions over the protocol |
| `cloud-guest` | Node service (built by tsdown) | Runs *inside* the container: spawn/kill/PTY/filesystem/code-run adapters |
| `cloud-gateway` | Node service | Runs on your VMs: Docker lifecycle, auth, WebSocket termination |

## Phase 0 — Wire protocol (`cloud-protocol`)

- JSON-RPC 2.0 over a single WebSocket; **binary frames** for stdio/PTY bytes (raw, backpressured); JSON frames for control.
- Request/response, one-shot *notifications* for signals/cancel, and **stream channels** (id-keyed) for stdout/stderr/PTY output and code-runtime log deltas.
- Guest API surface: `resolveExecutable`, `spawn`+`stdin`+`collect`, `killGroup`(TERM/KILL), `waitForExit`, `pty.spawn/write/signal/terminate`, `fs.*` (mirror of `FileSystem` methods), `code.run` + bidirectional binding RPC.
- Env hygiene contract (from `subprocess-e2b`): guest scrubs `DSH_*` and credential-shaped (`*KEY*`,`*SECRET*`,`*TOKEN*`) names; only explicit `spec.env` entries pass.
- Cancellation: every long op carries an abort; the guest honors owned-startup-abort before allocation.

## Phase 1 — Owner + gateway + container lifecycle

- `dsh-cloud` mirrors `packages/e2b/e2b/src/index.ts:74` (`E2BRuntime`): config `{ endpoint, token, cwd, timeoutMs }`, lazy `getSession()`, `ctx.effect()` teardown that destroys the container; `SandboxNotFoundError`-style quiescence for an already-dead session.
- `cloud-gateway`: Docker SDK create/start/exec the guest, attach WebSocket, destroy on disconnect/timeout. Ship a `docker-compose.yml` for your VMs. Auth = your token (never forwarded into the container).

## Phase 2 — `fs-cloud`

- Extend `FileSystem` (`packages/fs/fs/src/index.ts:86`), all 12 methods: `resolve`, `processPath`, `fileUrl`, `contains`, `stat`, `lstat`, `readText`, `streamText`, `readBytes`, `listDir`, `writeText`, `editText`.
- Port directly from `fs-e2b/src/index.ts`: canonical-path NUL-framed base64, version hashing, per-target write lock, atomic staging + rename, line-ending preservation, error mapping (`FS_*` codes), binary rejection.

## Phase 3 — `subprocess-cloud`

- Extend `SubprocessRuntime` (`packages/subprocess/subprocess/src/index.ts:102`): `resolveExecutable`, `spawn`, `spawnTerminal`.
- Contract in `packages/subprocess/subprocess/src/types.ts` is the spec. Port the hard parts from `subprocess-e2b` (its README is the gotcha catalog):
  - async remote start with `pid=-1` until group-id publication; owned startup abort
  - Linux process groups via `setsid --wait`, private status files, TERM→grace→KILL escalation
  - stdio projection: bounded spill files, chunked base64 transport, pipe/inherit/collect modes, `graceMs` drain on disconnected streams
  - PTY: byte transport, exact argv + scrubbed env through mode-0600 files, foreground-group signals, retryable awaited `terminate()`
  - sandbox-disappearance = quiescence; unrelated failures observable
- WS backpressure replaces E2B's SDK callbacks — this is where the host-memory retention limitation of the E2B POC can be beaten.

## Phase 4 — `code-runtime-cloud` (`run_code` in cloud)

- Extend `CodeRuntime` (`packages/code-runtime/code-runtime/src/index.ts:102`): `language: 'typescript'` (optionally add a python backend later), `isolation: 'container'`, implement `run(request)`.
- Bidirectional **binding bridge** — the hard new piece: the program runs in the container with a bootstrap (port `code-runtime-worker-thread/src/bootstrap.ts`); calls to `bindings` marshal over WS to the host, execute the host function, return `CodeJsonValue`.
- Keep the portability contract (reserved globals/error members/words in `index.ts:40-87`), budgets, hard abort mid-loop, ordered log capture, output caps, failure taxonomy (`types.ts:103`), disposal terminates in-flight runs.
- Decide: does this run *inside* the same container as bash (shared fs world), or a fresh container per run? Recommend same container for artifact continuity.

## Phase 5 — Image, composition, verification

- **Dockerfile**: Node + Python + LibreOffice, bundled `cloud-guest`, entrypoint script.
- **Composition overlay** `examples/headless-agent/cloud.cordis.yml` (mirror `e2b.cordis.yml`): disable `dsh-subprocess-local`/`dsh-fs-local`/`dsh-code-runtime-worker-thread`, mount cloud providers; keep the one-world invariant (`cloud.cwd` == `sandbox-policy.workspaceRoot`).
- **Tests/gates** (repo rules): keyless Loader smoke + snapshot, per-file coverage, package `./invariant`, README/JSDoc per package, `examples/package.json` deps + tsconfig references, `doc-sync`, README "Known Limitations" entry.

## Suggested order & milestone

1. **M1 (P0–P2)**: protocol + owner + gateway + `fs-cloud` + `subprocess-cloud` → bash/fs tooling in the cloud → PPT/doc/PDF generation works immediately.
2. **M2 (P3)**: `code-runtime-cloud`.
3. **M3 (P4)**: harden (backpressure, kill escalation, timeouts, security), real deployment, docs.

## Risks / decisions to confirm

- **Guest↔gateway trust**: the guest runs the sandbox's own commands — assume container is the trust boundary; keep host secrets out entirely.
- **`run_code` binding bridge is a novel transport** — no reference implementation exists; budget design + test time for it.
- **PTY fidelity** over WS (byte order, backpressure, signal-to-foreground-group) is the most fiddly piece; consider deferring PTY/LSP to M2 if time is tight.
- **Naming**: `dsh-cloud` family assumed — confirm, or pick e.g. `dsh-remote`/`dsh-workerd` before scaffolding.