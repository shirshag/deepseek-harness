/**
 * Shared mounting for the services required before tests load the concrete
 * agent loop. The caller retains ownership of the context, loop, adapters,
 * optional plugins, and teardown.
 * @module @gyaani/dsh-agent-loop-testkit
 */

import type { Context } from '@gyaani/cordis'
import AgentRegistry from '@gyaani/dsh-agent'
import LlmRuntime from '@gyaani/dsh-llm'
import SessionStore, { OwnerClientId, OwnerOrgId, OwnerUserId } from '@gyaani/dsh-session'
import type { SessionOwner } from '@gyaani/dsh-session'
import SystemPrompt from '@gyaani/dsh-system-prompt'
import type { Config as SystemPromptConfig } from '@gyaani/dsh-system-prompt'
import ToolRuntime from '@gyaani/dsh-tools'
import type { Config as ToolRuntimeConfig } from '@gyaani/dsh-tools'
import FixedSessionOwner from '@gyaani/dsh-session-owner-fixed'

/**
 * The owner every session created through a testkit-mounted context is stamped
 * with.
 *
 * Exported because a suite that wants to read one of those sessions back has to
 * name the same scope: persistence refuses a read whose owner differs, so a
 * suite defining its own constant would be refused by the very store this
 * function composed for it.
 */
export const TESTKIT_SESSION_OWNER: SessionOwner = Object.freeze({
  clientId: OwnerClientId('testkit-client'),
  organizationId: OwnerOrgId('testkit-org'),
  userId: OwnerUserId('testkit-user'),
})

/** Configuration forwarded to the prerequisite service plugins. */
export interface AgentLoopTestDependenciesOptions {
  /** Configuration for the system-prompt registry. */
  readonly systemPrompt?: SystemPromptConfig
  /** Configuration for the tool registry. */
  readonly tools?: ToolRuntimeConfig
}

/**
 * Mount the standard prerequisite services for an AgentLoop test.
 *
 * The function deliberately does not mount AgentLoop or register an adapter,
 * so tests retain control of load order and the topology under test. The
 * context owns every mounted service and remains responsible for disposal. A
 * plugin-load failure rejects the promise; services activated earlier in the
 * sequence remain context-owned and unwind with that context.
 * @param ctx - test context that owns the mounted services.
 * @param options - optional service configuration forwarded without mutation.
 * @returns after every prerequisite service has activated.
 */
export async function mountAgentLoopTestDependencies(
  ctx: Context,
  options: AgentLoopTestDependenciesOptions = {},
): Promise<void> {
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(FixedSessionOwner, {
    clientId: TESTKIT_SESSION_OWNER.clientId,
    organizationId: TESTKIT_SESSION_OWNER.organizationId,
    userId: TESTKIT_SESSION_OWNER.userId,
  })
  await ctx.plugin(SystemPrompt, options.systemPrompt ?? {})
  await ctx.plugin(ToolRuntime, options.tools ?? {})
  await ctx.plugin(AgentRegistry)
}
