/**
 * End-to-end wiring for produced-file reporting: a command's outputs must
 * travel execute → output value → presentationMeta → the tool/result `meta` →
 * presentResult → `locations`. The executor here is a stand-in that writes a
 * file, so the chain is provable without a POSIX shell.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { SESSION_FORMAT_VERSION } from '@gyaani/dsh-session'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import { CallId } from '@gyaani/dsh-llm'
import { ShellExecutor } from '@gyaani/dsh-shell'
import type { ShellExecRequest, ShellExecSpec, ShellProcess, ShellRunResult } from '@gyaani/dsh-shell'
import SystemPrompt from '@gyaani/dsh-system-prompt'
import ToolRuntime from '@gyaani/dsh-tools'
import type { TerminalResultView } from '@gyaani/dsh-tools'
import AgentRegistry from '@gyaani/dsh-agent'
import type { Agent } from '@gyaani/dsh-agent'
import * as BashEnvPlugin from '@gyaani/dsh-shell-env'
import * as ToolBash from '@gyaani/dsh-tool-bash'

const signal = new AbortController().signal

/** Stands in for a real shell: "runs" by writing the files the test names. */
class WritingExecutor extends ShellExecutor {
  writes: string[] = []

  resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command,
      workdir: request.workdir ?? process.cwd(),
      stdoutMaxBytes: 64_000,
      timeoutMs: 1000,
      ...request.signal ? { signal: request.signal } : {},
      sandboxPolicy: request.sandboxPolicy,
    }
  }

  async run(spec: ShellExecSpec): Promise<ShellRunResult> {
    for (const name of this.writes) await writeFile(join(spec.workdir, name), 'generated')
    return {
      exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: spec.timeoutMs,
      stdout: { text: 'ok', truncated: false },
      stderr: { text: '', truncated: false },
    }
  }

  start(): ShellProcess { throw new Error('unused') }
}

let workspace: string
let ctx: Context
let shell: WritingExecutor

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-produced-wiring-'))
  ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(BashEnvPlugin)
  await ctx.plugin(WritingExecutor)
  shell = ctx.shell as WritingExecutor
  await ctx.plugin(ToolBash)
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function agentIn(cwd: string): Agent {
  return ({
    inject: () => undefined,
    session: { header: { version: SESSION_FORMAT_VERSION, id: 'wiring', createdAt: 0, cwd } },
  }) as unknown as Agent
}

describe('produced-file reporting', () => {
  it('carries a generated document from the command through to the result card locations', async () => {
    shell.writes = ['Sector-Mapping-Executive-Brief.docx']
    const args = { command: 'node generate_brief.js', description: 'Generate the brief' }
    const result = await ctx.tools.execute({
      signal, callId: CallId('wiring-1'), name: 'bash', arguments: args, agent: agentIn(workspace),
    })

    expect(result.isError).toBe(false)
    // The replayable metadata is what a UI bridge reads back on reload.
    expect(result.meta).toEqual({ produced: ['Sector-Mapping-Executive-Brief.docx'] })

    const view = ctx.tools.get('bash')!.presentResult!(args, {
      content: result.content, isError: false, ...result.meta === undefined ? {} : { meta: result.meta },
    }) as TerminalResultView
    expect(view.card).toBe('terminal')
    expect(view.locations).toEqual([{ path: 'Sector-Mapping-Executive-Brief.docx' }])
  })

  it('reports no locations for a command that wrote nothing', async () => {
    shell.writes = []
    const args = { command: 'ls', description: 'List files' }
    const result = await ctx.tools.execute({
      signal, callId: CallId('wiring-2'), name: 'bash', arguments: args, agent: agentIn(workspace),
    })

    expect(result.meta).toEqual({ produced: [] })
    const view = ctx.tools.get('bash')!.presentResult!(args, {
      content: result.content, isError: false, ...result.meta === undefined ? {} : { meta: result.meta },
    }) as TerminalResultView
    expect(view.locations).toBeUndefined()
  })
})
