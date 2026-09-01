// @vitest-environment jsdom
/** Visible controls and persistence feedback in the MCP Settings editor. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcResponse, SettingsNamespaceView } from '@gyaani/dsh-api-remotes/client'
import { McpServersTab } from '../src/client/McpServersTab.tsx'
import type { McpServersTabProps } from '../src/client/McpServersTab.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

interface ServerFixture {
  serverName: string
  label: string
  enabled: boolean
  transport: 'stdio'
  command: string
  args: string[]
  cwd: string
  credentialEnv: Record<string, string>
}

let rpcId = 0

function ok<T>(value: T): RpcResponse<T> {
  return { rpcId: `mcp-servers-${rpcId++}` as never, result: { ok: true, value } }
}

function view(servers: ServerFixture[], revision: number): SettingsNamespaceView {
  return { ns: 'mcp', schema: {}, value: { servers }, applies: 'live', secrets: [], revision }
}

function renderTab(initial: ServerFixture[] = []) {
  let servers = initial
  let revision = 1
  const replace = vi.fn(async ({ section }: { section: { servers: ServerFixture[] } }) => {
    servers = section.servers
    revision += 1
    return ok(view(servers, revision))
  })
  const api = {
    settings: {
      describe: vi.fn(async () => ok({ writable: true, hasDocument: true, namespaces: [view(servers, revision)] })),
      replace,
    },
    credentials: {
      describe: vi.fn(async () => ok({ credentials: {} })),
      set: vi.fn(),
    },
  }
  const props = { api, t: (key: keyof typeof en) => en[key] } as unknown as McpServersTabProps
  render(<McpServersTab {...props} />)
  return { replace }
}

describe('McpServersTab', () => {
  it('puts the new-server editor into immediate view when Add server is pressed', async () => {
    renderTab()

    const add = await screen.findByRole('button', { name: en.mcpAdd })
    await waitFor(() => { expect(add.hasAttribute('disabled')).toBe(false) })
    fireEvent.click(add)

    expect(screen.getByRole('heading', { name: 'Add an MCP server' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Add the connection details below.')
  })

  it('opens a selected server in the visible editor', async () => {
    renderTab([{
      serverName: 'gmail', label: 'Gmail', enabled: true, transport: 'stdio', command: 'npx', args: ['gmail-mcp'], cwd: '', credentialEnv: {},
    }])

    const edit = await screen.findByRole('button', { name: en.mcpEdit })
    fireEvent.click(edit)

    expect(screen.getByRole('heading', { name: 'Edit Gmail' })).toBeTruthy()
    expect(screen.getByLabelText(en.mcpServerName).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('Editing Gmail.')
  })

  it('persists a server action and announces the completed state', async () => {
    const { replace } = renderTab([{
      serverName: 'gmail', label: 'Gmail', enabled: true, transport: 'stdio', command: 'npx', args: ['gmail-mcp'], cwd: '', credentialEnv: {},
    }])

    const disable = await screen.findByRole('button', { name: en.mcpDisable })
    fireEvent.click(disable)

    await waitFor(() => { expect(replace).toHaveBeenCalledTimes(1) })
    expect(screen.getByRole('status').textContent).toBe('Gmail disabled.')
  })
})
