/**
 * Workbench effective-access envelope, shared by every caller of the Gyaani
 * Admin API.
 *
 * Three consumers speak this protocol: the browser access plugin
 * (`@gyaani/dsh-client-access`), the Web shell's pre-sign-in login adapter
 * (`@gyaani/dsh-client-web`), and the Host identity provider that verifies a
 * caller's bearer. They are bundled separately and share no Cordis graph, so
 * the path-resolution rule and the response contract live here rather than
 * being restated once per bundle.
 *
 * The module is deliberately free of the DOM, `node:`, and any Cordis
 * `Context` merge: the Host and Client typecheck programs merge `Context`
 * under the same keys, so a module reachable from both faces must contribute
 * no merge of its own.
 *
 * @module @gyaani/dsh-access-envelope
 */

import type {
  EffectiveAccessSnapshot, EffectiveModule, OrganizationMembership,
  WorkbenchClientId, WorkbenchOrgId, WorkbenchUserId,
} from './types.ts'

export type {
  EffectiveAccessSnapshot, EffectiveModule, OrganizationMembership,
  WorkbenchClientId, WorkbenchOrgId, WorkbenchUserId,
} from './types.ts'

/** Membership classification that wins the fallback selection. */
export const PRIMARY_MEMBERSHIP_TYPE = 'primary'

/**
 * Normalize and validate one root-relative API path without permitting prefix escape.
 *
 * A deployment's `apiRoot` may or may not already end in the `/v1` route
 * segment, so a caller writes the full `/v1/...` path and this collapses the
 * duplicate rather than making every call site ask which form was configured.
 * @param apiRoot - Normalized deployment API root.
 * @param path - Root-relative API path.
 * @param subject - Diagnostic prefix naming the calling surface.
 * @returns an absolute URL below `apiRoot`.
 */
export function resolveApiPath(apiRoot: string, path: string, subject = 'workbench access'): URL {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new Error(`${subject}: API path must be root-relative, received ${JSON.stringify(path)}`)
  }
  const root = new URL(apiRoot)
  const prefix = root.pathname.replace(/\/$/, '')
  const suffix = prefix.endsWith('/v1') && path.startsWith('/v1/') ? path.slice(3) : path
  const url = new URL(`${prefix}${suffix}`, root.origin)
  if (url.origin !== root.origin || (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`))) {
    throw new Error(`${subject}: API path escapes configured root: ${JSON.stringify(path)}`)
  }
  return url
}

/**
 * Narrow one untrusted value to a plain object.
 * @param value - Untrusted JSON value.
 * @param subject - Diagnostic path of the value being narrowed.
 * @returns the value as a record.
 */
export function asRecord(value: unknown, subject: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`effective access: ${subject} must be an object`)
  }
  return value as Record<string, unknown>
}

/**
 * Read one required non-empty string field.
 * @param record - Narrowed record.
 * @param field - Field name.
 * @param subject - Diagnostic path of the record.
 * @returns the field value.
 */
export function stringField(record: Record<string, unknown>, field: string, subject: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`effective access: ${subject}.${field} must be a non-empty string`)
  }
  return value
}

function stringArray(record: Record<string, unknown>, field: string): readonly string[] {
  const value = record[field]
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`effective access: data.${field} must be a string array`)
  }
  return Object.freeze([...value as string[]])
}

function roleArray(record: Record<string, unknown>): readonly string[] {
  const value = record.roles
  if (!Array.isArray(value)) throw new Error('effective access: data.roles must be an array')
  return Object.freeze(value.map((item, index) => typeof item === 'string'
    ? item
    : stringField(asRecord(item, `data.roles[${String(index)}]`), 'role_code', `data.roles[${String(index)}]`)))
}

/**
 * Validate and normalize the successful effective-access envelope.
 * @param value - Untrusted JSON response returned by the access endpoint.
 * @returns normalized access data without an organization selection.
 */
export function normalizeEffectiveAccess(value: unknown): Omit<EffectiveAccessSnapshot, 'activeOrganization'> {
  const envelope = asRecord(value, 'response')
  if (envelope.success !== true) throw new Error('effective access: response success is not true')
  const data = asRecord(envelope.data, 'data')
  const orgValues = data.orgs
  if (!Array.isArray(orgValues)) throw new Error('effective access: data.orgs must be an array')
  const organizations = Object.freeze(orgValues.map((item, index): OrganizationMembership => {
    const membership = asRecord(item, `data.orgs[${String(index)}]`)
    return Object.freeze({
      ...membership,
      org_id: stringField(membership, 'org_id', `data.orgs[${String(index)}]`) as WorkbenchOrgId,
      membership_type: stringField(membership, 'membership_type', `data.orgs[${String(index)}]`),
    })
  }))
  const moduleValues = data.modules
  if (!Array.isArray(moduleValues)) throw new Error('effective access: data.modules must be an array')
  const modules = Object.freeze(moduleValues.map((item, index): EffectiveModule => {
    const module = asRecord(item, `data.modules[${String(index)}]`)
    return Object.freeze({
      ...module,
      module_code: stringField(module, 'module_code', `data.modules[${String(index)}]`),
    })
  }))
  const modulesByCode: Record<string, EffectiveModule> = {}
  for (const module of modules) modulesByCode[module.module_code] = module
  const permissions = stringArray(data, 'permissions')
  return Object.freeze({
    userId: stringField(data, 'user_id', 'data') as WorkbenchUserId,
    clientId: stringField(data, 'client_id', 'data') as WorkbenchClientId,
    organizations,
    roles: roleArray(data),
    modules,
    modulesByCode: Object.freeze(modulesByCode),
    permissions,
    permissionSet: new Set(permissions),
  })
}

/**
 * Choose one membership from a returned list without consulting storage.
 *
 * The browser holds its prior selection in same-origin storage and the Host
 * receives a declared organization on the request, so both supply `preferred`
 * from their own source and share this one resolution rule. A `preferred`
 * value absent from the list never wins: on the Host that is the whole point,
 * because a declared organization must never grant an unowned scope.
 * @param organizations - Returned memberships, in server order.
 * @param preferred - Organization the caller asks for, if any.
 * @returns the preferred membership, else the primary one, else the first; `undefined` when the list is empty.
 */
export function selectOrganization(
  organizations: readonly OrganizationMembership[],
  preferred?: WorkbenchOrgId | string | null,
): OrganizationMembership | undefined {
  return organizations.find(org => org.org_id === preferred)
    ?? organizations.find(org => org.membership_type === PRIMARY_MEMBERSHIP_TYPE)
    ?? organizations[0]
}
