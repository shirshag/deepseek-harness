# @gyaani/dsh-client-access

[English](README.md) | 中文

Workbench 浏览器认证与有效访问插件。Web 外壳校验部署配置并将其作为 `workbenchConfig` 提供；这个立即加载的插件负责本地 token 读取、刷新、有效访问获取、已选组织持久化，以及保护 UI 使用的可观察访问状态。

Token 只从同源 `localStorage` 读取：`access_token`、`refresh_token` 和毫秒级 `token_expires_at`。受保护请求只接受位于配置 API 根路径下的根相对路径，并附加一个 `Authorization: Bearer` 请求头。已经以 `/v1` 结尾的 API 根路径不会被重复拼接：以 `/v1/` 开头的请求路径会去掉自身前缀，因此 `.../api/gyaani` 和 `.../api/gyaani/v1` 解析到同一端点。该服务绝不添加 cookie 请求头、复制请求头或把 token 放进 URL。缺失 access token 只能通过 refresh token 恢复。过期时间在 30 秒内时开始刷新，持久化替换值并保留未轮换的 refresh token；主动请求与排队的 `401` 重试都共享单飞刷新。无法恢复的刷新或第二次 `401` 会清除本地状态、发出 `auth:unauthorized`，并重定向到外壳自有的 Workbench 登录路由 `<app-base>/login`。`signOut()` 按用户请求结束会话，并走同一套清理流程 —— 清除 token、向同源的其他标签页广播移除、并重定向 —— 因为主动登出与过期登出最终都把浏览器带到同一个地方。

`GET /v1/access/effective` 仅为 `{ success: true, data }` 创建已认证快照。网络失败、非认证 HTTP 错误、未成功信封和不完整数据会保留 token 存储并暴露可重试错误。返回的成员资格依次选择持久化且有效的 `org_id`、`primary` 成员资格和第一个成员资格；空组织列表仍然有效。`BroadcastChannel("auth_channel")` 与 `storage` 事件只包含变更种类。Token 更新在代际围栏后重新加载有效访问；token 移除会清除受保护状态并重定向。

`WORKBENCH_POLICIES` 集中管理首个版本的仪表板和知识库规则。每条规则都要求模块 `knowledge_base` 和其命名权限。`roles` 接受角色字符串或带非空 `role_code` 的角色记录，保留规范化角色代码供展示，且从不授权访问，包括 `platform_super_admin`。

在 `/login` 上，本插件不启动浏览器会话，而是安装一个只拒绝的服务：状态为 `unauthorized`，拒绝每条策略与每个受保护请求，因此注入 `workbenchAccess` 的入口仍能激活，而表单本身既得不到授权，也不会被重定向。完成的密码登录会将 `access_token`、`refresh_token` 和 `token_expires_at` 写入同源 `localStorage`；返回应用根路径后，本插件通过上述路径读取真实会话。查询字符串 fixture 只保留为测试支持，登录路由永远不会创建它。

线路侧也读取本服务，通过三个不与 `requestProtected` 共用的成员。`callerBearer()` 会刷新陈旧令牌并返回它，但以返回 `undefined` 报告会话丢失，而不是发起跳转：它在每次 unary 调用与流打开时都会运行，其中任何一次跳转都会在用户输入到一半时把页面丢弃。`activeOrgId()` 把已选成员关系作为声明报出，由 Host 对照真实成员关系解析。`whenSettled()` 在本标签页确知自己是否持有会话后（无论哪个方向）兑现，从而让已登出的浏览器显示登录路由，而不是在其后不断重连。

## 模型体验

无。此包读取浏览器会话状态并调用 Workbench HTTP 端点；它不组装或发送模型请求。

#### KV Cache 影响

无。此包既不组装也不发送提供方请求。

## 已知限制与暂缓事项

- **没有路由或变更强制执行** — 此版本只提供集中式仪表板和知识库导航策略；路由防护、CRUD 控制和其余产品权限暂缓。
- **没有组织切换器** — 所选组织遵循返回的成员资格和持久化的 `org_id`；用户无法在此插件中更改它。
- **没有 Super Admin 导航集成** — 重定向目标只是配置；此插件既不嵌入也不与其他应用共享状态。
