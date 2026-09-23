import { describe, expect, it } from 'vitest'
import {
  asRecord, normalizeEffectiveAccess, PRIMARY_MEMBERSHIP_TYPE, resolveApiPath,
  selectOrganization, stringField,
} from '@gyaani/dsh-access-envelope'
import type { OrganizationMembership, WorkbenchOrgId } from '@gyaani/dsh-access-envelope'

const ROOT = 'https://staging.example.com/api/gyaani'

function membership(orgId: string, membershipType = 'member'): OrganizationMembership {
  return { org_id: orgId as WorkbenchOrgId, membership_type: membershipType }
}

function envelope(overrides: Record<string, unknown> = {}): unknown {
  return {
    success: true,
    data: {
      user_id: 'user-1',
      client_id: 'client-1',
      orgs: [{ org_id: 'org-1', membership_type: PRIMARY_MEMBERSHIP_TYPE }],
      roles: ['admin'],
      modules: [{ module_code: 'knowledge_base' }],
      permissions: ['knowledge_base:kb.read'],
      ...overrides,
    },
  }
}

describe('resolveApiPath', () => {
  it('joins a root-relative path below the configured root', () => {
    expect(resolveApiPath(ROOT, '/v1/access/effective').toString())
      .toBe('https://staging.example.com/api/gyaani/v1/access/effective')
  })

  it('collapses a duplicated /v1 segment so callers always write the full path', () => {
    expect(resolveApiPath('https://staging.example.com/api/v1', '/v1/access/effective').toString())
      .toBe('https://staging.example.com/api/v1/access/effective')
  })

  it('resolves a path equal to the root itself', () => {
    expect(resolveApiPath('https://staging.example.com/api', '/').toString())
      .toBe('https://staging.example.com/api/')
  })

  it.each([
    ['not root-relative', 'v1/access'],
    ['protocol-relative', '//evil.example.com/v1'],
    ['backslash-bearing', '/v1\\..\\admin'],
  ])('refuses a %s path', (_label, path) => {
    expect(() => resolveApiPath(ROOT, path)).toThrow(/must be root-relative/)
  })

  it('refuses a path that escapes the configured prefix', () => {
    expect(() => resolveApiPath(ROOT, '/../admin')).toThrow(/escapes configured root/)
  })

  it('names the calling surface in its diagnostics', () => {
    expect(() => resolveApiPath(ROOT, 'relative', 'login')).toThrow(/^login: API path must be root-relative/)
  })
})

describe('asRecord', () => {
  it('returns a plain object unchanged', () => {
    expect(asRecord({ a: 1 }, 'data')).toEqual({ a: 1 })
  })

  it.each([
    ['null', null],
    ['an array', []],
    ['a primitive', 7],
  ])('refuses %s', (_label, value) => {
    expect(() => asRecord(value, 'data')).toThrow(/data must be an object/)
  })
})

describe('stringField', () => {
  it('returns a non-empty string field', () => {
    expect(stringField({ id: 'x' }, 'id', 'data')).toBe('x')
  })

  it.each([
    ['an empty string', ''],
    ['a non-string', 5],
    ['an absent field', undefined],
  ])('refuses %s', (_label, value) => {
    expect(() => stringField({ id: value }, 'id', 'data')).toThrow(/data.id must be a non-empty string/)
  })
})

describe('normalizeEffectiveAccess', () => {
  it('normalizes a successful envelope into frozen access data', () => {
    const access = normalizeEffectiveAccess(envelope())
    expect(access.userId).toBe('user-1')
    expect(access.clientId).toBe('client-1')
    expect(access.organizations).toHaveLength(1)
    expect(access.modulesByCode.knowledge_base).toBeDefined()
    expect(access.permissionSet.has('knowledge_base:kb.read')).toBe(true)
    expect(Object.isFrozen(access)).toBe(true)
  })

  it('accepts roles as objects carrying a role_code', () => {
    expect(normalizeEffectiveAccess(envelope({ roles: [{ role_code: 'admin' }] })).roles).toEqual(['admin'])
  })

  it('refuses an envelope whose success flag is not true', () => {
    expect(() => normalizeEffectiveAccess({ success: false, data: {} }))
      .toThrow(/response success is not true/)
  })

  it.each([
    ['orgs', { orgs: {} }, /data.orgs must be an array/],
    ['modules', { modules: {} }, /data.modules must be an array/],
    ['roles', { roles: {} }, /data.roles must be an array/],
    ['permissions', { permissions: {} }, /data.permissions must be a string array/],
  ])('refuses a malformed %s field', (_label, overrides, pattern) => {
    expect(() => normalizeEffectiveAccess(envelope(overrides))).toThrow(pattern)
  })

  it('refuses a permissions array holding a non-string', () => {
    expect(() => normalizeEffectiveAccess(envelope({ permissions: ['ok', 1] })))
      .toThrow(/data.permissions must be a string array/)
  })

  it('refuses a membership missing its identity fields', () => {
    expect(() => normalizeEffectiveAccess(envelope({ orgs: [{ membership_type: 'primary' }] })))
      .toThrow(/data.orgs\[0\].org_id must be a non-empty string/)
  })

  it('refuses a module missing its code', () => {
    expect(() => normalizeEffectiveAccess(envelope({ modules: [{}] })))
      .toThrow(/data.modules\[0\].module_code must be a non-empty string/)
  })

  it('refuses a non-object envelope', () => {
    expect(() => normalizeEffectiveAccess('nope')).toThrow(/response must be an object/)
  })

  it('refuses a non-object data member', () => {
    expect(() => normalizeEffectiveAccess({ success: true, data: 'nope' })).toThrow(/data must be an object/)
  })
})

describe('selectOrganization', () => {
  const orgs = [membership('org-a'), membership('org-b', PRIMARY_MEMBERSHIP_TYPE), membership('org-c')]

  it('prefers the requested organization', () => {
    expect(selectOrganization(orgs, 'org-c')?.org_id).toBe('org-c')
  })

  it('falls back to the primary membership when none is requested', () => {
    expect(selectOrganization(orgs)?.org_id).toBe('org-b')
  })

  it('falls back to the first membership when none is primary', () => {
    expect(selectOrganization([membership('org-a'), membership('org-c')])?.org_id).toBe('org-a')
  })

  it('never honours a requested organization absent from the list', () => {
    // The Host relies on exactly this: a declared organization is a request,
    // and one the caller is not a member of must not select anything.
    expect(selectOrganization(orgs, 'org-z')?.org_id).toBe('org-b')
  })

  it('treats a null prior selection as no request', () => {
    expect(selectOrganization(orgs, null)?.org_id).toBe('org-b')
  })

  it('returns undefined for an empty membership list', () => {
    expect(selectOrganization([], 'org-a')).toBeUndefined()
  })
})
