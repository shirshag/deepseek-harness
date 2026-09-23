import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import FixedSessionOwner from '@gyaani/dsh-session-owner-fixed'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import Include from '@gyaani/cordis-plugin-include'
import Loader from '@gyaani/cordis-plugin-loader'
import SessionStore, { OwnerClientId, OwnerOrgId, OwnerUserId, SessionId } from '@gyaani/dsh-session'
import JsonlSessionPersistence from '@gyaani/dsh-session-persistence-jsonl'
import Storage from '@gyaani/dsh-storage'
import * as StorageDomain from '@gyaani/dsh-storage-domain'
import * as StorageJson from '@gyaani/dsh-storage-json'
import { remoteMethods } from '@gyaani/dsh-typert-protocol'
import MessageFeedbackService from '../src/index.ts'
import { appendMessageFixture } from './helpers.ts'

/** The principal this suite creates, reads and resumes as. */
const TEST_OWNER = {
  clientId: OwnerClientId('message-feedback-loader-client'),
  organizationId: OwnerOrgId('message-feedback-loader-org'),
  userId: OwnerUserId('message-feedback-loader-user'),
}


let root: string | undefined
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})
async function loadComposition(configPath: string): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = pathToFileURL(root as string).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@gyaani/dsh-session', SessionStore],
    ['@gyaani/dsh-session-owner-fixed', FixedSessionOwner],
    ['@gyaani/dsh-session-persistence-jsonl', JsonlSessionPersistence],
    ['@gyaani/dsh-storage', Storage],
    ['@gyaani/dsh-storage-json', StorageJson],
    ['@gyaani/dsh-storage-domain', StorageDomain],
    ['@gyaani/dsh-message-feedback', MessageFeedbackService],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await ctx.loader.await()
  const unloaded = [...ctx.loader.entries()]
    .filter(entry => entry.fiber === undefined && !entry.disabled)
    .map(entry => entry.options.name)
  expect(unloaded).toEqual([])
  return ctx
}

describe('message feedback through a real Loader composition', () => {
  it('persists a checkpointed target and its sidecar across a cold restart', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-message-feedback-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@gyaani/dsh-session'",
      // A real graph cannot create a session without a resolvable owner.
      "- name: '@gyaani/dsh-session-owner-fixed'",
      '  config:',
      `    clientId: ${TEST_OWNER.clientId}`,
      `    organizationId: ${TEST_OWNER.organizationId}`,
      `    userId: ${TEST_OWNER.userId}`,
      "- name: '@gyaani/dsh-session-persistence-jsonl'",
      '  config:',
      `    root: ${JSON.stringify(join(root, 'sessions'))}`,
      '    compression: none',
      '    writeBatchMaxDelayMs: 1',
      "- name: '@gyaani/dsh-storage'",
      "- name: '@gyaani/dsh-storage-json'",
      '  config:',
      `    root: ${JSON.stringify(join(root, 'storage'))}`,
      "- name: '@gyaani/dsh-storage-domain'",
      '  config:',
      '    backend: json',
      "- name: '@gyaani/dsh-message-feedback'",
      '  config:',
      '    maxNoteBytes: 32',
      '',
    ].join('\n'))

    const first = await loadComposition(configPath)
    expect(first.messageFeedback.typertRemote.namespace).toBe('messageFeedback')
    expect(remoteMethods(first.messageFeedback).map(marker => marker.method))
      .toEqual(['list', 'put', 'delete'])

    const session = first.sessions.create(SessionId('loader-feedback'), {
      meta: { cwd: root },
    })
    const fixture = appendMessageFixture(session)
    const put = await first.messageFeedback.put({
      sessionId: session.id,
      messageId: fixture.assistantMessageIds[0],
      rating: 'positive',
      note: 'survives restart',
      ifVersion: null,
    })
    if (!put.ok) throw new Error(`expected put success, got ${put.error.code}`)
    const durable = await first.sessionPersistence.readFrom(TEST_OWNER, session.id, 0)
    expect(durable.events.some(event =>
      event.type === 'assistant/message'
      && event.data.message.id === fixture.assistantMessageIds[0])).toBe(true)

    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const second = await loadComposition(configPath)
    await expect(second.messageFeedback.list({ sessionId: session.id })).resolves.toEqual({
      ok: true,
      value: { items: [put.value] },
    })
    expect(second.sessions.get(session.id)).toBeUndefined()
  })
})
