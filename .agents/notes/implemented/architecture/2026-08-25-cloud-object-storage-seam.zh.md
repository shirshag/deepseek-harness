# Agent Note: 云端对象存储接缝——与文件系统接缝并存

Status: implemented

[English](2026-08-25-cloud-object-storage-seam.md) | 中文

## 问题

部署把任务数据放在云端对象存储中（首个案例是 Azure Blob），而 harness 中所有面向文件的能力 —— `read`/`write`/`edit`、`glob`/`grep`、bash —— 都通过 `ctx.fs` 与 `ctx.subprocess` 作用于本地执行世界。两股力量在此冲突：

1. 模型最终需要触达云端驻留的文件。
2. 用云后端取代 `ctx.fs` 会悄悄削弱一半工具集：`glob`/`grep` 按设计在本地以子进程方式运行 ripgrep，不扩展提供方契约；bash 在本地运行；而 blob 存储的扁平命名空间会迫使文件系统契约接受模拟目录与更弱的原子性，其本地实现依赖的正是真实文件系统语义。

把云存储挂载为 `ctx.fs` 还会把两个演化节奏不同的关注点绑在一起：*文件存放在哪里* 与 *计算运行在哪里*。E2B 族已经证明了相反的组合形态 —— 一个同时拥有 `ctx.fs` 和 `ctx.subprocess` 的远程执行世界 —— 当数据与计算一起移动时它是正确的，而当只有数据是远程时它就是错的。

## 决策

云端对象存储成为独立的能力接缝 `ctx.blobStore`，遵循[能力接缝模式](2026-06-13-capability-seams.md)，并采用 web 族的选择语义：

1. `@gyaani/dsh-blob-store`（`packages/cloud/blob-store`）负责提供方注册、选择、list/read/write 词汇、守护写意图（`createIfAbsent`、携带后端版本令牌的 `replaceIfVersion`）以及错误分类。它注册为 `ctx.blobStore` —— 是 `ctx.fs` 的兄弟，而不是替代者。
2. 提供方包注册具体后端；`@gyaani/dsh-blob-store-azure` 通过 SAS 认证的 REST 提供 Azure Blob 存储。
3. 模型可见工具是独立的 Consumer 角色（未来的 `dsh-tool-blob`），不属于本次变更。

路径相对于配置的包含性前缀并经过遍历攻击校验；提供方把每个操作都限制在自己的围栏之内，这替代了本地世界由 `fs-sandbox` 提供的逐路径沙箱。

Azure 提供方使用每次操作经 `ctx.credentials`（或启动环境）解析的 SAS 凭据认证，因此轮换后的密钥无需重启即可到达下一次调用。它通过注入的 `fetch` 直接访问 REST。

## Alternatives considered

- **云后端的 `ctx.fs` 实现** — 被否决作为主入口：它在构造上就会削弱 ripgrep 发现工具与本地执行的 bash，迫使 FileSystem 契约接受模拟目录与更弱的原子性，并把数据局部性与计算局部性耦合在一起。对于真正想要 blob 优先文件工具的部署，它仍然可以作为后续独立的提供方存在。
- **引入官方 `@azure/storage-blob` SDK** — 首个提供方被否决：SDK 的传输层无法离线伪造，使仓库的逐文件覆盖率门禁在每个测试通道都需要 Azurite 基础设施。本接缝需要的 REST 面（带条件头的 list/get/put）小到可以自持，注入 `fetch` 的传输让单元测试保持确定。若 SharedKey 签名或 OAuth 出现则重新评估。
- **不要接缝 —— 工具直接调用云 SDK** — 否决：提供方选择、凭据引用解析、错误词汇与取消语义将按工具重复实现，而不是由一处统一拥有。

## Consequences

- 新部署无需常驻计算即可获得云端文件访问：Azure 账单只有存储与出站流量。
- `glob`/`grep` 不能作用于云端根目录；调用方改用接缝列举，重度分析仍针对拉取到本地的副本进行，直到远程执行世界（E2B 形态的组合）被证明必要。
- 每项能力必须先进入接缝词汇，提供方才能暴露它 —— 破坏性操作（delete、copy）刻意尚无容身之处。
