# cloud/ — cloud object-storage capability family

English | [中文](README.zh.md)

Provider-neutral access to cloud object storage plus the providers that implement it. The seam mirrors the [web](../web/README.md) family: one Service Definition owns provider registration, selection, and shared errors; provider packages register concrete backends; model-facing tools are a separate Consumer role.

| Package | Role | ctx key |
|---|---|---|
| [`blob-store/`](blob-store/README.md) | Defines provider registration, selection, list/read/write vocabulary, and shared errors | `ctx.blobStore` |
| [`blob-store-azure/`](blob-store-azure/README.md) | Provides Azure Blob Storage over SAS-authenticated REST with prefix containment | registers on `ctx.blobStore` |
| [`tool-blob/`](tool-blob/README.md) | Exposes cloud_ls/cloud_pull/cloud_push to the model | registers on `ctx.tools` |

Credentials travel as references resolved per operation through [`ctx.credentials`](../credentials/README.md); configuration never carries secret values.

The [cloud object-storage seam Agent Note](../../.agents/notes/implemented/architecture/2026-08-25-cloud-object-storage-seam.md) records why this family exists beside `ctx.fs` instead of replacing it.
