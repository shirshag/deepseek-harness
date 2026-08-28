# @gyaani/dsh-fs-azure-blob

English | [中文](README.zh.md)

An [Azure Blob Storage](https://learn.microsoft.com/azure/storage/blobs/) implementation of the [`ctx.fs`](../fs/README.md) filesystem seam, mounted in place of a local or sandboxed backend for deployments whose files live in cloud storage. It speaks the Blob service REST API directly over an injected `fetch` (the same transport pattern as every other cloud provider plugin here) and authenticates with SAS credentials resolved per operation through [`ctx.credentials`](../../credentials/README.md).

## Config

| Key | Default | Meaning |
|---|---|---|
| `containerName` | required | Target container inside the storage account. |
| `accountUrl` | omitted | Service endpoint, e.g. `https://acct.blob.core.windows.net`; used with `sasTokenEnv`. |
| `connectionString` | omitted | Literal connection string; prefer `connectionStringEnv`. Secret-role configuration. |
| `connectionStringEnv` | `AZURE_STORAGE_CONNECTION_STRING` | Credential reference for a connection string or account SAS string. |
| `sasTokenEnv` | `AZURE_STORAGE_SAS_TOKEN` | Credential reference for a bare SAS token, combined with `accountUrl`. |
| `prefix` | `''` | Containment prefix; every path lives below it (`''` = whole container). |

```yaml
- id: fs-azure-blob
  name: '@gyaani/dsh-fs-azure-blob'
  config:
    containerName: reports
    connectionStringEnv: AZURE_STORAGE_CONNECTION_STRING
```

Containment IS the prefix: caller paths are validated against traversal and joined under it, so the per-call sandbox policy arguments are accepted and deliberately ignored — scoping replaces per-path sandboxing.

## Behavior

- **Identity** — resolved targets carry the container key as their opaque identity; ETags serve as freshness tokens throughout.
- **Directories** — blob namespaces have no real directories; prefixes with children report as virtual directories, and listDir walks one delimiter level per call.
- **Writes** — `createIfAbsent` publishes with `If-None-Match: *`; `replaceIfVersion` with `If-Match <etag>`; both surface rejected guards as `FS_STALE_VERSION` / `FS_NOT_OBSERVED`. Overwrites capture the prior content as the diff basis, declining (`null`) when the prior object is binary.
- **Edits** — literal matching happens against freshly downloaded content inside a per-target lock; the version guard is checked before matching, mirroring the local backend's ordering.
- **Untimed IO** — reads and writes take no deadline, mirroring the filesystem subsystem contract; cancellation flows through each call's signal.

## Model Experience

Indirectly, through the ordinary file tools (`read`, `write`, `edit`, plus any consumer listing directories): the model sees familiar workspace-relative paths while transport and containment stay internal.

#### KV Cache effect

No direct invalidation; tool results follow the reusable request prefix.

## Known Limitations and Deferred Work

- **Not an execution world** — `processPath` yields a non-openable logical identity because there is no co-located subprocess world; composing bash/LSP against this backend requires the E2B-shaped remote-execution pattern first.
- **`glob`/`grep` are not co-located** — ripgrep-backed discovery runs in the harness process world by design and cannot address this backend.
- **SAS authentication only** — SharedKey signing and Entra ID tokens are deferred.
- **Whole-object transfers** — edits download complete files into memory bounded by the object itself; range reads and streamed uploads are deferred.
