# @gyaani/dsh-blob-store-azure

English | [中文](README.zh.md)

An [Azure Blob Storage](https://learn.microsoft.com/azure/storage/blobs/) provider for the [blob-store seam](./README.md) (`ctx.blobStore`). It speaks the Blob service REST API directly over `fetch` — the same transport pattern as the other cloud provider plugins — authenticating with a shared access signature (SAS) resolved per operation.

## Config

| Key | Default | Meaning |
|---|---|---|
| `containerName` | required | Target container inside the storage account. |
| `accountUrl` | omitted | Service endpoint, e.g. `https://acct.blob.core.windows.net`; used with `sasTokenEnv`. |
| `connectionString` | omitted | Literal connection string; prefer `connectionStringEnv`. Secret-role configuration. |
| `connectionStringEnv` | `AZURE_STORAGE_CONNECTION_STRING` | Credential reference for a connection string or account SAS string, resolved through `ctx.credentials` or the launch environment. |
| `sasTokenEnv` | `AZURE_STORAGE_SAS_TOKEN` | Credential reference for a bare SAS token, combined with `accountUrl`. |
| `prefix` | `''` | Containment prefix; every operation stays below it. |

```yaml
- id: blob-store-azure
  name: '@gyaani/dsh-blob-store-azure'
  config:
    containerName: reports
    connectionStringEnv: AZURE_STORAGE_CONNECTION_STRING
    prefix: team-data/
```

Resolution order per operation: literal connection string → `connectionStringEnv` reference → `accountUrl` + `sasTokenEnv`. When nothing resolves, operations fail with `BLOB_CREDENTIAL_MISSING`; availability itself stays synchronous and cannot query the credential store.

## Behavior

- **Containment** — caller paths are validated (no backslashes, no `.`/`..` segments) and joined under `prefix`; a backend-reported name outside the prefix fails loud instead of leaking.
- **Listing** — one delimiter level per call; blob entries carry size, ETag, and an ISO-8601 last-modified time when the service returns them; prefixes end with `/`. Continuation markers round-trip through `BlobListResult`.
- **Writes** — `createIfAbsent` publishes with `If-None-Match: *`, `replaceIfVersion` with `If-Match <etag>`; a rejected guard surfaces as `BLOB_CONFLICT`. An unconditional write probes existence first so `operation` reports create-versus-update truthfully.
- **Failures** — HTTP 404/403/412 map to `BLOB_NOT_FOUND`/`BLOB_ACCESS_DENIED`/`BLOB_CONFLICT`; other statuses and transport errors use `BLOB_PROVIDER_ERROR`. Caller cancellation wins over transport failures at every await point and surfaces as `BLOB_ABORTED`.

## Model Experience

### No direct model surface yet

#### What the model sees

Nothing. This package registers a provider only; no model-facing tool consumes `ctx.blobStore` yet (see the seam's README).

#### Token effect

No tokens are added to any model request; this provider registers into `ctx.blobStore` without owning prompt, schema, or tool surface.

#### KV Cache effect

No invalidation and no prefix contribution: the model never observes this provider directly.

## Known Limitations and Deferred Work

- **SAS authentication only** — account-key SharedKey signing and Entra ID / OAuth token credentials are deferred; account-key connection strings parse but fail operations with `BLOB_CREDENTIAL_MISSING` rather than being silently accepted.
- **No delete, copy, or pagination streaming** — the seam exposes list/read/write only; destructive operations need their own policy decision before they exist anywhere.
- **Whole-object transfers** — reads download complete objects into memory bounded by the object size; range reads and streamed writes are deferred until a consumer needs them.
- **Hand-rolled REST client** — the official `@azure/storage-blob` SDK was declined because its transport cannot be faked offline under the per-file coverage gate; revisiting is reasonable if OAuth/signing requirements arrive.
