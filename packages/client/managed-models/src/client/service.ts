/**
 * The managed-models provider, browser half.
 *
 * It reads the two admin endpoints through `ctx.workbenchAccess`, which owns
 * the session credential, its refresh and the single reactive retry — nothing
 * here touches a token, a cookie or an absolute URL — and hands the rows to
 * the host over `models.publish`.
 *
 * It never opens a sealed `connection` blob, and could not: the secret lives
 * only in the host. That is the point of the split. The blob is forwarded
 * verbatim, and everything this tier can see is a display name and an opaque
 * string.
 *
 * Usage is browser-only and never reaches the host. Nothing gates on it; all
 * blocking happens at the model endpoint itself, which answers an over-limit
 * request with quota wording the harness classifies as `QUOTA`.
 * @module @gyaani/dsh-client-managed-models/client/service
 */

import type { IApiClient, PublishedModelRow, PublishedModelView } from '@gyaani/dsh-api-remotes/client'
import { decodeModelList, decodeModelUsage } from './decode.ts'
import { MODEL_LIST_PATH, MODEL_USAGE_PATH } from './paths.ts'
import type { ManagedModelEntry, ManagedModelsService, ModelUsage } from './types.ts'

/** The access-service surface this provider depends on. */
export interface ManagedModelsAccessSource {
  /** Issue one credentialed request beneath the configured API root. */
  requestProtected(path: string, init?: RequestInit): Promise<Response>
}

/** The host methods this provider calls. */
export type ManagedModelsApi = Pick<IApiClient, 'models'>

/** Parse one JSON response, reporting the status when the body is not JSON. */
async function readJson(response: Response, endpoint: string): Promise<unknown> {
  const text = await response.text()
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`managed-models: ${endpoint} answered HTTP ${String(response.status)} with a non-JSON body`)
  }
}

/** Provider for `ctx.managedModels` in the browser tier. */
export class WorkbenchManagedModels implements ManagedModelsService {
  /** Routes the host last accepted. */
  private views: readonly PublishedModelView[] = []
  /** Usage by route id, from the last successful usage read. */
  private usage: ReadonlyMap<string, ModelUsage> = new Map()

  constructor(
    private readonly access: ManagedModelsAccessSource,
    private readonly api: ManagedModelsApi,
  ) {}

  entries(): readonly ManagedModelEntry[] {
    return this.views.map(view => ({
      id: view.id,
      displayName: view.displayName,
      enabled: view.enabled,
      ...view.expiresAt === undefined ? {} : { expiresAt: view.expiresAt },
      // Absent usage stays absent. Substituting zeros would render a funded
      // route as exhausted, which is worse than showing no figure at all.
      ...this.usage.has(view.id) ? { usage: this.usage.get(view.id) as ModelUsage } : {},
    }))
  }

  /**
   * Fetch both endpoints and publish the route set to the host.
   *
   * The two reads are independent on purpose. A usage failure must not stop a
   * route set from reaching the host — usage is display only, and refusing to
   * publish over it would empty the picker to protect a number nothing gates
   * on. A model-list failure, by contrast, aborts: publishing a partial set
   * would revoke the routes it omits.
   * @param signal - cancellation forwarded to both requests.
   * @returns the routes the host accepted.
   */
  async refresh(signal?: AbortSignal): Promise<readonly PublishedModelView[]> {
    const rows = await this.fetchRows(signal)
    const published = await this.api.models.publish({ models: rows }, signal)
    if (!published.result.ok) {
      throw new Error(`managed-models: the host refused the published routes: ${published.result.error.message}`)
    }
    this.views = published.result.value.models
    await this.refreshUsage(signal)
    return this.views
  }

  /** Revoke every route, the sign-out and user-switch path. */
  async signOut(): Promise<void> {
    const published = await this.api.models.publish({ models: [] })
    if (published.result.ok) this.views = published.result.value.models
    this.usage = new Map()
  }

  /** Read and decode `/v1/model-list`. */
  private async fetchRows(signal?: AbortSignal): Promise<PublishedModelRow[]> {
    const response = await this.access.requestProtected(MODEL_LIST_PATH, {
      headers: { accept: 'application/json' },
      ...signal === undefined ? {} : { signal },
    })
    return decodeModelList(await readJson(response, MODEL_LIST_PATH))
  }

  /**
   * Read `/v1/model-usage`, keeping the previous figures on failure.
   *
   * Usage is a display, and a display that vanishes on a transient error is
   * worse than one that is briefly stale.
   */
  private async refreshUsage(signal?: AbortSignal): Promise<void> {
    try {
      const response = await this.access.requestProtected(MODEL_USAGE_PATH, {
        headers: { accept: 'application/json' },
        ...signal === undefined ? {} : { signal },
      })
      const rows = decodeModelUsage(await readJson(response, MODEL_USAGE_PATH))
      // A usage id with no route is ignored rather than rendered: the model
      // list is what says which routes exist.
      this.usage = new Map(rows.map(row => [row.id, row]))
    } catch {
      // Deliberately swallowed, for the reason in the doc comment above.
    }
  }
}
