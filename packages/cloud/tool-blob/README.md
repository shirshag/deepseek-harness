# @gyaani/dsh-tool-blob

English | [中文](README.zh.md)

Model-facing `cloud_ls`, `cloud_pull`, and `cloud_push` over the [blob-store seam](../blob-store/README.md) (`ctx.blobStore`). This package owns schemas, validation, staging locations, caps, prompt guidance, and presentation; it never talks to a concrete provider.

| Tool | Purpose |
|---|---|
| `cloud_ls` | List one directory level with sizes and subdirectory prefixes. |
| `cloud_pull` | Download one blob or an entire remote directory into `.dsh-cloud` inside the session workspace, recording a source→local manifest with version tokens. |
| `cloud_push` | Store one staged file back: guarded by its pull-time token against concurrent remote changes (`force:true` overrides), or to an explicit `remotePath` without a guard. |

## Config

| Key | Default | Meaning |
|---|---|---|
| `ls` / `pull` / `push` | `true` | Per-tool enablement. |
| `stagingDir` | `<session workspace>/.dsh-cloud` | Absolute staging root override for deployments whose pulls belong outside the workspace. |
| `pullMaxObjectBytes` | `52428800` | Hard cap on one object's size; exceeding fails the pull. |
| `pullMaxFiles` | `64` | Hard cap on files per pull; exceeding stops early and flags truncation. |
| `pullMaxTotalBytes` | `268435456` | Stop-and-report bound on one pull's total bytes. |

```yaml
- id: tool-blob
  name: '@gyaani/dsh-tool-blob'
```

The tools take **no timeout budget**: transfers are untimed like filesystem-seam file IO, and cancellation flows through each call's signal. Staged paths are validated against traversal; pushes can never land outside the staging directory. A concurrent remote change surfaces as an error result telling the model to re-pull or pass `force:true`.

## Model Experience

### Browsing, staging, and writing back cloud objects

#### What the model sees

Directory listings as entry lines with sizes and last-modified times; pull acknowledgements listing every staged file's cloud source and local destination under the staging root; push acknowledgements naming the written blob, create-or-update outcome, byte count, and new version token. Errors carry stable codes so conflicts read as actionable guidance rather than stack traces.

#### Token effect

Only per-call tool results enter context; listings are page-bounded by the configured caps and never injected into prompts unsolicited.

#### KV Cache effect

Tool results append after the reusable request prefix like any other tool output; no prompt section mutates across calls.

## Known Limitations and Deferred Work

- **Manifest is staging-local** — a deleted `.dsh-cloud` folder loses pull records, so later pushes of those files need an explicit `remotePath` and publish unguarded.
- **Whole-object transfers only** — range reads and streamed uploads are deferred with the seam.
- **No pagination streaming for pulls** — the walker enumerates the full subtree into memory metadata before downloading; containers larger than the caps stop early by design.
- **Cloud reads/writes are untimed** — consistent with the filesystem seam; stuck transports resolve only through cancellation.
