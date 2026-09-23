import { describe, expect, it } from 'vitest'
import { resolveConnection } from '../src/connection.ts'
import { PostgresPersistenceError, mapPostgresError, schemaPermissionRemedy } from '../src/errors.ts'

const connection = resolveConnection('postgresql://aiwb_app:p%40ssw0rd@127.0.0.1:5432/aiwb_db', 'dsh', 'disable')

/** A driver error as the driver raises it: an Error carrying a SQLSTATE. */
function driverError(code: string, message = 'server said so'): Error {
  return Object.assign(new Error(message), { code })
}

describe('mapPostgresError', () => {
  it.each([
    ['23505', /a concurrent writer appended the same seq/],
    ['40P01', /deadlock victim; retry it/],
    ['55P03', /schemaLockTimeoutMs elapsed/],
    ['57014', /statementTimeoutMs elapsed, or the caller aborted/],
    ['53300', /max_connections is exhausted/],
    ['28P01', /rejected the password for this role/],
    ['08006', /"localhost" resolves to ::1 first/],
  ])('explains SQLSTATE %s in terms of what the caller can do', (code, message) => {
    const mapped = mapPostgresError(driverError(code), connection, 'append')
    expect(mapped).toBeInstanceOf(PostgresPersistenceError)
    expect(mapped.message).toMatch(message)
    expect((mapped as PostgresPersistenceError).sqlstate).toBe(code)
  })

  it('names an unmapped SQLSTATE rather than letting it arrive anonymously', () => {
    const mapped = mapPostgresError(driverError('XX000', 'internal error'), connection, 'list')
    expect(mapped.message).toContain('[XX000]')
    expect(mapped.message).toContain('internal error')
  })

  it('keeps the message of an error carrying no SQLSTATE', () => {
    expect(mapPostgresError(new Error('socket hang up'), connection, 'connect').message)
      .toContain('socket hang up')
  })

  it('describes a non-Error rejection rather than dropping it', () => {
    expect(mapPostgresError({ nope: true }, connection, 'connect').message).toContain('[object Object]')
    expect(mapPostgresError('socket closed', connection, 'connect').message).toContain('socket closed')
  })

  it('ignores a non-string code on an object rejection', () => {
    const mapped = mapPostgresError({ code: 42, message: 'numeric code' }, connection, 'connect')
    expect((mapped as PostgresPersistenceError).sqlstate).toBeUndefined()
  })

  it('names the target on every failure, and never the password', () => {
    const mapped = mapPostgresError(driverError('23505'), connection, 'append')
    expect(mapped.message).toContain('aiwb_app@127.0.0.1:5432/aiwb_db (schema "dsh")')
    expect(mapped.message).not.toContain('Staging')
  })

  it('passes an already-translated error through, so a rethrow does not nest diagnostics', () => {
    const original = new PostgresPersistenceError('already said', '23505')
    expect(mapPostgresError(original, connection, 'append')).toBe(original)
  })

  it('passes an abort through untouched: the caller cancelled, storage did not fail', () => {
    const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
    expect(mapPostgresError(abort, connection, 'read')).toBe(abort)
  })

  it('answers a permission refusal with the grant to run', () => {
    // The server's own message is "permission denied for schema", which names
    // no remedy; this is the most likely first-run failure.
    const mapped = mapPostgresError(driverError('42501', 'permission denied for schema dsh'), connection, 'append')
    expect(mapped.message).toContain('CREATE SCHEMA IF NOT EXISTS dsh AUTHORIZATION aiwb_app;')
    expect(mapped.message).toContain('GRANT CREATE, USAGE ON SCHEMA dsh TO aiwb_app;')
  })
})

describe('schemaPermissionRemedy', () => {
  it('names the role, the schema and the database the grant applies to', () => {
    const remedy = schemaPermissionRemedy(connection)
    expect(remedy).toContain('role "aiwb_app"')
    expect(remedy).toContain('schema "dsh"')
    expect(remedy).toContain('database "aiwb_db"')
  })
})
