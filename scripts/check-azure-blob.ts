/**
 * Check the configured Azure Blob credentials with the same connection parsing
 * and Shared Key signing path the Cloud Files feature uses. It prints no
 * credentials, account names, container names, request URLs, or blob names.
 */

import { loadLayeredEnv } from '@gyaani/dsh-app-boot'
import {
  listBlobsPage,
  parseConnectionString,
  type BlobEndpoint,
} from '@gyaani/dsh-blob-store-azure'

loadLayeredEnv('azure-blob-check')

const connectionString = required('AZURE_STORAGE_CONNECTION_STRING')
const containerName = required('AZURE_CONTAINER_NAME')
const endpoint = endpointFrom(connectionString, containerName)
const prefix = listingPrefix(process.env.AZURE_BLOB_PREFIX)

try {
  const page = await listBlobsPage(fetch, endpoint, prefix, 1, undefined, AbortSignal.timeout(15_000))
  console.log(`Azure Blob authentication succeeded. Listed ${String(page.blobs.length + page.prefixes.length)} entry or entries.`)
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Azure Blob authentication failed: ${message}`)
  const detail = authenticationDetail(error)
  if (detail !== undefined) console.error(`Azure authentication detail: ${detail}`)
  process.exitCode = 1
}

/**
 * Normalize the optional listing scope under the container into an Azure
 * listing prefix: no leading slash, one trailing slash, `''` when unset.
 */
function listingPrefix(value: string | undefined): string {
  const parts = (value ?? '').split('/').filter(segment => segment.trim() !== '')
  return parts.length === 0 ? '' : `${parts.join('/')}/`
}

/** Return one required non-empty environment variable without exposing its value. */
function required(name: string): string {
  const value = process.env[name]?.trim()
  if (value === undefined || value === '') throw new Error(`${name} is required`)
  return value
}

/** Derive the provider endpoint using the same accepted connection-string forms as the Azure Blob plugin. */
function endpointFrom(connection: string, container: string): BlobEndpoint {
  const parsed = parseConnectionString(connection)
  if (parsed?.blobEndpoint !== undefined && parsed.sasToken !== undefined) {
    return {
      containerUrl: `${parsed.blobEndpoint}/${container}`,
      authentication: { kind: 'sas', sasToken: parsed.sasToken },
    }
  }
  if (parsed?.blobEndpoint !== undefined && parsed.accountName !== undefined && parsed.accountKey !== undefined) {
    return {
      containerUrl: `${parsed.blobEndpoint}/${container}`,
      authentication: { kind: 'sharedKey', accountName: parsed.accountName, accountKey: parsed.accountKey },
    }
  }
  throw new Error('AZURE_STORAGE_CONNECTION_STRING does not contain a usable Azure Blob endpoint and credential')
}

/** Extract Azure's non-secret server-side authentication explanation from the provider error. */
function authenticationDetail(error: unknown): string | undefined {
  if (!(error instanceof Error) || typeof error.cause !== 'object' || error.cause === null) return undefined
  const detail = (error.cause as { authenticationErrorDetail?: unknown }).authenticationErrorDetail
  return typeof detail === 'string' ? detail : undefined
}
