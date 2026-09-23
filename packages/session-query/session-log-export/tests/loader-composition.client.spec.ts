import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import FixedSessionOwner from '@gyaani/dsh-session-owner-fixed'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import Loader from '@gyaani/cordis-plugin-loader'
import Include from '@gyaani/cordis-plugin-include'
import type { Agent } from '@gyaani/dsh-agent'
import CommandRuntime from '@gyaani/dsh-commands'
import SessionStore, { SessionId } from '@gyaani/dsh-session'
import * as SessionLogDownload from '@gyaani/dsh-session-log-export'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('session-log-download real Loader composition', () => {
  it('discovers and executes /export through the assembled command plane', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-session-export-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@gyaani/dsh-session'",
      // A session cannot be created without a resolvable owner, so the real
      // composition under test has to include the provider a deployment would.
      "- name: '@gyaani/dsh-session-owner-fixed'",
      '  config:',
      "    clientId: export-client",
      "    organizationId: export-org",
      "    userId: export-user",
      "- name: '@gyaani/dsh-commands'",
      "- name: '@gyaani/dsh-session-log-export'",
      '',
    ].join('\n'))

    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@gyaani/dsh-session', SessionStore],
      ['@gyaani/dsh-session-owner-fixed', FixedSessionOwner],
      ['@gyaani/dsh-commands', CommandRuntime],
      ['@gyaani/dsh-session-log-export', SessionLogDownload],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({
      name: 'cordis:include',
      config: { path: pathToFileURL(configPath).href },
    })
    await context.loader.await()

    const session = (context.get('sessions') as unknown as SessionStore)
      .create(SessionId('loader-session-export'), { meta: { createdAt: 1 } })
    const agent = { session, status: 'idle', options: {} } as unknown as Agent
    expect(context.commands.list(agent)).toContainEqual({
      name: 'export', description: 'Download this Session log as a ZIP archive',
    })
    const execution = await context.commands.execute(agent, '/export', new AbortController().signal)
    expect(execution?.result).toEqual({ kind: 'success', text: 'Session log download requested.' })
    expect(session.events.map(event => event.type)).toEqual(['command/run', 'command/done'])
    expect(session.deriveMessages()).toEqual([])
  })
})
