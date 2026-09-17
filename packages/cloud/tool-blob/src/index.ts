/**
 * Model-facing `cloud_ls`, `cloud_pull`, and `cloud_push` tools over
 * `ctx.blobStore`. This package owns schemas, validation, staging locations,
 * caps, prompt guidance, and presentation — never concrete providers. The tools
 * take no timeout budget: blob transfers are untimed like the filesystem seam's
 * file IO, with cancellation flowing through the execution signal.
 * @module @gyaani/dsh-tool-blob
 */

import type { Context } from '@gyaani/cordis'
import z from '@gyaani/schemastery'
import type {} from '@gyaani/dsh-blob-store'
import { applyLsTool } from './ls.ts'
import { applyPullTool } from './pull-tool.ts'
import { applyPushTool } from './push-tool.ts'
import { CloudWorkspaceService } from './workspace-service.ts'

export { LS_MAX_RESULTS, applyLsTool, formatLsOutput, parseLsArgs, presentLsCall } from './ls.ts'
export type { LsValue } from './ls.ts'
export { applyPullTool, formatPullOutput, parsePullArgs, presentPullCall } from './pull-tool.ts'
export { applyPushTool, formatPushOutput, parsePushArgs, presentPushCall } from './push-tool.ts'
export type { PushValue } from './push-tool.ts'
export { CloudWorkspaceService } from './workspace-service.ts'
export type { CloudWorkspaceDownload, CloudWorkspaceOptions, CloudWorkspaceStagedFile } from './workspace-service.ts'
export {
  MANIFEST_FILENAME,
  STAGING_DIRNAME,
  emptyManifest,
  normalizeLocalPath,
  readManifest,
  resolveStageRoot,
  resolveStageRootForWorkspace,
  writeManifest,
} from './stage.ts'
export type { Manifest, ManifestEntry, ManifestOrigin } from './stage.ts'
export { listAllUnder, pullPath } from './pull.ts'
export { KNOWLEDGE_BASE_DIRNAME, assertSignedReadUrl, signedUrlDestination, stageSignedUrl } from './signed-url.ts'
export type { FetchLike, SignedUrlCaps, SignedUrlStageRequest, SignedUrlStaged } from './signed-url.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-blob'

/** Services required by the cloud storage tool suite. */
export const inject = ['tools', 'blobStore', 'systemPrompt']

/** Default cap on one pulled object's size in bytes (50 MiB). */
export const DEFAULT_PULL_MAX_OBJECT_BYTES = 52_428_800

/** Default cap on how many files one pull may stage (64). */
export const DEFAULT_PULL_MAX_FILES = 64

/** Default stop-and-report bound on one pull's total bytes (256 MiB). */
export const DEFAULT_PULL_MAX_TOTAL_BYTES = 268_435_456

/** Default hosts a browser-supplied signed storage URL may target. */
export const DEFAULT_SIGNED_URL_HOSTS = ['*.blob.core.windows.net']

/** Plugin config: which cloud tools to register, staging location, and pull guard rails. */
export interface Config {
  /** Register `cloud_ls`. Defaults to true. */
  ls?: boolean
  /** Register `cloud_pull`. Defaults to true. */
  pull?: boolean
  /** Register `cloud_push`. Defaults to true. */
  push?: boolean
  /** Absolute staging root override; defaults to `<session workspace>/.dsh-cloud`. */
  stagingDir?: string
  /** Hard cap on one pulled object's size in bytes; exceeding it fails the pull. */
  pullMaxObjectBytes?: number
  /** Hard cap on the file count of one pull; exceeding it stops early with a truncation flag. */
  pullMaxFiles?: number
  /** Stop-and-report bound on one pull's total bytes. */
  pullMaxTotalBytes?: number
  /**
   * Hosts a browser-supplied signed storage URL may target. The browser holds
   * the only Knowledge Base credential, so it resolves the signed URL and the
   * host fetches it; this list is what stops that fetch from reaching anywhere
   * else. A leading `*.` matches one or more leading labels.
   */
  signedUrlHosts?: string[]
}

export const Config: z<Config> = z.object({
  ls: z.boolean().default(true),
  pull: z.boolean().default(true),
  push: z.boolean().default(true),
  stagingDir: z.string(),
  pullMaxObjectBytes: z.number().default(DEFAULT_PULL_MAX_OBJECT_BYTES),
  pullMaxFiles: z.number().default(DEFAULT_PULL_MAX_FILES),
  pullMaxTotalBytes: z.number().default(DEFAULT_PULL_MAX_TOTAL_BYTES),
  signedUrlHosts: z.array(z.string()).default(DEFAULT_SIGNED_URL_HOSTS),
})

/** Complete config after schemastery applies every field default. */
type ResolvedConfig = Required<Config>

/** Configured caps must be positive integers. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) throw new Error(`tool-blob: ${name} must be a positive integer`)
}

/** Register the enabled cloud-storage tools plus their shared system-prompt guidance. */
export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  assertPositiveInteger('pullMaxObjectBytes', resolved.pullMaxObjectBytes)
  assertPositiveInteger('pullMaxFiles', resolved.pullMaxFiles)
  assertPositiveInteger('pullMaxTotalBytes', resolved.pullMaxTotalBytes)

  // A deployment that mounts the staging seam without a storage provider turns
  // every tool off, and the guidance goes with them: describing cloud_* tools
  // the model was never given is how a model spends a turn calling one.
  if (resolved.ls || resolved.pull || resolved.push) {
    ctx.systemPrompt.section({
      name: 'tool:cloud',
      order: 112,
      text: 'The cloud_* tools reach files in mounted cloud object storage. Use cloud_ls to browse, cloud_pull to download a blob or directory into .dsh-cloud for local work with the ordinary file tools, and cloud_push to store edits back. Pulled files record their source version, so cloud_push fails loudly when the remote changed meanwhile; re-pull to inspect or pass force:true to overwrite.',
    })
  }

  if (resolved.ls) applyLsTool(ctx)
  // stagingDir is optional WITHOUT a schemastery default, so it is read from the
  // raw config rather than the Required<> projection the defaulted fields use.
  const stagingDir = config.stagingDir !== undefined && config.stagingDir !== ''
    ? { stagingDir: config.stagingDir }
    : {}
  const workspaceService = new CloudWorkspaceService(ctx.blobStore, {
    ...stagingDir,
    maxObjectBytes: resolved.pullMaxObjectBytes,
    maxFiles: resolved.pullMaxFiles,
    maxTotalBytes: resolved.pullMaxTotalBytes,
    signedUrlHosts: resolved.signedUrlHosts,
  })
  ctx.effect(() => ctx.reflect.provide('cloudWorkspace', workspaceService), 'tool-blob.cloudWorkspace')
  if (resolved.pull) {
    applyPullTool(ctx, {
      ...stagingDir,
      maxObjectBytes: resolved.pullMaxObjectBytes,
      maxFiles: resolved.pullMaxFiles,
      maxTotalBytes: resolved.pullMaxTotalBytes,
    })
  }
  if (resolved.push) applyPushTool(ctx, stagingDir)
}
