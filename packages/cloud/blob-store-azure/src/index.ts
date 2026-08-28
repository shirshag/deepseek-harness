/**
 * Register an Azure Blob Storage provider in `ctx.blobStore`. Credentials are
 * resolved for each operation, so rotated credentials reach the next call
 * without restarting or re-registering the provider.
 * @module @gyaani/dsh-blob-store-azure
 */

import type { Context } from '@gyaani/cordis'
import { credentialRef } from '@gyaani/dsh-credentials'
import { launchEnvironmentOf } from '@gyaani/dsh-launch-environment'
import type {} from '@gyaani/dsh-blob-store'
import z from '@gyaani/schemastery'
import { AzureBlobProvider, type AzureBlobTarget } from './provider.ts'

export { AZURE_BLOB_PROVIDER_ID } from './provider.ts'
export { AzureBlobProvider, type AzureBlobProviderOptions, type AzureBlobTarget } from './provider.ts'
export { parseListBlobsResponse, unescapeXml } from './xml.ts'
export {
  directoryPrefix,
  objectKey,
  rootRelative,
} from './paths.ts'
export {
  downloadBlob,
  listBlobsPage,
  requestUrl,
  statBlob,
  uploadBlob,
  type BlobEndpoint,
  type FetchLike,
  type AzureBlobAuthentication,
  type SasAuthentication,
  type SharedKeyAuthentication,
} from './gateway.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'blob-store-azure'

/** The blob-store seam this provider registers into. */
export const inject = ['blobStore']

const DEFAULT_CONNECTION_STRING_ENV = 'AZURE_STORAGE_CONNECTION_STRING'
const DEFAULT_SAS_TOKEN_ENV = 'AZURE_STORAGE_SAS_TOKEN'

/* jscpd:ignore-start */
/** Plugin configuration. */
export interface Config {
  /** Target container inside the storage account. */
  containerName: string
  /** Storage service endpoint, e.g. `https://acct.blob.core.windows.net`; required with {@link sasTokenEnv}. */
  accountUrl?: string
  /** Literal SAS or account-key connection string; prefer {@link connectionStringEnv}. */
  connectionString?: string
  /** Credential reference holding a connection string or account SAS string. */
  connectionStringEnv?: string
  /** Credential reference holding a bare SAS token, used with {@link accountUrl}. */
  sasTokenEnv?: string
  /** Containment prefix; every operation stays below it (`''` = whole container). */
  prefix?: string
}

export const Config: z<Config> = z.object({
  containerName: z.string(),
  accountUrl: z.string(),
  connectionString: z.string().role('secret'),
  connectionStringEnv: z.string().role('credential-ref').default(DEFAULT_CONNECTION_STRING_ENV),
  sasTokenEnv: z.string().role('credential-ref').default(DEFAULT_SAS_TOKEN_ENV),
  prefix: z.string(),
})

/** Endpoint plus credential pieces parsed out of one Azure connection string. */
export interface ParsedConnectionString {
  /** `BlobEndpoint=` value with any trailing slash removed, when present. */
  readonly blobEndpoint?: string
  /** `SharedAccessSignature=` value. */
  readonly sasToken?: string
  /** `AccountName=` value. */
  readonly accountName?: string
  /** `AccountKey=` value. */
  readonly accountKey?: string
}

/**
 * Parse the Azure connection-string fields the provider consumes. A standard
 * account-key string derives the Blob endpoint when `BlobEndpoint` is absent.
 * @param value - raw connection string.
 * @returns the parsed fields, or `undefined` when neither field is present.
 */
export function parseConnectionString(value: string): ParsedConnectionString | undefined {
  const fields = new Map(value.split(';').filter(part => part !== '').map((part) => {
    const equals = part.indexOf('=')
    return equals === -1 ? [part.trim(), ''] : [part.slice(0, equals).trim(), part.slice(equals + 1).trim()]
  }))
  const endpointValue = fields.get('BlobEndpoint')
  const signatureValue = fields.get('SharedAccessSignature')
  const accountName = nonEmpty(fields.get('AccountName'))
  const accountKey = nonEmpty(fields.get('AccountKey'))
  const protocol = nonEmpty(fields.get('DefaultEndpointsProtocol')) ?? 'https'
  const endpointSuffix = nonEmpty(fields.get('EndpointSuffix')) ?? 'core.windows.net'
  const blobEndpoint = nonEmpty(endpointValue)?.replace(/\/+$/, '')
    ?? (accountName === undefined ? undefined : `${protocol}://${accountName}.blob.${endpointSuffix}`)
  const sasToken = signatureValue !== undefined && signatureValue !== '' ? ensureQuery(signatureValue) : undefined
  if (blobEndpoint === undefined && sasToken === undefined && accountKey === undefined) return undefined
  return {
    ...(blobEndpoint === undefined ? {} : { blobEndpoint }),
    ...(sasToken === undefined ? {} : { sasToken }),
    ...(accountName === undefined ? {} : { accountName }),
    ...(accountKey === undefined ? {} : { accountKey }),
  }
}

/** Return a trimmed field only when it contains a value. */
function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/** Normalize a SAS token into a query suffix beginning with `?`. */
function ensureQuery(sasToken: string): string {
  return sasToken.startsWith('?') ? sasToken : `?${sasToken}`
}

/**
 * Resolve one credential-reference name through `ctx.credentials`, falling back
 * to the launch environment when that service is absent — the same precedence
 * the other provider plugins use.
 * @param ctx - plugin context.
 * @param envName - credential-reference name (an environment variable name).
 * @returns the resolved secret value without surrounding whitespace, or `undefined`.
 */
export async function resolveCredentialValue(ctx: Context, envName: string): Promise<string | undefined> {
  const reference = credentialRef(envName)
  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    return strip((await credentials.resolve(reference))?.value)
  }
  const ambient = launchEnvironmentOf(ctx).get(envName)
  return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
}

/** Trim a resolved secret; an all-whitespace value counts as absent. */
function strip(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * Resolve one operation's endpoint and credential from the configuration.
 * Precedence: literal connection string, then connection-string reference
 * (through `ctx.credentials` or the launch environment), then
 * {@link Config.accountUrl} with the SAS-token reference.
 * @param ctx - plugin context.
 * @param config - plugin configuration.
 * @returns the target pieces, or `undefined` when nothing resolves.
 */
export async function resolveTargetFrom(ctx: Context, config: Config): Promise<AzureBlobTarget | undefined> {
  const literal = config.connectionString !== undefined && config.connectionString !== '' ? config.connectionString : undefined
  const connectionString = literal ?? await resolveCredentialValue(ctx, config.connectionStringEnv ?? DEFAULT_CONNECTION_STRING_ENV)
  if (connectionString !== undefined) {
    const parsed = parseConnectionString(connectionString)
    if (parsed?.blobEndpoint !== undefined && parsed.sasToken !== undefined) {
      return {
        containerUrl: `${parsed.blobEndpoint}/${config.containerName}`,
        authentication: { kind: 'sas', sasToken: parsed.sasToken },
      }
    }
    if (
      parsed?.blobEndpoint !== undefined
      && parsed.accountName !== undefined
      && parsed.accountKey !== undefined
      && isBase64(parsed.accountKey)
    ) {
      return {
        containerUrl: `${parsed.blobEndpoint}/${config.containerName}`,
        authentication: { kind: 'sharedKey', accountName: parsed.accountName, accountKey: parsed.accountKey },
      }
    }
  }
  if (config.accountUrl === undefined || config.accountUrl === '') return undefined
  const sasToken = await resolveCredentialValue(ctx, config.sasTokenEnv ?? DEFAULT_SAS_TOKEN_ENV)
  if (sasToken === undefined) return undefined
  return {
    containerUrl: `${config.accountUrl.replace(/\/+$/, '')}/${config.containerName}`,
    authentication: { kind: 'sas', sasToken: ensureQuery(sasToken) },
  }
}

/** Azure Storage account keys must be non-empty Base64 before a request can sign with them. */
function isBase64(value: string): boolean {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return false
  return Buffer.from(value, 'base64').byteLength > 0
}

/**
 * Register the Azure Blob provider with `ctx.blobStore`.
 * @param ctx - plugin context carrying the blob-store service.
 * @param config - the composition-level provider settings.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.blobStore.registerProvider(new AzureBlobProvider({
    scopePrefix: normalizeScope(config.prefix ?? ''),
    resolveTarget: () => resolveTargetFrom(ctx, config),
  }))
}

/** Normalize the configured prefix into scope form: trimmed of slashes. */
function normalizeScope(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, '')
}
