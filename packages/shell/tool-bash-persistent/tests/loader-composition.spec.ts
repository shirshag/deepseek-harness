import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import Loader from '@gyaani/cordis-plugin-loader'
import Include from '@gyaani/cordis-plugin-include'
import { CallId } from '@gyaani/dsh-llm'
import { SESSION_FORMAT_VERSION, OwnerClientId, OwnerOrgId, OwnerUserId, type SessionOwner, Session, SessionId } from '@gyaani/dsh-session'
import AgentRegistry, { Inbox } from '@gyaani/dsh-agent'
import type { Agent } from '@gyaani/dsh-agent'
import TerminalSessionService from '@gyaani/dsh-terminal'
import * as TerminalLocal from '@gyaani/dsh-terminal-bash'
import SandboxProvider from '@gyaani/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@gyaani/dsh-sandbox'
import SandboxPolicyService from '@gyaani/dsh-sandbox-policy'
import LocalSubprocessRuntime from '@gyaani/dsh-subprocess-local'
import SystemPrompt from '@gyaani/dsh-system-prompt'
import ToolRuntime from '@gyaani/dsh-tools'
import * as ToolBashPersistent from '@gyaani/dsh-tool-bash-persistent'

/** The principal this suite's sessions belong to. */
const TEST_OWNER: SessionOwner = {
  clientId: OwnerClientId('loader-composition-client'),
  organizationId: OwnerOrgId('loader-composition-org'),
  userId: OwnerUserId('loader-composition-user'),
}


let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

class PassthroughSandbox extends SandboxProvider {
  confine(argv: readonly string[], _policy: SandboxPolicy): ConfinedArgv {
    return { argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

function agent(ctx: Context, cwd: string): Agent {
  const id = SessionId('persistent-bash-loader-agent')
  const scope = ctx.plugin(() => {})
  const session = Session.create(id, [], { version: SESSION_FORMAT_VERSION, id, createdAt: 0, owner: TEST_OWNER, cwd })
  const value: Agent = {
    id,
    options: {},
    session,
    inbox: new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} }),
    status: 'idle',
    ctx: scope.ctx,
    send: () => {},
    followup: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {},
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  ctx.agents.register(value)
  return value
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

const suite = process.platform === 'linux' || process.platform === 'darwin' ? describe : describe.skip

suite('persistent Bash through a real cordis.yml Loader composition', () => {
  it('preserves cwd and environment across calls', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-persistent-bash-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@gyaani/dsh-agent'",
      "- name: '@gyaani/dsh-system-prompt'",
      "- name: '@gyaani/dsh-tools'",
      "- name: '@gyaani/dsh-terminal'",
      "- name: '@gyaani/dsh-test-sandbox'",
      "- name: '@gyaani/dsh-sandbox-policy'",
      '  config:',
      '    mode: danger-full-access',
      `    workspaceRoot: ${JSON.stringify(root)}`,
      "- name: '@gyaani/dsh-subprocess-local'",
      "- name: '@gyaani/dsh-terminal-bash'",
      '  config:',
      '    pollIntervalMs: 10',
      '    exactProbeAfterMs: 20',
      '    idleSilenceMs: 100',
      '    handoffGraceMs: 100',
      '    scrollbackLines: 20000',
      '    timeoutMs: 2000',
      '    disposeGraceMs: 500',
      "- name: '@gyaani/dsh-tool-bash-persistent'",
      '  config:',
      '    timeoutMs: 5000',
      '',
    ].join('\n'))

    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@gyaani/dsh-agent', AgentRegistry],
      ['@gyaani/dsh-system-prompt', SystemPrompt],
      ['@gyaani/dsh-tools', ToolRuntime],
      ['@gyaani/dsh-terminal', TerminalSessionService],
      ['@gyaani/dsh-test-sandbox', PassthroughSandbox],
      ['@gyaani/dsh-sandbox-policy', SandboxPolicyService],
      ['@gyaani/dsh-subprocess-local', LocalSubprocessRuntime],
      ['@gyaani/dsh-terminal-bash', TerminalLocal],
      ['@gyaani/dsh-tool-bash-persistent', ToolBashPersistent],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()

    const owner = agent(context, root)
    const signal = new AbortController().signal
    const execute = (id: string, command: string) => context!.tools.execute({
      signal,
      callId: CallId(id),
      name: 'bash',
      arguments: { command },
      agent: owner,
    })

    expect(context.tools.schemas().map(schema => schema.name)).toEqual(['bash'])
    await execute('state', 'export KEEP=loader; mkdir -p nested; cd nested')
    const observed = text(await execute('observe', 'printf "cwd=%s keep=%s\\n" "$PWD" "$KEEP"'))
    expect(observed).toContain(`cwd=${join(root, 'nested')} keep=loader`)
    expect(observed).not.toContain('DSH_PERSISTENT_BASH')

    const multiline = text(await execute(
      'multiline',
      'value="line one"\nprintf "%s:%s\\n" "$value" "it\'s fine"',
    ))
    expect(multiline).toBe("line one:it's fine")
    expect(multiline).not.toContain('DSH_PERSISTENT_BASH')

    const heredoc = text(await execute(
      'heredoc',
      "cat <<'EOF'\nalpha\nbeta\nEOF",
    ))
    expect(heredoc).toBe('alpha\nbeta')

    const large = text(await execute('large-output', 'seq 1 12050'))
    expect(large.startsWith('1\n2\n3\n')).toBe(true)
    expect(large).toContain('<response clipped>')
    expect(large).not.toContain('beginning of this command output was dropped')

    const exited = text(await execute('exit', 'exit'))
    expect(exited).toContain('next bash call starts from the workspace')
    expect(text(await execute('after-exit', 'printf "%s\\n" "$PWD"'))).toBe(root)
  }, 20_000)
})
