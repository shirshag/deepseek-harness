# Azure Blob testing step-by-step (`azure-tse`)

Operator guide for validating the harness's Azure implementation end to end on a
live storage account, in order: credentials → browsing → pulling to disk →
editing locally → pushing back (including conflict handling) → error paths.

Covers three surfaces:

| Surface | Package | Mounts |
|---|---|---|
| Cloud object seam | `@gyaani/dsh-blob-store` + `@gyaani/dsh-blob-store-azure` | `ctx.blobStore` |
| Model-facing tools | `@gyaani/dsh-tool-blob` | registers on `ctx.tools` |
| Direct filesystem backend | `@gyaani/dsh-fs-azure-blob` | replaces `ctx.fs` |

Everything below uses the **Azure Storage SAS** auth mode (the only one this
implementation supports). Account-key / Entra ID signing is deferred — see the
provider README's Known Limitations.

## 0. Prerequisites

- Node 22.19+ / 24 and pnpm installed; `pnpm run build` completes
- A DeepSeek API key for agent runs: `DEEPSEEK_API_KEY` (env or root `.env`)
- An Azure Storage account with a container you can write to (e.g. `dsh-test`)
- [az CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) logged in (`az login`)

## 1. Prepare test data

Seed a recognizable structure. With az CLI:

```sh
ACCT=<your-account>
CONTAINER=dsh-test

echo alpha > /tmp/a.txt && echo beta > /tmp/b.txt
mkdir -p /tmp/nested && echo deep > /tmp/nested/deep.txt

az storage blob upload-batch --account-name $ACCT -c $CONTAINER \
  --destination docs --source /tmp
```

Resulting keys:

```
docs/a.txt        (blob)
docs/b.txt        (blob)
docs/nested/deep.txt  (blob)
```

## 2. Create a SAS credential

The implementation reads either a full connection string (containing
`BlobEndpoint=` + `SharedAccessSignature=`) or an account URL plus bare SAS
token. Generate a container-scoped read/write/list signature valid ~1 hour:

```sh
SAS=$(az storage container generate-sas \
  --account-name $ACCT -n dsh-test \
  --permissions rwl --expiry "$(date -u -d '1 hour' '+%Y-%m-%dT%H:%MZ')" \
  --https-only --auth-mode key -o tsv)
CONNECTION_STRING="BlobEndpoint=https://$ACCT.blob.core.windows.net;SharedAccessSignature=$SAS"
```

Set what the provider will resolve:

```sh
export AZURE_STORAGE_CONNECTION_STRING="$CONNECTION_STRING"
# equivalent alternative (no connection string needed):
export AZURE_STORAGE_SAS_TOKEN="$SAS"
```

Notes

- A leading `?` on the token is tolerated either way.
- Write permission is required for push; List is required for `cloud_ls`.
- Secrets never belong in cordis.yml — config carries only references.

## 3. Wire the composition

Mount these plugins with your usual composition mechanism (profile patch layer,
leaf `cordis.yml`, etc.). Tool surface:

```yaml
- '@gyaani/dsh-blob-store'
- id: blob-store-azure
  name: '@gyaani/dsh-blob-store-azure'
  config:
    containerName: dsh-test
    connectionStringEnv: AZURE_STORAGE_CONNECTION_STRING
    prefix: ''            # whole container; use e.g. 'team-data/' to confine
- '@gyaani/dsh-tool-blob'
```

## 4. Test matrix

Run each numbered check and verify against "Expected".

### T1 — Credential resolution precedence

Three mounts coexist: literal `connectionString` config wins over
`connectionStringEnv`; the env var wins over nothing configured at all.
Verify by mounting twice (literal-only and env-only variants) and confirming
both reach the same data. With everything unset, operations fail with
`BLOB_CREDENTIAL_MISSING` while availability checks still return true
(credential presence cannot be probed synchronously).

### T2 — `cloud_ls` root listing

Call `cloud_ls` with no arguments.

Expected: entries including `docs/` rendered as a directory line and any
top-level blobs with byte sizes; Last-modified timestamps when the service
reports them; entries sorted by name.

### T3 — Pagination

`cloud_ls { maxResults: 1 }` then feed the returned `continuationToken`
back into a second call.

Expected: disjoint pages whose union covers all children; final page returns
no further token.

### T4 — Nested prefixes

`cloud_ls { path: 'docs' }`.

Expected: direct children only — files under `docs/`, plus a single
`sub/` directory entry. Contents of subdirectories are not included.

### T5 — `cloud_pull` single blob

`cloud_pull { path: 'docs/a.txt' }`.

Expected: response lists `{ source, destination } = docs/a.txt`; the staged
copy exists at `<workspace>/.dsh-cloud/docs/a.txt` with identical bytes;
`.dsh-cloud/manifest.json` records the source path and pull-time ETag.

### T6 — `cloud_pull` whole directory

`cloud_pull { path: 'docs/' }`.

Expected: every descendant pulled, layout mirrored under `.dsh-cloud/docs/`;
manifest gains one entry per file; totalBytes matches the sum of sizes.

Also try an explicit destination: `cloud_pull { path: 'docs/', destination: 'local-copy' }`.
Files land under `.dsh-cloud/local-copy/…` instead.

### T7 — Edit locally, `cloud_push` update

Edit a staged file with the ordinary file tools (or directly), note its
pull-time ETag from the manifest, then `cloud_push { path: 'docs/a.txt' }`.

Expected: acknowledgement names the blob, reports operation update plus a new
version token; portal/Storage Explorer shows the updated content and ETag;
the manifest entry now records the new version.

### T8 — Conflict detection (concurrent remote change)

Re-pull, then modify the blob externally via portal between pull and push,
then `cloud_push { path: 'docs/a.txt' }`.

Expected: failure result stating the remote changed since the pull, advising
re-pull or `force:true` — never a silent overwrite. Then repeat with
`force: true`: the same content publishes as update.

### T9 — Create through explicit unguarded `remotePath`

Write a local file into `.dsh-cloud/outbound/new.txt` and push
`{ path: 'outbound/new.txt', remotePath: 'exports/new.txt' }`.

Expected: operation create (no prior object exists); manifest records the new
mapping so later pushes guard it.

### T10 — Containment guarantees

With `prefix: 'team-data/'` configured, attempt paths outside it:
`../escape`, `other/x.txt`, backslash separators.

Expected: immediate validation rejection naming the offending path — none of
these reach the service. Out-of-prefix entries somehow returned by the service
also fail loud rather than leaking.

### T11 — Read-only credential negative test

Regenerate the SAS with read+list only (no write), then attempt `cloud_push`.

Expected: failure mapping Azure's 403 into access denied, never a partial
write elsewhere.

### T12 — Missing credential

Unset both environment variables and mount with neither literal nor reference
configured, then call any cloud tool.

Expected: a missing-credential error message with no network request attempted
(verify with a request-counting fetch spy if desired).

### T13 — Direct filesystem backend (`fs-azure-blob` variant)

Swap the composition so `@gyaani/dsh-fs-azure-blob` provides `ctx.fs` instead
of a local backend, with `prefix: 'workspace/'` scope.

| Check | Expected |
|---|---|
| `read ws/doc.md` | blob content decoded as UTF-8 |
| `write` new guarded text | published as create; outcome version present |
| stale replace with old ETag after external edit | rejected stale-version |
| `stat` of virtual dir | type directory without size |
| binary blob `read` | rejected as non-text |
| traversal path `..` | rejected before any request |

## 5. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Missing-credential error on every op | Env vars inspected belong to the harness process itself, not the shell that spawned another terminal — set them in the launch environment or provide literals via config references. |
| Access-denied on writes | SAS expired, wrong permissions (need r/w/l), IP/network rules blocking the caller, or http vs https endpoint mismatch. |
| Signature/query corruption errors | The token must be appended as-is; make sure you didn't URL-decode it when pasting into config. |
| Root listing empty but blobs visible in portal | Wrong `prefix` scope in Config, or paths live under a different container. |
| Every listing looks duplicated | Container genuinely has overlapping physical keys — listings can't merge them away. |

## 6. Offline alternative

Azurite (the local emulator) can stand in for the real account if your calls
are pointed at `http://127.0.0.1:10000/devstoreaccount1` with a generated SAS.
Keep in mind the transport sets an `x-ms-version` header per request matching
current Azurite behavior; regenerate tokens rather than reusing old ones across
emulator restarts.

## 7. Cleanup

Delete test objects and unset credentials to avoid accidentally pushing staging
state into production containers:

```sh
unset AZURE_STORAGE_CONNECTION_STRING AZURE_STORAGE_SAS_TOKEN
az storage container delete --account-name $ACCT -n dsh-test --auth-mode key
```

Never reuse shared development accounts across environments; keep test/prefix
scoping separate from production data.
```

Filesystem-swap surface (alternative/additional):

```yaml
- id: fs-azure-blob
  name: '@gyaani/dsh-fs-azure-blob'
  config:
    containerName: dsh-test
    connectionStringEnv: AZURE_STORAGE_CONNECTION_STRING
```
