# @gyaani/dsh-access-envelope

[English](README.md) | 中文

Workbench 有效访问协议的唯一定义。`resolveApiPath()` 把根相对路径解析为配置的 API 根之下的绝对 URL；`normalizeEffectiveAccess()` 校验 `GET /v1/access/effective` 的响应并归一化为 `EffectiveAccessSnapshot`；`selectOrganization()` 从返回的成员列表中选出一个组织。身份品牌类型 `WorkbenchUserId`、`WorkbenchClientId`、`WorkbenchOrgId` 也在此声明。

三个独立打包、互不共享 Cordis 图的消费者使用该协议：浏览器访问插件（`dsh-client-access`）、Web 壳层登录前的登录适配器（`dsh-client-web`），以及 Host 身份提供方（`dsh-workbench-identity-admin-api`）。在本包出现之前，路径规则已存在两份，分别位于 `access/service.ts` 与 `login-api.ts`；Host 再抄一份就会变成第三份。

## 组合方式

本包是共享库，不是 Cordis 插件。它刻意不依赖 DOM、`node:` 以及任何 Cordis `Context` 合并：Host 与 Client 两个类型检查程序会在相同的键上合并 `Context`，因此同时被两侧引用的模块不能自带合并。它只依赖 Web 标准的 `URL`，Node 22 与所有浏览器均原生提供。

## 契约

`resolveApiPath` 会拒绝非根相对、协议相对、含反斜杠或越出配置前缀的路径，并折叠重复的 `/v1` 段，使调用方始终书写完整路径，无需关心部署的根是否已以 `/v1` 结尾。其 `subject` 参数用于在诊断信息中指明调用方。

`normalizeEffectiveAccess` 将响应视为不可信输入：信封必须携带 `success: true`，每个身份字段必须是非空字符串。它返回不含组织选择的冻结数据，由调用方自行决定当前活跃组织。

`selectOrganization` 按 `preferred` → `primary` → 首个 的顺序解析。不在列表中的 `preferred` 永远不会中选。Host 正依赖于此：请求所**声明**的组织只是一个请求，绝不是授权，调用方的实际成员关系才是唯一权威。

## 模型体验

无，因为本包位于认证路径上，不会进入提示词、工具 schema 或模型可见内容。

#### KV 缓存影响

无；此处内容不进入模型可见前缀。

## 已知限制与后续工作

- **不解析令牌** —— Workbench 访问令牌是不透明的，身份只能通过询问服务端建立。本包校验答复，无法离线验证凭据。
- **响应结构由服务端定义** —— 归一化只固定消费者依赖的字段，其余原样透传且不做解读，因此服务端字段改名会在此处显式失败，而不是在消费者处。
