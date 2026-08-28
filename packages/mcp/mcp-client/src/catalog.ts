/** Built-in business MCP integrations and their user-visible metadata. */

/** Stable identifier for a built-in integration. */
export type McpCatalogId = 'notion' | 'linear' | 'atlassian' | 'slack' | 'google-workspace' | 'microsoft-365'

/** Authentication model accepted by a built-in integration. */
export type McpCatalogAuth = 'dynamic-or-admin' | 'admin'

/** One built-in MCP integration. */
export interface McpCatalogEntry {
  /** Stable configuration and durable-settings identifier. */
  id: McpCatalogId
  /** Short label shown in Settings. */
  label: string
  /** Product capability shown before connection. */
  description: string
  /** Namespace used for the integration's model-visible tools. */
  serverName: string
  /** The transport required by the upstream server. */
  transport: 'streamable-http' | 'sse'
  /** Official endpoint when it is stable and does not require tenant setup. */
  defaultUrl?: string
  /** Whether the server can register a public OAuth client dynamically. */
  auth: McpCatalogAuth
}

/** Catalog entries the Web profile can add without accepting browser-supplied endpoints. */
export const MCP_CATALOG: readonly McpCatalogEntry[] = [
  {
    id: 'notion', label: 'Notion', description: 'Search and update workspace pages.', serverName: 'notion',
    transport: 'streamable-http', defaultUrl: 'https://mcp.notion.com/mcp', auth: 'dynamic-or-admin',
  },
  {
    id: 'linear', label: 'Linear', description: 'Search and manage issues and projects.', serverName: 'linear',
    transport: 'streamable-http', defaultUrl: 'https://mcp.linear.app/mcp', auth: 'dynamic-or-admin',
  },
  {
    id: 'atlassian', label: 'Atlassian', description: 'Work with Jira and Confluence.', serverName: 'atlassian',
    transport: 'sse', auth: 'admin',
  },
  {
    id: 'slack', label: 'Slack', description: 'Find and summarize workspace conversations.', serverName: 'slack',
    transport: 'streamable-http', auth: 'admin',
  },
  {
    id: 'google-workspace', label: 'Google Workspace', description: 'Use Drive, Gmail, and Calendar.', serverName: 'google',
    transport: 'streamable-http', auth: 'admin',
  },
  {
    id: 'microsoft-365', label: 'Microsoft 365', description: 'Use Outlook and Teams.', serverName: 'microsoft',
    transport: 'streamable-http', auth: 'admin',
  },
]

/**
 * Look up an integration by its stable identifier.
 * @param id - Catalog identifier supplied by a Settings request or host configuration.
 * @returns The built-in definition, or `undefined` when the identifier is not recognized.
 */
export function mcpCatalogEntry(id: string): McpCatalogEntry | undefined {
  return MCP_CATALOG.find(entry => entry.id === id)
}
