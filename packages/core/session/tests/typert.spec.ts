import { describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import SessionStore, { SessionId } from '@gyaani/dsh-session'
import TypertRegistry from '@gyaani/dsh-typert-registry'
import FixedSessionOwner from '@gyaani/dsh-session-owner-fixed'

describe('Session Typert provider', () => {
  it('contributes live Session lookup in either service load order', async () => {
    const ctx = new Context()
    const sessionFiber = ctx.plugin(SessionStore)
    await ctx.plugin(FixedSessionOwner, { clientId: 'test-client', organizationId: 'test-org', userId: 'test-user' })
    await sessionFiber
    await ctx.plugin(TypertRegistry)
    const session = ctx.sessions.create(SessionId('remote-session'))

    const lookup = ctx.typert.lookups.get('session')
    expect(lookup).toMatchObject({
      parameter: 'session',
      wire: 'sessionId',
      hostTypeSymbol: '@gyaani/dsh-session#Session',
      wireTypeSymbol: '@gyaani/dsh-session/types#SessionId',
    })
    expect(lookup?.resolve(session.id)).toBe(session)

    await sessionFiber.dispose()
    expect(ctx.typert.lookups.get('session')).toBeUndefined()
  })
})
