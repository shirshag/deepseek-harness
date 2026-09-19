/**
 * Managed-models plugin, browser half. It provides `ctx.managedModels`: the
 * admin's route list fetched from the Gyaani Admin API and published to the
 * host, plus each route's allowance for display.
 *
 * This plugin exists in the browser only, because the Workbench session
 * credential does. It never handles that credential itself — every request
 * goes through `ctx.workbenchAccess`, which owns refresh, retry and the
 * unauthorized redirect — and it never opens a sealed connection blob, which
 * only the host can do.
 * @module @gyaani/dsh-client-managed-models/client
 */

import type { ClientContext } from '@gyaani/dsh-client-runtime/client'
import type {} from '@gyaani/dsh-client-access/client'
import type { ConnectionHandle } from '@gyaani/dsh-api-remotes/client'
import { startAutoRefresh } from './auto-refresh.ts'
import { WorkbenchManagedModels } from './service.ts'

export { startAutoRefresh } from './auto-refresh.ts'
export type { AutoRefreshAccessSource, AutoRefreshErrorSink } from './auto-refresh.ts'
export { WorkbenchManagedModels } from './service.ts'
export type { ManagedModelsAccessSource, ManagedModelsApi } from './service.ts'
export { decodeModelList, decodeModelUsage } from './decode.ts'
export { MODEL_LIST_PATH, MODEL_USAGE_PATH } from './paths.ts'
export type { ManagedModelEntry, ManagedModelsService, ModelUsage } from './types.ts'

/** Services required by the managed-models plugin. */
export const inject = ['workbenchAccess', 'connection']

/**
 * Provide the managed-models service for the active Workbench session.
 * @param ctx - client root context carrying the Workbench access service.
 */
export function apply(ctx: ClientContext): void {
  const connection = ctx.get('connection') as ConnectionHandle
  const service = new WorkbenchManagedModels(ctx.workbenchAccess, connection.api)
  ctx.effect(() => ctx.reflect.provide('managedModels', service), 'managed-models: service registration')
  ctx.effect(
    () => startAutoRefresh(ctx.workbenchAccess, service, (error) => {
      // Reported, not rethrown: a failed publish leaves the previous route set
      // registered, and the next access-state change republishes.
      console.error('[managed-models] publishing the admin route set failed:', error)
    }),
    'managed-models: publish on session change',
  )
}
