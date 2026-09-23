import { createUserMessage } from '@gyaani/dsh-llm'
/**
 * Keyless real-Loader-path smoke for the combined SQLite session-query service.
 *
 * @module @gyaani/dsh-session-query-sqlite/tests/load-path
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import Loader from '@gyaani/cordis-plugin-loader'
import { OwnerClientId, OwnerOrgId, OwnerUserId, type SessionOwner, SESSION_FORMAT_VERSION, SessionId } from '@gyaani/dsh-session'
import SessionStore from '@gyaani/dsh-session'
import SqliteSessionPersistence from '@gyaani/dsh-session-persistence-sqlite'
import SqliteSessionQueryEngine, * as queryModule from '@gyaani/dsh-session-query-sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import FixedSessionOwner from '@gyaani/dsh-session-owner-fixed'

/** The principal this suite's sessions belong to. */
const TEST_OWNER: SessionOwner = {
  clientId: OwnerClientId('load-path-client'),
  organizationId: OwnerOrgId('load-path-org'),
  userId: OwnerUserId('load-path-user'),
}


const temporaryDirectories: string[] = []

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

async function temporaryPath(name: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-session-search-loader-'))
  temporaryDirectories.push(directory)
  return join(directory, name)
}

describe('dsh-session-query-sqlite real Loader path', () => {
  it('unwraps, mounts, and searches the real persistence backend', async () => {
    const persistencePath = await temporaryPath('canonical.db')
    const searchPath = await temporaryPath('derived.db')
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(FixedSessionOwner, { clientId: TEST_OWNER.clientId, organizationId: TEST_OWNER.organizationId, userId: TEST_OWNER.userId })
    const persistence = await ctx.plugin(SqliteSessionPersistence, { path: persistencePath })

    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(queryModule) as Parameters<Context['plugin']>[0]
    expect(unwrapped).toBe(SqliteSessionQueryEngine)
    const query = await ctx.plugin(unwrapped, { path: searchPath })

    const id = SessionId('loader-path')
    await ctx.sessionPersistence.create({ version: SESSION_FORMAT_VERSION, id, createdAt: 10, owner: TEST_OWNER })
    await ctx.sessionPersistence.append(id, [{
      type: 'user/message',
      seq: 0,
      time: 10,
      data: createUserMessage({
        content: [{ type: 'text', text: 'real Loader needle' }], source: { kind: 'user' },
      }),
      surfaceOp: 'append',
    }])

    await expect(ctx.sessionQuery.searchSessions(TEST_OWNER, { query: 'Loader needle' }))
      .resolves.toMatchObject({ items: [{ header: { id }, persisted: true, live: false }] })
    await expect(ctx.sessionQuery.listSessions(TEST_OWNER))
      .resolves.toMatchObject([{ header: { id }, persisted: true, live: false }])
    await query.dispose()
    await persistence.dispose()
  })
})
