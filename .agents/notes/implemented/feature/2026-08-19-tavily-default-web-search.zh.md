# Agent Note: Tavily as the default Web search provider

Status: implemented

[English](2026-08-19-tavily-default-web-search.md) | 中文

## 问题

已发布的 `web_search` 路由通过 DeepSeek 的 Anthropic 兼容 Messages API 使用原生服务端工具。每次搜索都会产生单独的模型请求，共用聊天模型凭据，并且即使消耗了模型延迟与 token，也可能不返回结构化搜索块。Gyaani 需要专用检索提供方，让结果数量与片段直接映射到现有 Web 能力。

## 决策

基础 bundle 选择提供方 id 为 `tavily` 的 `@gyaani/dsh-web-search-tavily`。该提供方使用 Bearer 认证调用 Tavily `POST /search`，把工具的来源上限作为 `max_results` 转发，并将排序后的结果内容映射到提供方中立的 `WebSearchResult`。它在每次操作时通过 credentials 服务解析 `TAVILY_API_KEY`，并持有 Web 插件卡片公开的 `web-search-tavily` Settings 分节。

DeepSeek、Exa 与 Perplexity 实现仍可供 patch 层组合使用。模型可见的 `web_search` 名称、schema、结果渲染、会话日志与最终来源上限保持提供方中立。Tavily Extract 不会作为 `web_fetch` 挂载；通过远程提取服务接受模型选择的 URL，需要单独决定 URL 策略与数据披露规则。

## 考虑过的替代方案

**继续把 DeepSeek 搜索作为默认值。** 未采用，因为完整的辅助 Messages 请求比 Tavily 专用端点更重，也不是检索的直接实现。

**在同一变更中用 Tavily Extract 替换 `web_fetch`。** 未采用，因为搜索提供方选择并不决定哪些 URL 可以离开 Host，也不决定远程提取服务可以接收什么内容。

**复用 `DEEPSEEK_API_KEY`。** 未采用，因为 Tavily 使用独立凭据与账户。共用引用会让提供方选择把密钥发送到错误的服务。

## 后果

已发布的 Web 与 headless profile 需要 `TAVILY_API_KEY` 才能使用 `web_search`；DeepSeek 模型凭据不再授权搜索。搜索使用提供方中立的 30 秒工具超时，而不是原先为辅助模型预留的 60 秒。Tavily 的 `searchDepth`、`chunksPerSource`、`topic` 与可选生成答案是部署设置；每次请求的筛选项会延期到 Web Service Definition 能够不使用提供方名称表达它们时。

聚焦提供方测试固定认证、请求映射、响应映射、取消、错误、Settings 热更新与注册释放。组装后的 Web 场景让真实 Tavily 提供方调用本地确定性端点，并固定持久化且经过上限裁剪的工具结果。
