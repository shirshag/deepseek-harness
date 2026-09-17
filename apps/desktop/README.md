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

## Model Experience

None. The application transports the existing host and client protocol; it adds no prompt section, tool, model-visible variable, or persistent event.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- **Release credentials are required** — the stable release workflow rejects missing Windows signing and macOS signing/notarization credentials.
