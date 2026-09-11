# Agent Note: 安全加载并构建 Electron 更新器主进程

Status: implemented

[English](2026-09-11-electron-updater-commonjs-import.md) | 中文

## Problem

Electron main process 是 ESM 模块，但 `electron-updater` 提供的是 CommonJS 入口。将 `autoUpdater` 作为 ESM 命名导入会使打包后的应用在启动前失败。

## Decision

`apps/desktop/src/startup.ts` 导入更新器包的默认导出，并从该模块对象取得 `autoUpdater`。Electron 的 ESM loader 通过默认导出提供 CommonJS 模块，而更新器仍是 desktop bundle 的外部运行时依赖。

desktop 的 `build` 脚本先生成 TypeScript 启动模块，再打包其 ESM main-process 入口和 CommonJS preload。`dist` 和 `dist:publish` 会在 Electron Builder 打包应用之前运行 workspace root 构建，使每个 workspace runtime dependency 都具有最新的 `lib` artifacts。

## Alternatives considered

**保留命名导入。** 它依赖 Electron loader 不为此模块提供的命名导出合成，因而会阻止应用启动。

**打包 `electron-updater`。** desktop bundle 有意将 Electron 和原生运行时依赖保留为外部依赖；打包更新器会改变该打包规则，而不是修复互操作错误。

**打包前只构建 `apps/desktop`。** 它的 TypeScript project build 可以 type-check 被引用的包，却不会生成它们的 runtime artifacts，从而使安装程序包含较旧的 `dsh-app-boot` profile template。

## Consequences

更新器调用和更新行为保持不变，并且每个 desktop 发布版都包含最新的启动模块和 profile templates。未来若更新器入口改为原生 ESM，可在验证打包后的 Electron 运行时后使用其文档化的导出。
