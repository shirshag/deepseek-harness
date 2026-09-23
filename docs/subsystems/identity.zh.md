# 调用方身份

[English](identity.md) | 中文

[dsh-workbench-identity](../../packages/identity/workbench-identity) 的身份能力缝为 Host 回答一个问题：是谁在发起这次调用？Workbench 访问令牌是不透明的 —— 本仓库没有任何代码解析其声明，也没有可校验的签名密钥 —— 因此身份只能通过把凭据出示给身份服务端并读取答复来建立。[dsh-workbench-identity-admin-api](../../packages/identity/workbench-identity-admin-api) 面向 `GET /v1/access/effective` 完成此事。

这与 [用户凭据](credentials.md) 不同，后者负责把**我们的**秘密挡在配置之外。那个能力缝回答"这个提供方的 API key 是什么"；本能力缝回答"哪位用户在调用我们，以及能否相信其自称"。混淆两者，正是配置值变成认证决策的途径。

来源：[`packages/identity/workbench-identity/src/index.ts`](../../packages/identity/workbench-identity/src/index.ts)

## 调用方出示什么

凭据仅在其被传入的那次 `verify` 调用期间有效。`bearer` 是调用方的实时访问令牌；下游任何环节都不得保留、记录、转发它，或将其置入错误详情，需要缓存键的提供方应通过哈希派生。

`declaredOrganizationId` 是**请求**，不是授权。浏览器的活跃组织存放在 Host 无法读取的同源存储中，因此由调用方声明，再由提供方对照服务端返回的成员关系解析。不在该列表中的组织会被拒绝 —— 否则一个请求头就能自行扩大作用域。

```ts type-equiv
/**
 * One caller's presented credential, valid only for the duration of the
 * `verify` call it is passed to.
 *
 * `bearer` is the caller's live access token. Nothing downstream of `verify`
 * may retain, log, retransmit, or place it in an error's details: a provider
 * that needs a cache key derives one by hashing it.
 */
interface WorkbenchCredential {
  /** The caller's bearer token, without the `Bearer ` scheme prefix. */
  readonly bearer: string
  /**
   * Organization the caller declares it is acting in. A declared value is a
   * *request*, never a grant: the provider resolves it against the
   * memberships the server returns, and an organization the caller is not a
   * member of is refused rather than honoured.
   */
  readonly declaredOrganizationId?: string
}
```

## 验证产出什么

`verify` **返回**失败而不是抛出。对调用方而言，"凭据被拒绝"与"身份服务端不可用"应得到不同的答复：前者意味着重新登录，后者意味着重试。异常通道会把两者压缩进同一个 `catch`，而这种压缩默认落到错误的一侧 —— 一次故障会把所有用户都登出。因此 `verify` 抛出的错误只意味着程序缺陷，绝不表示调用方被拒。

主体上的 `organizationId` 是必填的。无组织的令牌没有作用域，因此在验证阶段即被拒绝，而不是作为残缺主体流向消费者，迫使下游每一处检查都重新判断一次。

```ts type-equiv
/** Outcome of one verification. */
type WorkbenchIdentityResult =
  | { readonly ok: true; readonly principal: WorkbenchPrincipal }
  | { readonly ok: false; readonly failure: WorkbenchIdentityFailure }
```

## 新鲜度

提供方可以从有界缓存中提供结果；消费者不得跨操作缓存，从而使被吊销的凭据在提供方的界限内失效，而不是在某个消费者的界限内。由于提供方看不到不透明令牌的过期时刻，使吊销生效的是这个界限，而非令牌自身的有效期 —— 这使它成为与安全相关的设置，而不是性能旋钮。

验证是单飞的：一次页面加载会以同一令牌发起多个独立调用，若不去重，身份服务端的负载将追随我们的内部调用图而非我们的用户数。中止的调用方只放弃自己的等待，不取消共享的往返。`unavailable` 结果绝不缓存，因此一次短暂故障不会把每个调用方钉死在失败状态直到正向 TTL 结束。

## 共享信封

[dsh-access-envelope](../../packages/identity/access-envelope) 承载有效访问协议本身 —— 路径解析、响应归一化、组织选择，以及身份品牌类型。它不依赖 DOM、`node:` 与任何 Cordis `Context` 合并，因为 Host 与 Client 两个类型检查程序会在相同的键上合并 `Context`；同时被两侧引用的模块不能自带合并。正是这一点让浏览器访问插件、Web 壳层登录适配器与 Host 提供方共享同一份协议定义，而不是三份。
