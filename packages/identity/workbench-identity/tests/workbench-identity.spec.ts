import { describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import {
  identityRefused, identityVerified, WorkbenchIdentity,
} from '@gyaani/dsh-workbench-identity'
import type {
  WorkbenchClientId, WorkbenchCredential, WorkbenchIdentityResult, WorkbenchOrgId,
  WorkbenchPrincipal, WorkbenchUserId,
} from '@gyaani/dsh-workbench-identity'

function principal(): WorkbenchPrincipal {
  return {
    clientId: 'client-1' as WorkbenchClientId,
    organizationId: 'org-1' as WorkbenchOrgId,
    userId: 'user-1' as WorkbenchUserId,
    permissions: new Set(['kb.read']),
    verifiedUntil: 1_000,
  }
}

/** Minimal provider proving the Definition composes and the seam key resolves. */
class StubIdentity extends WorkbenchIdentity {
  forgotten: string[] = []

  verify(credential: WorkbenchCredential): Promise<WorkbenchIdentityResult> {
    return Promise.resolve(credential.bearer === 'good'
      ? identityVerified(principal())
      : identityRefused({ kind: 'unauthenticated', reason: 'rejected' }))
  }

  forget(bearer: string): void {
    this.forgotten.push(bearer)
  }
}

describe('result constructors', () => {
  it('freezes a verified result and its principal', () => {
    const result = identityVerified(principal())
    expect(result.ok).toBe(true)
    expect(Object.isFrozen(result)).toBe(true)
    if (result.ok) expect(Object.isFrozen(result.principal)).toBe(true)
  })

  it('freezes a refusal and its failure', () => {
    const result = identityRefused({ kind: 'unavailable', detail: 'down' })
    expect(result.ok).toBe(false)
    expect(Object.isFrozen(result)).toBe(true)
    if (!result.ok) {
      expect(Object.isFrozen(result.failure)).toBe(true)
      expect(result.failure).toEqual({ kind: 'unavailable', detail: 'down' })
    }
  })
})

describe('service definition', () => {
  it('publishes a provider at ctx.workbenchIdentity and withdraws it on disposal', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin(StubIdentity).await()
    expect(ctx.get('workbenchIdentity')).toBeInstanceOf(StubIdentity)

    const verified = await ctx.workbenchIdentity.verify({ bearer: 'good' })
    expect(verified.ok).toBe(true)
    const refused = await ctx.workbenchIdentity.verify({ bearer: 'bad' })
    expect(refused).toEqual({ ok: false, failure: { kind: 'unauthenticated', reason: 'rejected' } })

    ctx.workbenchIdentity.forget('good')
    expect((ctx.workbenchIdentity as StubIdentity).forgotten).toEqual(['good'])

    void fiber.dispose()
    expect(ctx.get('workbenchIdentity')).toBeUndefined()
  })
})
