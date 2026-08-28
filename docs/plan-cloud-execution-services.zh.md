# Plan: 自研云端执行服务（`dsh-cloud` 族）

[English](plan-cloud-execution-services.md) | 中文

已锁定的决策：**自有 VM 上的 Docker**、**WebSocket 流式传输**、完整范围（fs + subprocess + PTY/LSP + `run_code`）、沙箱镜像含 **Node + Python + LibreOffice**。

## 架构

```
Harness (host process)                    Your VMs (Docker hosts)
+---------------------------+   WebSocket  +------------------------------+
| dsh-cloud          owner   |<----------->| gateway  (container lifecycle)|
| dsh-fs-cloud      ctx.fs   |  JSON-RPC   |   +--> docker run sandbox     |
| dsh-subprocess-cloud      |  + streams   |         +- guest agent --+    |
| dsh-code-runtime-cloud    |             |   container = one session      |
+---------------------------+             +------------------------------+
Consumers unchanged: dsh-bash-local, dsh-terminal-bash, dsh-lsp-stdio,
dsh-tool-bash, dsh-tool-fs, dsh-tool-terminal, Code Mode tool
```

三个新工件，全部位于新的包组 `packages/cloud/`（镜像 `packages/e2b/`）：

| 工件 | 类型 | 角色 |
|---|---|---|
| `dsh-cloud` | Cordis 插件（owner） | WebSocket 会话句柄，一个容器对应一个会话，超时/销毁时清理 |
| `dsh-cloud-protocol` | 共享库 | 线上消息、分帧、guest API 面 —— 由 host 与 guest 共同导入 |
| `dsh-fs-cloud` / `dsh-subprocess-cloud` / `dsh-code-runtime-cloud` | Cordis 插件 | 在该协议之上实现三个服务定义 |
| `cloud-guest` | Node 服务（tsdown 构建） | 运行在容器*内部*：spawn/kill/PTY/文件系统/code-run 适配器 |
| `cloud-gateway` | Node 服务 | 运行在你的 VM 上：Docker 生命周期、认证、WebSocket 终结 |

## 阶段 0 —— 线上协议（`cloud-protocol`）

- 单条 WebSocket 上的 JSON-RPC 2.0；stdio/PTY 字节使用**二进制帧**（原始、有背压）；控制走 JSON 帧。
- 请求/响应、用于信号/取消的一次性 *notification*，以及为 stdout/stderr/PTY 输出与 code-runtime 日志增量准备的 **流通道**（按 id 区分）。
- Guest API 面：`resolveExecutable`、`spawn`+`stdin`+`collect`、`killGroup`(TERM/KILL)、`waitForExit`、`pty.spawn/write/signal/terminate`、`fs.*`（`FileSystem` 方法的镜像）、`code.run` + 双向 binding RPC。
- 环境卫生契约（源自 `subprocess-e2b`）：guest 清洗 `DSH_*` 与形似凭据（`*KEY*`,`*SECRET*`,`*TOKEN*`）的名字；只有显式 `spec.env` 条目可以通过。
- 取消：每个长操作携带 abort；guest 在分配前遵守 owned-startup-abort。

## 阶段 1 —— Owner + gateway + 容器生命周期

- `dsh-cloud` 镜像 `packages/e2b/e2b/src/index.ts:74`（`E2BRuntime`）：配置 `{ endpoint, token, cwd, timeoutMs }`，惰性 `getSession()`，销毁容器的 `ctx.effect()` 清理；对已死亡会话做 `SandboxNotFoundError` 式静默处理。
- `cloud-gateway`：通过 Docker SDK create/start/exec guest，接入 WebSocket，在断开/超时时销毁。为你的 VM 提供 `docker-compose.yml`。认证即你的 token（绝不转发进容器）。

## 阶段 2 —— `fs-cloud`

- 扩展 `FileSystem`（`packages/fs/fs/src/index.ts:86`），全部 12 个方法：`resolve`、`processPath`、`fileUrl`、`contains`、`stat`、`lstat`、`readText`、`streamText`、`readBytes`、`listDir`、`writeText`、`editText`。
- 直接从 `fs-e2b/src/index.ts` 移植：规范路径 NUL 分帧 base64、版本哈希、逐目标写锁、原子 staging + rename、行尾保留、错误映射（`FS_*` 代码）、二进制拒绝。

## 阶段 3 —— `subprocess-cloud`

- 扩展 `SubprocessRuntime`（`packages/subprocess/subprocess/src/index.ts:102`）：`resolveExecutable`、`spawn`、`spawnTerminal`。
- `packages/subprocess/subprocess/src/types.ts` 中的契约就是规格。硬骨头从 `subprocess-e2b` 移植（其 README 就是坑点目录）：
  - 远端异步启动，group-id 发布前保持 `pid=-1`；owned startup abort
  - 经由 `setsid --wait` 的 Linux 进程组、私有状态文件、TERM→宽限→KILL 升级
  - stdio 投影：有界 spill 文件、分块 base64 传输、pipe/inherit/collect 模式、断流时的 `graceMs` 排空
  - PTY：字节传输、经 mode-0600 文件传递的精确 argv 与清洗后的 env、前台组信号、可重试等待的 `terminate()`
  - 沙箱消失即静默；无关失败保持可观察
- WS 背压取代 E2B SDK 的回调 —— E2B POC 的宿主内存保留限制在此可以被打败。

## 阶段 4 —— `code-runtime-cloud`（云上 `run_code`）

- 扩展 `CodeRuntime`（`packages/code-runtime/code-runtime/src/index.ts:102`）：`language: 'typescript'`（之后可选加 python 后端），`isolation: 'container'`，实现 `run(request)`。
- 双向 **binding 桥** —— 全新的难点：程序在容器内运行并携带引导代码（port `code-runtime-worker-thread/src/bootstrap.ts`）；对 `bindings` 的调用经 WS 编组回宿主，执行宿主函数后返回 `CodeJsonValue`。
- 保持可移植性契约（`index.ts:40-87` 的保留全局/错误成员/保留词）、预算、循环中的硬中断、有序日志捕获、输出上限、失败分类（`types.ts:103`）、销毁时终止在跑的运行。
- 待定：它与 bash 运行在同一容器内（共享 fs 世界），还是每次运行新容器？出于工件连续性建议同容器。

## 阶段 5 —— 镜像、组合、验证

- **Dockerfile**：Node + Python + LibreOffice，打包 `cloud-guest`，entrypoint 脚本。
- **组合 overlay** `examples/headless-agent/cloud.cordis.yml`（镜像 `e2b.cordis.yml`）：禁用 `dsh-subprocess-local`/`dsh-fs-local`/`dsh-code-runtime-worker-thread`，挂载 cloud 提供方；维持单一世界不变量（`cloud.cwd` == `sandbox-policy.workspaceRoot`）。
- **测试/门禁**（仓库规则）：无密钥 Loader 冒烟 + snapshot、逐文件覆盖率、各包 `./invariant`、README/JSDoc、`examples/package.json` 依赖 + tsconfig references、`doc-sync`、README“已知限制”条目。

## 建议顺序与里程碑

1. **M1 (P0–P2)**：协议 + owner + gateway + `fs-cloud` + `subprocess-cloud` → 云上 bash/fs 工具链 → PPT/文档/PDF 生成即刻可用。
2. **M2 (P3)**：`code-runtime-cloud`。
3. **M3 (P4)**：加固（背压、kill 升级、超时、安全），真实部署，文档。

## 风险 / 待确认决策

- **Guest↔gateway 信任**：guest 运行沙箱自己的命令 —— 假设容器即信任边界；宿主密钥完全不进入。
- **`run_code` binding 桥是全新传输** —— 无参考实现；为设计与测试预留时间。
- **WS 上的 PTY 保真度**（字节序、背压、向前台组发信号）是最繁琐的部分；时间紧张可把 PTY/LSP 推迟到 M2。
- **命名**：暂定 `dsh-cloud` 族 —— 请确认，或在脚手架之前改用如 `dsh-remote`/`dsh-workerd`。
