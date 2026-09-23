# @gyaani/dsh-workbench-identity

[English](README.md) | 中文

Workbench 身份能力缝的服务定义（`ctx.workbenchIdentity`）：把调用方出示的凭据转换为已验证的主体。`verify(credential, signal)` 返回 `WorkbenchPrincipal` —— 包含 `clientId`、`organizationId`、`userId`、`permissions`、`verifiedUntil` —— 或者返回未能通过的原因。`forget(bearer)` 在登出时丢弃已保留的验证结果。

Workbench 访问令牌对 Host 而言是不透明的：本仓库中没有任何代码解析其声明，也没有可校验的签名密钥。因此身份只能通过**询问**身份服务端来建立，而本能力缝是唯一发生此事的地方。提供方负责决定询问哪个服务端、答复可复用多久，以及如何对失败分类。

## 组合方式

只组合一个提供方。`@gyaani/dsh-workbench-identity-admin-api` 面向 Gyaani Admin API 进行验证。消费者声明 `inject: ['workbenchIdentity']`；若某部署形态可以合法地不挂载任何提供方，则使用 `ctx.get('workbenchIdentity')` 读取。

## 契约

**失败是返回的，不是抛出的。** 对调用方而言，"凭据被拒绝"与"身份服务端不可用"应得到不同的答复，而异常通道会把两者压缩进同一个 `catch`。因此 `verify` 抛出的错误只意味着程序缺陷，绝不表示调用方被拒。`WorkbenchIdentityFailure` 把 `unauthenticated`（原因为 `missing`、`expired`、`rejected` 或 `no-organization`）与 `unavailable` 区分开，后者应由调用方重试而非登出。

**bearer 是瞬态的。** 它可以被发送给身份服务端并被哈希为缓存键，但不得出现在任何被保留的结构、日志行或返回的失败详情中。泄漏它的提供方会把每一处诊断面都变成凭据仓库。

**`organizationId` 是必填的。** 无组织的令牌没有作用域，因此在验证阶段即被拒绝，而不是作为残缺主体流向消费者，迫使下游每一处检查都重新判断一次。

**新鲜度归提供方所有。** 提供方可以从有界缓存中提供结果；消费者不得跨操作缓存，从而使被吊销的凭据在提供方的界限内失效，而不是在某个消费者的界限内。

## 模型体验

无，因为身份验证属于主机侧认证，不会进入提示词、工具 schema 或模型可见内容。

#### KV 缓存影响

无；此处内容不进入模型可见前缀。

## 已知限制与后续工作

- **无法离线验证** —— 每个提供方都需要可达的身份服务端；只要令牌保持不透明，就不存在绕开往返的密码学路径。
- **`forget` 只接收 bearer** —— 若提供方的缓存键不止包含凭据，则无法精确驱逐，可能清除多于该条的条目。
- **无吊销推送** —— 服务端吊销的凭据会持续可用，直到提供方的新鲜度界限到期。
