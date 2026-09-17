# Agent Note: the Knowledge Base dialog browses the Gyaani Admin API

Status: implemented

## Problem

The workspace browser's "Knowledge Base" dialog listed whatever Azure container the host had mounted through `ctx.blobStore`, configured by `AZURE_STORAGE_CONNECTION_STRING` and `AZURE_CONTAINER_NAME`. That container is not the product's Knowledge Base. The real one lives behind the Gyaani Admin REST API, is organised into named knowledge bases holding documents with their own metadata and ingestion state, and is scoped by the JWT the operator already receives at login. The dialog therefore showed a flat container of raw blob keys that had no relationship to what the operator sees elsewhere in the product.

Wiring it to the real API runs into two facts that point in opposite directions:

1. **Only the browser holds the credential.** The session JWT lives in `localStorage`, is a private field of `WorkbenchAccess`, and never reaches the host: the access package's host entry is a deliberate no-op, and the desktop main process strips every renderer header except `accept` and `content-type` while pinning the target origin to the internal one. No design that needs the JWT on the host can work.
2. **Only the host can make a document readable.** A staged file reaches the model as a bare workspace-relative path — `cloud-file-reference.ts` serialises to "Use the staged workspace file at …" and nothing else. The bytes must exist under the session workspace's `.dsh-cloud`, which only the host can write.

## Decision

Listing happens in the browser; staging happens on the host; a read-only signed URL is the only thing that crosses between them.

`@gyaani/dsh-client-knowledge-base` provides `ctx.knowledgeBase` in the browser. It reads the Admin API through `ctx.workbenchAccess.requestProtected`, which already owns proactive refresh, the single reactive retry, and the unauthorized redirect — so the plugin handles no token itself, builds no absolute URL, and reads no environment. Paths stay root-relative, which keeps the access service's prefix-escape guard in force. The tenant comes from the effective-access snapshot rather than a second fetch, so an organization switch in another tab propagates through the existing subscription.

The dialog has exactly two levels because the API has two: knowledge bases, then their documents. `CloudFilesDialog` now models that as a closed `Location` pair rather than a slash-delimited path. Knowledge base and document names are free text that can repeat, contain `/`, and be renamed, so they are carried as explicit labels beside opaque ids instead of being encoded into a path — which is also why the breadcrumb trail no longer elides: at two levels there is nothing to collapse. Paging is the API's `page`/`per_page`, surfaced as a `nextPage` number rather than dressed up as an opaque continuation token.

Downloads resolve a signed URL and hand **only that URL** to the new `cloud.stageSignedUrl` RPC. The host validates it before opening a socket — https, no credentials in the URL, host on a configured allowlist (`signedUrlHosts`, defaulting to `*.blob.core.windows.net`), `sig` present, `sp` exactly `r`, and an `se` expiry that parses and is still in the future — then fetches it with `redirect: 'error'` and a streaming byte cap that stops a body exceeding the limit whether or not `content-length` admits it. Because the signed URL is a bearer capability, no failure message echoes the request; the guard messages are built from the rule that failed.

Staged documents land at `kb/<kbId>/<docId>/<fileName>`. The document id is a directory rather than a name prefix so the staged file keeps its original name in the model-visible path, and it is present at all because two documents in one knowledge base can share a file name — the live data already contains such a pair.

`ManifestEntry` gains `origin: 'blob-store' | 'knowledge-base'` (absent meaning `blob-store`). This is load-bearing rather than bookkeeping: `cloud_push` feeds `entry.blob` straight back to `ctx.blobStore`, and a Knowledge Base entry's `blob` is a storage URL the host holds no credential to write. `parsePushArgs` now refuses those entries and says why, while still allowing an explicit `remotePath`, which is a deliberate placement rather than a write-back.

`cloud.staged` is unchanged and keeps working: the new RPC writes the same manifest, so staged documents repopulate the dialog's "Available in this workspace" list across reopens and appear in the Details panel for free.

## Alternatives considered

**A Knowledge Base provider behind `ctx.blobStore`.** This would have left the dialog untouched and given the model tools the same store. It requires the Gyaani JWT on the host, which the desktop transport is explicitly built to prevent, and it would put a 15-minute token with browser-owned refresh behind a seam whose providers resolve credentials from the host environment. Rejected on that alone.

**The browser fetches the document and uploads the bytes to the host.** Avoids host egress to storage. It doubles the transfer, round-trips a 24 MB document through the renderer, and depends on storage CORS — the blob responses carry `Vary: Origin` and no `Access-Control-Allow-Origin`. The signed URL is already a capability, so passing the URL rather than the bytes is both smaller and no weaker.

**Encoding knowledge base and document names into the existing `path` string.** Would have preserved `breadcrumbs()` and `entryLabel()` unchanged. Names are free text that may contain `/` and may be renamed, so navigation would be ambiguous and staged paths unstable. Explicit labels beside opaque ids cost a type change and remove the whole class of problem.

**Making the page size and signed-URL skew window plugin config.** The repo forbids hardcoded tunables that vary by deployment. These do not: the skew window covers clock drift and the transfer about to start, and the page size is a payload/round-trip balance the product owns. They are documented module constants, matching the access package's own `REFRESH_WINDOW_MS`. The host-side host allowlist *is* deployment-varying — sovereign clouds and private endpoints — and is a real `Config` field.

## Consequences

The dialog and the agent now browse different stores. `cloud_ls` / `cloud_pull` / `cloud_push` still read `ctx.blobStore`, while the surface labelled "Knowledge Base" reads the Admin API. The MCP guidance that tells the model to "Search the Knowledge Base first. Use `cloud_ls` and `cloud_pull`" is now inaccurate and should be corrected or the tools repointed; this note does not do either.

Resolving one document's signed URL costs one organization-wide fetch. `/v1/organizations/storage-summary` is the only endpoint that mints signed URLs and it is not paginated, so the response is indexed in the browser — keyed by each blob's unsigned storage location, which is what the documents listing reports — fetched on first download rather than on dialog open, and refreshed only on a miss or near expiry. The cost grows with total organization file count. A per-document mint would delete the index, the join, and the expiry bookkeeping together, and is the single highest-value change the API could make here.

No listing endpoint reports object size, so the size column now shows document type and ingestion state instead. `formatBytes` is gone.

The Azure preset gating moved off the group and onto the provider row. `cloud.stageSignedUrl` resolves `cloudWorkspace`, which the shipped presets mounted inside a group disabled when `AZURE_CONTAINER_NAME` was unset — so an ordinary install, where nobody configures a blob container because the Knowledge Base is not in one, reported that the Knowledge Base needed Azure credentials it has no use for. The gate now sits on `blob-store-azure` alone. `BlobStoreRuntime` selects a provider at call time rather than at mount time, so the seam mounts providerless and the staging half works with no container; `cloud_ls` / `cloud_pull` / `cloud_push` are switched off in the same condition, because they have no store to reach and offering them would only produce failing calls. `tool-blob` withholds its prompt section when all three are off, so the model is not told about tools it does not have.

`cloudWorkspaceFor`'s refusal is now a composition message, not an environment one: reaching it means the selected preset omits the cloud-storage group, and naming Azure variables there would send the reader after a setting that changes nothing.

DNS rebinding is not fully mitigated: Node's `fetch` exposes no pinned-resolution hook, so https plus the suffix allowlist plus `redirect: 'error'` is the practical ceiling for the host-side fetch.

## Testing

`packages/cloud/tool-blob/tests/signed-url.spec.ts` covers one case per validation rule, including that a refusal message never contains the signature, that a declared length over the cap refuses before the body is read, and that a lying `content-length` is still stopped mid-stream. `packages/client/knowledge-base/tests/` covers the decoders field by field, path construction against the real `resolveApiPath`, and the signed-URL index's single-flight, expiry-window, and refetch-after-miss behavior. `packages/client/ui-workspace/tests/cloud-files-dialog.client.spec.tsx` covers the two-level trail, append-on-paging, and the staging call.

`apps/cli/tests/web-agent-presets.e2e.ts` boots the real shipped composition with `AZURE_CONTAINER_NAME` unset — the shape of an ordinary install — and asserts that `standard` still resolves `cloudWorkspace` while exposing no `cloud_*` tool. That is the regression the gating bug was: the assertion fails against the old group-level `disabled`.
