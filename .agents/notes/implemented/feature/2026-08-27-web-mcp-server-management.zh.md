# Agent Note：Web MCP 服务器管理

状态：已实现

[English](2026-08-27-web-mcp-server-management.md)

## 问题

MCP 服务器此前需要手写 Cordis 条目，因此 Web 应用无法在启动后添加或管理服务器。

## 决策

Web profile 挂载 `@gyaani/dsh-mcp-client/manager` 的 `McpServerManager`。它拥有 `mcp` 设置命名空间，把已启用的已保存定义协调为实时 `mcp-client` Loader 条目，并在定义停用或删除时移除条目。插件设置分区为每个 Web 会话编辑该目录。

受管理的定义为 stdio 环境变量和 HTTP 标头记录凭据引用。`mcp-client` 只在建立传输时解析引用，并在该引用变更时重新连接。设置仅保存引用，不保存密钥值。

## 考虑过的替代方案

不采用从浏览器写入任意 `cordis.patch.yml`。补丁能够修改整个进程组合并允许 JavaScript 表达式，而 MCP 目录只需要经过验证的服务器记录。

## 后果

Web MCP 管理继续通过现有 settings 和 credentials API 限制在 loopback。高级重连和超时调节仍可用于手动组合的 MCP 条目；Web 编辑器使用桥接器默认值。
