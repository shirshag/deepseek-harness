# Agent Note: Cloud object-storage seam beside the filesystem seam

Status: implemented

English | [中文](2026-08-25-cloud-object-storage-seam.zh.md)

## Problem

Deployments keep task data in cloud object storage (Azure Blob in the first case), while every file-facing capability in the harness — `read`/`write`/`edit`, `glob`/`grep`, bash — operates on the local execution world through `ctx.fs` and `ctx.subprocess`. Two forces collide:

1. The model eventually needs to reach cloud-resident files.
2. Replacing `ctx.fs` with a cloud backend would silently degrade half the toolset: `glob`/`grep` spawn ripgrep as a local subprocess by design and do not extend the provider contract, bash runs locally, and blob storage's flat namespace would force simulated directories and no true atomicity onto a contract whose local implementations rely on real filesystem semantics.

Mounting a cloud store as `ctx.fs` also couples two concerns that evolve on different clocks: *where files live* and *where compute runs*. The E2B family already proves the opposite composition — one remote execution world owning both `ctx.fs` and `ctx.subprocess` — which is the right shape when data and compute move together, and the wrong shape when only data is remote.

## Decision

Cloud object storage is its own capability seam, `ctx.blobStore`, following [the capability-seam pattern](2026-06-13-capability-seams.md) with the web family's provider-selection semantics:

1. `@gyaani/dsh-blob-store` (`packages/cloud/blob-store`) owns provider registration, selection, the list/read/write vocabulary, guarded write intents (`createIfAbsent`, `replaceIfVersion` with a backend version token), and the error taxonomy. It registers as `ctx.blobStore` — a sibling of `ctx.fs`, never a replacement.
2. Provider packages register concrete backends; `@gyaani/dsh-blob-store-azure` ships Azure Blob Storage over SAS-authenticated REST.
3. Model-facing tools are a separate Consumer role (a future `dsh-tool-blob`) and are not part of this change.

Paths are caller-relative to a configured containment prefix and validated against traversal; providers confine every operation below their scope, which replaces the per-path sandboxing the local world gets from `fs-sandbox`.

The Azure provider authenticates with SAS credentials resolved per operation through `ctx.credentials` (or the launch environment), so rotated secrets reach the next call without a restart. It speaks REST directly over an injected `fetch`.

## Alternatives considered

- **A cloud-backed `ctx.fs` implementation** — rejected as the primary surface: it degrades ripgrep-backed discovery and locally-executed bash by construction, forces simulated directories and weaker atomicity onto the FileSystem contract, and couples data locality to compute locality. It remains available as a later, separate provider for deployments that genuinely want blob-first file tools.
- **Pulling everything into the official `@azure/storage-blob` SDK** — declined for the first provider: the SDK's transport cannot be faked offline, which makes the repo's per-file coverage gate unreachable without Azurite infrastructure in every test lane. The REST surface this seam needs (list/get/put with conditional headers) is small enough to own, and the injected-`fetch` transport keeps unit tests deterministic. Revisit if SharedKey signing or OAuth arrives.
- **No seam — tools talk to cloud SDKs directly** — rejected: provider selection, credential-reference resolution, error vocabulary, and cancellation semantics would be re-implemented per tool instead of owned once.

## Consequences

- New deployments get cloud file access without standing compute: the Azure bill is storage plus egress, nothing else.
- `glob`/`grep` do not work against cloud roots; callers list through the seam instead, and heavy analysis stays on pulled-down copies until a remote-execution world (the E2B-shaped composition) is justified.
- Every capability that appears here must exist in the seam vocabulary before a provider can expose it — destructive operations (delete, copy) deliberately have no home yet.
