# Building and releasing the desktop application

This page is the operational path from a working tree to an installer, and from a tag to a signed public download. [apps/desktop/README.md](../apps/desktop/README.md) describes what the application is; this page describes how to ship it.

## What a release produces

| Platform | Target | Artifact |
| --- | --- | --- |
| Windows x64 | NSIS | `Gyaani Setup <version>.exe` |
| macOS arm64 | DMG and ZIP | `Gyaani-<version>-arm64.dmg` and `.zip` |
| Linux x64 | AppImage | `Gyaani-<version>.AppImage` |

The Windows installer is not one-click: it lets the user choose the installation directory. The version in every filename comes from the `version` field of [apps/desktop/package.json](../apps/desktop/package.json), not from the git tag — see "Version and tag are independent" below.

## Prerequisites

- Node `^22.19.0 || >=24.0.0` and pnpm `11.7.0`. The `packageManager` field pins pnpm, and `corepack enable` honours that pin.
- `pnpm install` at the workspace root. A release build uses `pnpm install --frozen-lockfile`, so commit `pnpm-lock.yaml` whenever dependencies change.
- Each platform's installer is built on that platform. There is no cross-compilation: Windows artifacts need a Windows runner, macOS artifacts need macOS.

## Local build

```bash
cd apps/desktop
pnpm run dist
```

`dist` first runs the workspace-root `pnpm run build` — the host and client libraries, the web frontend, then the desktop main and preload bundles — and only then invokes electron-builder with `--publish never`. Invoking electron-builder directly without that root build packages stale `lib/` output, so prefer the script.

Output lands in `apps/desktop/release/`:

- `Gyaani Setup <version>.exe` — the installer.
- `win-unpacked/` — the application as installed, useful for inspecting `resources/app.asar` and `resources/app.asar.unpacked` without running the installer.
- `builder-effective-config.yaml` — the configuration electron-builder actually used, after merging defaults.

### Code signing blocks a local build by default

`forceCodeSigning` is `true` in [apps/desktop/package.json](../apps/desktop/package.json). Without a certificate on the machine the build fails at the signing step:

```text
App is not signed and "forceCodeSigning" is set to true
```

That flag exists so a release can never publish an unsigned binary. For a local test build, set it to `false`, build, and set it back to `true` before committing. Leaving it `false` in a commit removes the guard for everyone.

## Signed release through GitHub Actions

[.github/workflows/desktop-release.yml](../.github/workflows/desktop-release.yml) is the only path that produces signed, publishable downloads. It is `workflow_dispatch` only — pushing a tag does not start it.

Three conditions must all hold, or the `verify` job fails before anything is built:

1. The workflow is dispatched against a ref matching `dsh-v*`.
2. The `publish` input is `true`.
3. The `desktop-release` GitHub environment holds the signing secrets below.

### Required secrets

| Secret | Used on | Effect when missing |
| --- | --- | --- |
| `DESKTOP_WINDOWS_CSC_LINK` | Windows | Build fails before packaging |
| `DESKTOP_WINDOWS_CSC_KEY_PASSWORD` | Windows | Build fails before packaging |
| `DESKTOP_MACOS_CSC_LINK` | macOS | Build fails before packaging |
| `DESKTOP_MACOS_CSC_KEY_PASSWORD` | macOS | Build fails before packaging |
| `DESKTOP_APPLE_ID` | macOS | Build fails before packaging |
| `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD` | macOS | Build fails before packaging |
| `DESKTOP_APPLE_TEAM_ID` | macOS | Build fails before packaging |

The credential checks run as their own step ahead of the build, so a misconfigured environment fails in seconds rather than after a full package.

### Steps

Tag the commit you intend to ship, push the tag, then dispatch the workflow against it:

```bash
git tag dsh-v0.1.0-rc.5
git push release5 dsh-v0.1.0-rc.5
gh workflow run desktop-release.yml --ref dsh-v0.1.0-rc.5 -f publish=true
```

Watch it with `gh run watch`. The three platform jobs run in parallel and do not fail fast, so one platform's signing problem still yields the other two artifacts for inspection.

The final `publish` job downloads every platform artifact and creates the GitHub Release, or uploads into it with `--clobber` when a release for that tag already exists. Release notes are generated from commit history.

### Where the release lands

The `publish` job targets `github.repository` — the repository the workflow itself runs in. The `publish` block in [apps/desktop/package.json](../apps/desktop/package.json) names a repository too, but that block is read only by `electron-builder --publish always` (the `dist:publish` script) and by `electron-updater` when an installed application checks for updates. The workflow never reads it, because it packages with `--publish never` and uploads through `gh release`. Editing that block does not redirect the workflow's Release, and dispatching the workflow from a fork publishes to the fork.

### Version and tag are independent

Nothing synchronises the tag name with the `version` field. Tagging `dsh-v0.2.0` while [apps/desktop/package.json](../apps/desktop/package.json) still says `0.1.0-rc.5` produces a Release named `Gyaani dsh-v0.2.0` containing `Gyaani Setup 0.1.0-rc.5.exe`, and `electron-updater` compares the `version` field rather than the tag. Bump the version in the same commit you tag.

## Pushing changes

This checkout has several remotes; confirm the target before pushing.

```bash
git remote -v
```

| Remote | Repository | Role |
| --- | --- | --- |
| `upstream` | `deepseek-ai/deepseek-harness` | Public upstream; never push |
| `origin` | `shirshag/deepseek-harness` | Personal fork |
| `ifix` | `shirshag/deepseek-harness-ifix` | Personal iFIX fork |
| `release5` | `iFIXtechGlobal/Gyaani-Ai-Workbench-FE-BE-Release5` | Product repository |

Push a branch and open a pull request rather than pushing to a default branch:

```bash
git push release5 HEAD:refs/heads/my-branch
gh pr create --repo iFIXtechGlobal/Gyaani-Ai-Workbench-FE-BE-Release5 --base development --head my-branch
```

Run the repository's gates before pushing — at minimum `pnpm run typecheck`, `pnpm run lint`, the test suites for the packages you touched, and `pnpm run doc-sync` when documentation changed.

## Verifying a build

The desktop application resolves its shipped skills and agent presets from paths inside `app.asar`, and `ctx.fs` cannot read an archive. `asarUnpack` therefore places `node_modules/@gyaani/dsh/config/**` beside the archive as ordinary files. Confirm that after a build:

```bash
ls apps/desktop/release/win-unpacked/resources/app.asar.unpacked/node_modules/@gyaani/dsh/config/skills
```

Real `docx`, `pptx`, and `xlsx` directories must be present. If that path is missing, skills will not load in the packaged application and their bundled scripts will not run.

To inspect the packaged application without installing it, run the Electron binary in Node mode:

```bash
cd apps/desktop/release/win-unpacked
ELECTRON_RUN_AS_NODE=1 ./Gyaani.exe -p process.versions.electron
```

## Troubleshooting

- **The signing error above** — expected locally; see "Code signing blocks a local build by default" above.
- **The `verify` job fails immediately** — the ref does not match `dsh-v*`, or `publish` was left `false`.
- **The installer is missing recent changes** — `dist` rebuilds from the current working tree, so confirm the branch with `git branch --show-current` before building.
- **The installed application behaves like an older build** — installing does not replace a running instance; quit the application, then install.
