# @gyaani/dsh-blob-store

English | [中文](README.zh.md)

The cloud object-storage capability seam (`ctx.blobStore`): a provider registry, registration-order-independent selection, and the shared list/read/write vocabulary plus the `BlobStoreError` taxonomy. Selection semantics match [`ctx.web`](../web/README.md): a configured id pins the choice; without one, exactly one usable provider is required. `$DSH_BLOB_STORE_PROVIDER` feeds the same `provider` field as an operational override, not a hidden priority chain.

Paths are relative to the provider's configured root (container root or prefix scope) and always use `/` separators; providers map them onto native object names and confine every operation to their scope.

## Config

| Key | Default | Meaning |
|---|---|---|
| `provider` | omitted | Explicit provider id; auto-selects when exactly one usable provider is registered. |

## Extension point

Provider packages call `ctx.blobStore.registerProvider(provider)` and receive a disposer bound to their fiber. A provider implements `available()` (cheap local check, no network), `list`, `read`, and `write`. Writes carry an optional freshness intent — `createIfAbsent` or `replaceIfVersion` with a backend version token — mirroring the [filesystem seam](../../fs/fs/README.md)'s guarded writes.

## Model Experience

### No direct model surface yet

#### What the model sees

Nothing. No model-facing tool consumes `ctx.blobStore`; the planned Consumer role (`dsh-tool-blob`) will own the container-browsing and pull/push experience over this seam.

#### Token effect

No tokens are added to any model request; this seam exposes no prompt, schema, or tool surface of its own.

#### KV Cache effect

No invalidation and no prefix contribution: the model never observes this seam directly.

## Known Limitations and Deferred Work

- **No destructive or derived operations** — the vocabulary is list/read/write only; delete, copy, and signed-URL generation need their own policy decisions before they enter the seam.
- **Whole-object transfers** — reads return complete objects; range reads and streaming are deferred until a consumer needs them.
