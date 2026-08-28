# Agent Note: Web MCP server management

Status: implemented

[中文](2026-08-27-web-mcp-server-management.zh.md)

## Problem

MCP servers required hand-written Cordis entries, which made the Web application unable to add or manage a server after startup.

## Decision

The Web profile mounts `McpServerManager` from `@gyaani/dsh-mcp-client/manager`. It owns the `mcp` settings namespace, reconciles enabled saved definitions into live `mcp-client` Loader entries, and removes those entries when a definition is disabled or deleted. The Plugins settings section edits that directory for every Web session.

Managed definitions carry credential references for stdio environment variables and HTTP headers. `mcp-client` resolves a reference only while it opens a transport and reconnects when that reference changes. Settings retain references, not secret values.

## Alternatives considered

Writing arbitrary `cordis.patch.yml` from the browser was rejected. A patch can alter the whole process composition and admits JavaScript expressions, while an MCP directory needs only validated server records.

## Consequences

Web MCP management remains loopback-only through the existing settings and credential APIs. Advanced reconnect and timeout tuning remains available to manually composed MCP entries; the Web editor uses the bridge defaults.
