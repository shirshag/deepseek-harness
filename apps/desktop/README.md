# Gyaani desktop application

[中文](README.zh.md)

`@gyaani/dsh-desktop` packages the `desktop` dsh profile as a context-isolated Electron application. Its renderer uses the same Web client graph as `dsh web`, while the main process forwards approved API requests and event streams directly to the composed host through IPC.

The application reads the normal `DSH_HOME` location, including existing profiles, settings, credentials, session storage, and workspaces. It starts no localhost service. The release workflow emits a Windows x64 NSIS installer, an Apple-silicon macOS DMG and ZIP, and a Linux x64 AppImage.

Run `pnpm --filter @gyaani/dsh-desktop run dist` to build the workspace artifacts and create a local installer. When invoking Electron Builder directly, run the workspace-root `pnpm run build` first.

## Model Experience

None. The application transports the existing host and client protocol; it adds no prompt section, tool, model-visible variable, or persistent event.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- **Release credentials are required** — the stable release workflow rejects missing Windows signing and macOS signing/notarization credentials.
