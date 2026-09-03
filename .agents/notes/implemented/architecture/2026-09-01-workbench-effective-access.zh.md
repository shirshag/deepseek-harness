# Agent Note：Workbench 自主管理有效访问会话与导航授权

Status：implemented

[English](2026-09-01-workbench-effective-access.md) | 中文

## 决定

独立运行的 Workbench 从同源浏览器存储启动，不复制 Super Admin 会话，也不共享应用状态。外壳在构建时校验 `VITE_API_ROOT`、`VITE_MAIN_APP_URL` 和 `VITE_APP_BASE_PATH`，通过 Cordis 提供校验后的值，并挂载在 `/workbench/`。访问插件只接受配置的 API 根路径下的根相对 API 路径，并且只在受保护请求中以 bearer header 方式附加访问令牌。它不构造 cookie header，不复制 cURL header，也不在 URL 中放入令牌。

插件读取 `access_token`、`refresh_token` 和毫秒级 `token_expires_at`，然后在访问令牌不可用或距离到期不足 30 秒时刷新。主动刷新与响应 `401` 的重试共用一个进行中的刷新请求。刷新返回值会替换浏览器存储；响应没有轮换令牌时保留当前刷新令牌；并发布不含值的 `auth:token-refreshed` 通知。刷新失败或第二次 `401` 会清除 Workbench 状态，发出 `auth:unauthorized`，并跳转到配置的主应用 URL。

启动顺序是：读取令牌、执行必要刷新、调用 `GET /v1/access/effective`，然后渲染受保护的应用。只有 `{ success: true, data }` 能创建 ready 快照。失败的 envelope、不完整数据、网络错误和非认证 HTTP 错误都保留为可重试状态，并保持会话。快照保留带品牌的用户、客户和组织标识符，按 `module_code` 索引的模块、角色，以及同时以数组和集合保存的权限。已选组织必须仍在返回的成员资格中；否则 Workbench 选择 `primary`，然后选择第一个成员资格；空组织列表仍是有效结果。

标签页通过 `BroadcastChannel("auth_channel")` 和 storage 事件同步，消息中不含令牌值。更新会在 generation fence 后重新读取令牌并重新获取有效访问；移除令牌会立即清除受保护渲染并跳转。

Dashboard 和 Knowledge Base 导航共用一张策略表。每个入口都要求模块 `knowledge_base` 和精确的功能权限。有效访问响应接受角色字符串或带有非空 `role_code` 的角色记录，并将规范化后的角色代码仅作为描述数据保留：`platform_super_admin` 及任何其他角色代码都没有授权效果。首个版本隐藏不可用菜单项，同时保留既有的仅高亮行为；路由、变更操作、组织切换和 Super Admin 链接属于独立工作。

## 后果

访问门会在有效访问请求 ready 前阻止完整受保护界面显示，包括跨标签页更新期间。后端仍是授权的权威层，Workbench 在验证当前会话前不会展示不可用入口。配置提供者让动态加载的插件使用部署配置，而无需读取 `import.meta.env`。

这个 Workbench 专用浏览器会话与现有的 [API 浏览器信任说明](2026-07-28-api-browser-trust-boundary.md) 中的载体级 API 浏览器信任保护分离，也与 [配置平面说明](2026-07-30-config-plane-boundaries.md) 描述的 Web 配置平面分离。
