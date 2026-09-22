# Gyaani desktop application

[中文](README.zh.md)

`@gyaani/dsh-desktop` packages the `desktop` dsh profile as a context-isolated Electron application. Its renderer uses the same Web client graph as `dsh web`, while the main process forwards approved API requests and event streams directly to the composed host through IPC.

The application reads the normal `DSH_HOME` location, including existing profiles, settings, credentials, session storage, and workspaces. It starts no localhost service. The release workflow emits a Windows x64 NSIS installer, an Apple-silicon macOS DMG and ZIP, and a Linux x64 AppImage.

Run `pnpm --filter @gyaani/dsh-desktop run dist` to build the workspace artifacts and create a local installer. When invoking Electron Builder directly, run the workspace-root `pnpm run build` first.

## Knowledge Base

The Knowledge Base browser reads the Gyaani Admin API with the signed-in user's own token, so it needs no storage configuration. Documents download over a read-only signed URL the browser resolves and the host fetches; the host holds no storage credential of its own.

The `standard` (default) and `code` presets carry the staging seam the download lands in. `minimal` and `cordis` mount none, so the browser stays unavailable under them.

### Optional: the `cloud_*` model tools

Separately from the Knowledge Base, the agent can be given `cloud_ls`, `cloud_pull`, and `cloud_push` over a mounted Azure Blob container. These read a different store than the Knowledge Base browser. They register only when a container is configured:

```
AZURE_STORAGE_CONNECTION_STRING=<connection string>
AZURE_CONTAINER_NAME=<container>
```

The packaged application's working directory is the install location, so a project `.env` in a checkout is not read. Put them in `$DSH_HOME/.env` (`~/.dsh/.env` by default), which the launcher does read, or export them into the environment that starts the app. Either way the application must be restarted — the row is evaluated once at boot. See [Azure TSE deployment](../../docs/azure-tse.md) for the operator-side container and credential setup.

## Tenant builds: configuration fixed into the binary

A build can carry its own deployment policy instead of reading it from a file beside the installer. `applyBakedEnv` runs before `loadLayeredEnv`, so a fixed value lands in the inherited layer and outranks both `.env` files — including `$DSH_HOME/.env`, which belongs to the recipient. That is what the web-app README means when it says a packaged tenant deployment should export its switches rather than ship them in a file the user can edit.

Baking is opt-in and never a default. An ordinary `pnpm run build` fixes nothing, and the binary behaves exactly as it always has. To produce a tenant build, export every bakeable name and set `DSH_BAKE_TENANT_CONFIG`:

```sh
export MANAGED_MODELS_ONLY=1
export MODEL_CONNECTION_SHARED_SECRET=<secret>
export MODEL_CONNECTION_KEY_DERIVATION=sha256-text
DSH_BAKE_TENANT_CONFIG=1 pnpm run build
pnpm --filter @gyaani/dsh-desktop exec electron-builder --publish never
```

A name missing from the environment fails the build rather than producing a binary that quietly lost its policy — a tenant build without its secret mounts no managed routes and shows an empty picker, which is harder to diagnose than a build error. The bakeable set is the allowlist in [`src/baked-env.ts`](src/baked-env.ts); adding to it is a deliberate act, because a build-time define is invisible at runtime.

A baked value cannot be overridden at all, including by an exported environment variable. Changing one means producing another build. That is the point: a recipient who can set an environment variable must not be able to undo the deployment's decision.

**A build carrying `MODEL_CONNECTION_SHARED_SECRET` is an internal artifact.** `asar` is an archive, not encryption, and `npx asar extract` recovers the value in one command. Whoever holds such an installer can decrypt sealed connection envelopes, which carry upstream provider tokens. Ship it only where that is acceptable, and rotate the secret as you would rotate anything else that has been handed around. Removing this exposure means the host no longer holding a long-lived shared secret — per-user, short-lived material issued by the admin backend after sign-in — which is a backend change, not a packaging one.

## Model Experience

None. The application transports the existing host and client protocol; it adds no prompt section, tool, model-visible variable, or persistent event.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- **Release credentials are required** — the stable release workflow rejects missing Windows signing and macOS signing/notarization credentials.
