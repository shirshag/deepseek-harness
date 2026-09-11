# Desktop release handoff

## Current state

The `desktop-app` branch contains an uncommitted implementation of downloadable Gyaani desktop applications. Keep the worktree changes together when committing; they add the Electron application, desktop profile layer, IPC transport, release workflow, package documentation, and the supporting tests.

The implementation uses the normal `DSH_HOME` location. Desktop, CLI, and browser launches therefore share profiles, settings, credentials, session storage, and workspaces. The desktop process starts no localhost HTTP service.

The detailed design rationale is in the [Electron desktop IPC carrier Agent Note](.agents/notes/implemented/architecture/2026-09-10-electron-desktop-ipc-carrier.md).

## Delivered components

- [`apps/desktop`](apps/desktop) is a context-isolated Electron application that starts the `desktop` profile and loads the existing Web client graph.
- [`packages/bundle/desktop-app`](packages/bundle/desktop-app) disables browser-server startup and selects the Electron IPC carrier while retaining the shared host and client configuration.
- The renderer has no Node integration. Its preload exposes only approved API requests, event streams, plugin bundle URLs, and update actions; the main process owns protocol reads and the host Fetch handler.
- The desktop lifecycle includes single-instance handling, tray behavior, a native directory picker, and `electron-updater` download/restart handling.
- [`desktop-release.yml`](.github/workflows/desktop-release.yml) builds signed public downloads and attaches them to a GitHub Release.

## Release outputs

| Platform | Published download |
| --- | --- |
| Windows x64 | NSIS installer (`.exe`) |
| macOS Apple silicon | DMG and ZIP |
| Linux x64 | AppImage |

The updater configuration points to the `iFIXtechGlobal/Gyaani-Ai-Workbench-FE-BE-Release5` GitHub repository. Run the release workflow in that repository so its `gh release` command uploads assets to the same release that the application checks for updates.

## Required GitHub setup

Create a protected `desktop-release` GitHub Actions environment and add these secrets there before the first public release:

| Secret | Purpose |
| --- | --- |
| `DESKTOP_WINDOWS_CSC_LINK` | Windows code-signing certificate URL or encoded certificate supported by electron-builder |
| `DESKTOP_WINDOWS_CSC_KEY_PASSWORD` | Windows certificate password |
| `DESKTOP_MACOS_CSC_LINK` | macOS Developer ID certificate URL or encoded certificate supported by electron-builder |
| `DESKTOP_MACOS_CSC_KEY_PASSWORD` | macOS certificate password |
| `DESKTOP_APPLE_ID` | Apple account used for notarization |
| `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD` | App-specific password for notarization |
| `DESKTOP_APPLE_TEAM_ID` | Apple Developer team identifier |

The workflow rejects a public release if the Windows signing credentials or macOS signing and notarization credentials are unavailable. Linux packages are intentionally unsigned.

## Release procedure

1. Review and commit the complete desktop worktree, then push it to the release repository.
2. Create and push the stable release tag using the required `dsh-v*` form.
3. In GitHub Actions, select that tag and run **Release desktop downloads** with `publish` enabled.
4. Wait for the Windows, macOS, and Linux jobs and confirm that the GitHub Release has the installer, DMG, ZIP, and AppImage assets.
5. Install each signed download on its target operating system before announcing the release. Confirm startup, a saved session, native directory selection, and an update check.

The workflow is intentionally manual and only accepts a `dsh-v*` tag with explicit publication enabled; prerelease or branch builds cannot publish a public download.

## Verification already completed

The focused behavior checks passed:

```sh
pnpm --filter @gyaani/dsh-desktop run build
pnpm exec vitest run packages/client/connection/tests/client-apply.client.spec.ts packages/client/connection/tests/node-half.host.spec.ts packages/client/modules/tests/node-half.client.spec.ts packages/boot/app-boot/tests/profile.spec.ts
```

The desktop TypeScript build and main-process bundle also passed. A manual Electron smoke launch remained running for twelve seconds after clearing the host's `ELECTRON_RUN_AS_NODE` environment variable, which otherwise makes Electron execute the main entry as plain Node.

## Remaining operational checks

- No signed release has been published yet; signing, notarization, and first-install verification require the release secrets and target operating systems.
- Local unsigned Windows packaging reached `node-pty` native rebuild and stopped because this machine lacks the Visual Studio C++ build toolchain. The `windows-2025` release runner is the intended packaging environment.
- The changed documentation pairs and generated configuration catalog were checked. Repository-wide documentation checks still report pre-existing unrelated JSDoc, type-link, translation-pairing, and Windows symlink issues; do not treat those as evidence against the desktop paths without triaging their owning files.

## Fast orientation

| Need | Start here |
| --- | --- |
| Desktop process, preload, protocols, updater | [`apps/desktop/src/startup.ts`](apps/desktop/src/startup.ts) and [`apps/desktop/src/preload.ts`](apps/desktop/src/preload.ts) |
| Desktop profile composition | [`packages/bundle/desktop-app/cordis.patch.yml`](packages/bundle/desktop-app/cordis.patch.yml) |
| IPC client and host transport | [`packages/client/connection/src/client/electron-api-client.ts`](packages/client/connection/src/client/electron-api-client.ts) and [`packages/client/connection/src/rpc-host.ts`](packages/client/connection/src/rpc-host.ts) |
| Distribution targets and updater feed | [`apps/desktop/package.json`](apps/desktop/package.json) |
| CI signing, packaging, and asset publication | [`desktop-release.yml`](.github/workflows/desktop-release.yml) |
