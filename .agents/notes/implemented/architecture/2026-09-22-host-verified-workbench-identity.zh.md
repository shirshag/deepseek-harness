# Agent Note: 主机侧验证的 Workbench 身份

Status: implemented

[English](2026-09-22-host-verified-workbench-identity.md) | 中文

## 问题

Host 完全不知道是谁在调用它。

Workbench bearer 只存在于浏览器中：`WorkbenchAccess` 把它附加到 Admin API 调用上，别处一概没有，而 apiproxy 载体只设置一个头 `content-type`。真正的身份 —— `user_id`、`client_id`、组织成员关系 —— 来自 `GET /v1/access/effective`，且该令牌是**不透明的**：本仓库没有任何代码解析其声明，也没有可校验的签名密钥。Host 的 `/api` 仅由 `isTrustedApiRequest` 把守，那是一道针对混淆代理的 Host/Origin 检查，其自身的 ADR 明确将远程认证推迟处理。

这个缺口挡住了按用户持久化对话。会话当前是无归属存储的，要把它们限定到某个用户，首先需要 Host 对每一次调用都知道是谁在发起 —— 并且要从它能够验证的凭据中得知，而不是从客户端自称的值中得知。

要确立这一点就需要一次到身份服务端的往返，而这带来三个天真实现都会做错的问题：事后如何处置凭据、多久询问一次，以及如何区分"你无权"与"我查不到"。

## 决策

一个能力缝 `ctx.workbenchIdentity`，包含服务定义（`dsh-workbench-identity`）与一个提供方（`dsh-workbench-identity-admin-api`）。`verify(credential)` 返回 `WorkbenchPrincipal` —— `clientId`、`organizationId`、`userId`、`permissions`、`verifiedUntil` —— 或者返回未能通过的原因。

四条规则承载了主要分量。

**失败是返回的，不是抛出的。** 对调用方而言，"凭据被拒绝"与"身份服务端不可用"应得到不同的答复：前者意味着重新登录，后者意味着重试。异常通道会把两者压缩进同一个 `catch`，而这种压缩默认落到错误的一侧 —— 一次故障会把所有用户都登出。`WorkbenchIdentityFailure` 将 `unauthenticated` 与 `unavailable` 区分开，此后 `verify` 抛出的错误只意味着程序缺陷，绝不表示调用方被拒。

**bearer 是瞬态的。** 它只到达一个 `Authorization` 头与一次 SHA-256 哈希，不出现在任何被保留的结构、日志行或失败详情中。缓存以 `sha256(bearer, NUL, declaredOrganizationId)` 为键，值是主体。没有这条规则，缓存本身**就是**凭据仓库，任何转储它的诊断都会变成凭据泄漏。

**`organizationId` 是必填的，且声明的组织是请求而非授权。** 浏览器的活跃组织存放在 Host 无法读取的同源存储中，因此由调用方在请求头中声明。声明值会对照服务端返回的成员关系解析，不在其中即被拒绝 —— 否则一个请求头就能自行扩大作用域，而这正是整个攻击面。拒绝信息不提及任何组织，因而无法用于枚举成员关系。无组织的令牌在验证阶段即被拒绝，而不是作为残缺主体流向消费者，迫使下游每一处检查都重新判断一次。

**新鲜度归提供方所有，且 `unavailable` 绝不缓存。** 一次页面加载会同时以同一令牌发起多个 RPC 与流打开，因此验证是单飞的：N 个并发调用方只造成一次往返。中止的调用方只放弃自己的等待，不取消共享调用，因为一个调用方的取消并不构成关于其他调用方的证据。保留量按 LRU 有界，因为令牌轮换每次刷新都会产生新键。而短暂故障绝不存储，否则一次抖动会把每个调用方钉死在失败状态直到正向 TTL 结束。

## 信封必须成为独立的包

原计划把共享的有效访问辅助函数放在身份服务定义的 `./access-envelope` 子路径下。在本仓库中这行不通。`tsconfig.client.json` 之所以拆分 Host 与 Client 两个类型检查程序，正是因为二者会在相同的键上合并 cordis `Context`，而 TypeScript 的项目引用是程序级的 —— 因此 Client 包引用身份服务定义会把 `ctx.workbenchIdentity` 及其可达的一切拖进浏览器程序。

因此 `@gyaani/dsh-access-envelope` 是一个独立的、不依赖 cordis 的叶子包，遵循已有文档记载的 `dsh-compaction/checkpoint` 先例。它只依赖 Web 标准的 `URL` —— 除此之外不依赖 DOM，不依赖 `node:`，不带 `Context` 合并 —— 因而三个消费者都能共享它。

这是在删除自有代码而非增加代码：`resolveApiPath` 与 `normalizeEffectiveAccess` 已经存在两份，分别位于 `access/service.ts` 与 `web/login-api.ts`，Host 再抄一份就会成为第三份，并被 `pnpm run duplication` 标记。身份品牌类型随之迁移，因为两个名义上不同的 `WorkbenchUserId` 正是品牌类型存在的意义所要防止的。

`selectOrganization` 也一并迁移，成为对"列表加偏好"的纯函数。浏览器仍负责存储其先前选择；Host 提供声明的请求头。一条规则，两个来源 —— 而 Host 对非成员组织的拒绝，正是这条共享规则"绝不采纳列表之外的偏好"的直接结果。

## 备选方案

- **在 Host 侧解析令牌。** 不可行：令牌不透明，既无声明结构也无密钥。即便它改为 JWT，本地校验签名与过期也得不到组织成员关系，那是服务端状态。
- **信任客户端发送的用户 id。** 一处伪造缝隙。客户端关于自身身份所断言的任何值都毫无价值，这正是 `WorkbenchCredential` 只携带 bearer 与**声明的**组织、而主体仅由服务端答复构建的原因。
- **拒绝时抛出异常。** 已在上文否决：它会在唯一决定用户能否继续工作的地方，使故障与拒绝无法区分。
- **缓存 `unavailable` 结果。** 否决：那会把短暂故障转化为持续故障。
- **完全不缓存。** 否决：一次页面加载的扇出会放大为与 Workbench 内部调用数相当的身份往返，使身份服务端的负载耦合于我们的调用图而非我们的用户数。

## 影响

Host 获得了单一的、经过认证的"谁在调用"概念，RPC 层可以穿透传递它，会话存储可以据此限定作用域。目前尚无人读取它：本次变更只添加能力缝并删除一处重复，按构造是行为中性的 —— 没有任何插件行组合该提供方。

`cacheTtlMs` 成为一项与安全相关的设置。使被吊销凭据失效的是它，而不是令牌自身的过期时间，因为提供方看不到不透明令牌的过期时刻。其默认值为 60 秒，而典型令牌有效期为 300 秒；若部署将其提高到超过令牌有效期，就会继续为服务端早已不再接受的凭据提供主体。

`GYAANI_ADMIN_API_ROOT` 是新增的 Host 环境值。`VITE_API_ROOT` 是浏览器构建期常量，无法承担此职责。
