import { describe, expect, it } from 'vitest'
import { SESSION_FORMAT_VERSION } from '@gyaani/dsh-session'
import { qualify, rowToEvent, rowToMeta, toSafeInteger, type EventRow, type SessionRow } from '../src/schema.ts'

/** The owner every {@link sessionRow} carries, as `rowToMeta` reassembles it. */
const ROW_OWNER = { clientId: 'row-client', organizationId: 'row-org', userId: 'row-user' }

/** A `sessions` row with every optional column absent. */
function sessionRow(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 'row-session',
    version: SESSION_FORMAT_VERSION,
    created_at: '1000',
    owner_client_id: 'row-client',
    owner_org_id: 'row-org',
    owner_user_id: 'row-user',
    cwd: null,
    parent_session: null,
    seed_length: null,
    origin: null,
    delegation_depth: null,
    agent_preset: null,
    incarnation: '00000000-0000-4000-8000-000000000000',
    revision: '3',
    ...overrides,
  }
}

/** An `events` row with every optional column absent. */
function eventRow(overrides: Partial<EventRow> = {}): EventRow {
  return {
    seq: '0',
    type: 'turn/start',
    time: '1',
    data: JSON.stringify({ turn: 1 }),
    source_event_seqs: null,
    surface_op: null,
    ignorable: null,
    ...overrides,
  }
}

describe('toSafeInteger', () => {
  it('decodes the string the driver produces for a 64-bit column', () => {
    expect(toSafeInteger('1727000000000', 'created_at')).toBe(1727000000000)
  })

  it('accepts a number, for a column the driver decodes natively', () => {
    expect(toSafeInteger(7, 'seq')).toBe(7)
  })

  it('refuses a value past 2^53 rather than silently losing precision', () => {
    // The driver decodes int8 to a string precisely so this is a decision. It
    // also types result rows as `any`, so nothing but this check catches it.
    expect(() => toSafeInteger('9007199254740993', 'seq'))
      .toThrow(/seq is not a non-negative safe integer \(got 9007199254740993\)/)
  })

  it.each([['-1'], ['1.5'], ['not a number']])('refuses %s', (value) => {
    expect(() => toSafeInteger(value, 'time')).toThrow(/not a non-negative safe integer/)
  })

  it('refuses a non-numeric column value', () => {
    expect(() => toSafeInteger(null, 'created_at')).toThrow(/created_at is not a numeric value/)
  })
})

describe('rowToMeta', () => {
  it('omits every NULL column rather than carrying it as an explicit undefined', () => {
    expect(rowToMeta(sessionRow()))
      .toEqual({ version: SESSION_FORMAT_VERSION, id: 'row-session', createdAt: 1000, owner: ROW_OWNER })
  })

  it('maps each present column onto its header field', () => {
    expect(rowToMeta(sessionRow({
      cwd: '/w',
      parent_session: 'parent',
      seed_length: 4,
      origin: 'subagent',
      delegation_depth: 2,
      agent_preset: 'minimal',
    }))).toEqual({
      version: SESSION_FORMAT_VERSION,
      id: 'row-session',
      createdAt: 1000,
      owner: ROW_OWNER,
      cwd: '/w',
      parentSession: 'parent',
      seedLength: 4,
      origin: 'subagent',
      delegationDepth: 2,
      agentPreset: 'minimal',
    })
  })

  it('refuses a createdAt that is not a non-negative safe integer', () => {
    expect(() => rowToMeta(sessionRow({ created_at: '-1' }))).toThrow(/created_at/)
  })
})

describe('rowToEvent', () => {
  it('decodes the payload verbatim, including key order', () => {
    const data = '{"b":1,"a":2}'
    expect(JSON.stringify(rowToEvent(eventRow({ type: 'user/message', data })).data)).toBe(data)
  })

  it('reconstructs the surface columns', () => {
    expect(rowToEvent(eventRow({
      type: 'assistant/message',
      source_event_seqs: '[1,2]',
      surface_op: '"append"',
    }))).toMatchObject({ sourceEventSeqs: [1, 2], surfaceOp: 'append' })
  })

  it('reconstructs a structured surfaceOp', () => {
    expect(rowToEvent(eventRow({ surface_op: '{"replace":3}' }))).toMatchObject({ surfaceOp: { replace: 3 } })
  })

  it('carries the ignorable marker only when the column is true', () => {
    expect(rowToEvent(eventRow({ ignorable: true }))).toMatchObject({ ignorable: true })
    expect(rowToEvent(eventRow({ ignorable: false }))).not.toHaveProperty('ignorable')
    expect(rowToEvent(eventRow())).not.toHaveProperty('ignorable')
  })

  it('throws on an undecodable payload, which the torn-tail scan reads as a hole', () => {
    expect(() => rowToEvent(eventRow({ data: '{' }))).toThrow()
  })
})

describe('qualify', () => {
  it('quotes and qualifies every object name, so no statement depends on search_path', () => {
    // A pooler in transaction mode hands out a different backend connection per
    // transaction, so a per-connection search_path would stop applying.
    expect(qualify('dsh_test')).toEqual({
      state: '"dsh_test"."persistence_state"',
      sessions: '"dsh_test"."sessions"',
      events: '"dsh_test"."events"',
    })
  })
})
