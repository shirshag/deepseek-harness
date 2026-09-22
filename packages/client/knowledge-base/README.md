# @gyaani/dsh-client-knowledge-base

Knowledge Base plugin, browser half. It provides `ctx.knowledgeBase`: paginated reads of the Gyaani Admin API's knowledge bases and documents, and resolution of the read-only signed storage URL a download needs.

The plugin exists in the browser only, because the Workbench session credential does. It never handles that credential: every request goes through `ctx.workbenchAccess.requestProtected`, which owns proactive refresh, the single reactive retry, and the unauthorized redirect. Paths stay root-relative so the access service resolves them beneath the deployment's configured API root and its prefix-escape guard applies; this package builds no absolute URL and reads no environment.

Two listing levels, matching what the API exposes: `listBases` over `/v1/clients/{clientId}/organizations/{orgId}/knowledge-bases`, and `listDocuments` over `/v1/clients/{clientId}/knowledge-bases/{kbId}/documents`. Both are page-numbered, and `KnowledgePage.nextPage` is absent once `page * per_page` reaches the reported total. The tenant — client and organization — is read from the access service's effective-access snapshot rather than fetched again, so an organization switch in another tab reaches this plugin through the same subscription.

`signedUrl` exists because exactly one endpoint mints signed URLs, `/v1/organizations/storage-summary`, and it is not paginated: it returns every file in every knowledge base of the organization. The response is therefore indexed here, keyed by each blob's unsigned storage location, which is what the documents listing reports; keying on the location rather than the file name avoids depending on the storage layer's id-prefixing and space-substitution rules. The index is fetched on first use, not on dialog open, and refreshed only when the entry a caller needs is missing or within `SIGNED_URL_SKEW_MS` of its own `se` expiry. Concurrent callers share one in-flight request.

Responses cross a wire boundary, so `decode.ts` validates every field the plugin reads and fails naming the field rather than letting `undefined` surface in the UI.

The browser never fetches the document itself. It hands the signed URL to the host through `cloud.stageSignedUrl`, and the host writes the bytes into the session workspace's `.dsh-cloud` area — the only place the agent can read them from. That split is what keeps the Workbench credential in the browser while the file lands on the host.

Two different things can be done with a resolved URL, and only one of them involves the host. **Adding a document to the workspace** hands the URL to `cloud.stageSignedUrl`, which needs the session's staging seam — the shipped `standard` and `code` presets mount it, `minimal` and `cordis` do not. **Downloading** opens the URL in the browser, so it reaches the person under every preset and the host never sees the bytes. Browsing needs neither: `listBases` and `listDocuments` are browser-side HTTP and are gated on nothing.

That last point is load-bearing. `cloud.staged`, which fills the "available in this workspace" lane, answers an empty list rather than an error where no seam is mounted — otherwise a read that only asks *what is already staged* takes the whole browser down with it, which is exactly what it did.

## Model Experience

None, as this browser plugin only reads the Admin API for the operator; the staged file reaches a model as the workspace-relative path `@gyaani/dsh-client-ui-workspace` appends to a draft.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **Signed-URL resolution costs one organization-wide fetch.** The API has no per-document mint, so resolving a single document downloads the whole organization's index. Its cost grows with total organization file count. A `documents/{docId}/download-url` endpoint would delete the index, the join, and the expiry bookkeeping together.
- **No byte sizes.** Neither listing endpoint reports object size, so callers cannot show one without a separate request per row.
- **Single organization.** The tenant comes from the access snapshot's `activeOrganization`; there is no organization picker in this plugin.
