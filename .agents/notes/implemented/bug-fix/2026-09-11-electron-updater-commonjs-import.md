# Agent Note: Load and build the Electron updater main process safely

Status: implemented

English | [中文](2026-09-11-electron-updater-commonjs-import.zh.md)

## Problem

The Electron main process is an ESM module, but `electron-updater` exposes a CommonJS entry. Importing `autoUpdater` as an ESM named export causes the packaged application to fail before startup.

## Decision

`apps/desktop/src/startup.ts` imports the updater package's default export and obtains `autoUpdater` from that module object. Electron's ESM loader supplies a CommonJS module through its default export, while the updater remains an external runtime dependency of the desktop bundle.

The desktop `build` script emits the TypeScript startup module, then bundles its ESM main-process entry and the CommonJS preload. `dist` and `dist:publish` run the workspace-root build before Electron Builder packages the application, so every workspace runtime dependency has current `lib` artifacts.

## Alternatives considered

**Keep the named import.** It relies on named-export synthesis that the Electron loader does not provide for this module and prevents the application from starting.

**Bundle `electron-updater`.** The desktop bundle deliberately keeps Electron and native runtime dependencies external; bundling the updater would change that packaging rule rather than fix the interop error.

**Build only `apps/desktop` before packaging.** Its TypeScript project build can type-check referenced packages without emitting their runtime artifacts, leaving an older `dsh-app-boot` profile template in the installer.

## Consequences

The updater calls and update behavior remain unchanged, and every desktop release includes the current startup module and profile templates. A future change to a native ESM updater entry may use its documented exports after verifying the packaged Electron runtime.
