/**
 * Admin-supplied LLM model routes: the routes a tenant deployment publishes
 * to each install, registered on `ctx.llm` with no user-facing configuration
 * surface at all.
 *
 * The split this package sits in is deliberate. The Workbench bearer token
 * lives only in the browser, and the desktop transport actively prevents it
 * reaching the host, so `GET /v1/model-list` is fetched by the *browser*,
 * which forwards each row — including the sealed `connection` blob it cannot
 * open — to the host over a privileged RPC. The host holds the secret, opens
 * the blob, and registers the adapter. Nothing user-editable is involved:
 * there is no settings section and no configurable-provider entry, so a
 * published route has no settings address even if the Models page were
 * mounted.
 *
 * The decrypted token never leaves memory. `resolveApiKey` closes over an
 * in-memory map rather than routing through `ctx.credentials`, whose only
 * production provider writes `$DSH_HOME/.credentials.yaml` to disk. The
 * precedent is `llm.discoverModels`, which accepts a plaintext key, uses it
 * for one request, and never stores or echoes it.
 *
 * ```yaml
 * - id: llm-managed
 *   name: '@gyaani/dsh-llm-managed'
 *   config:
 *     secret: !!js process.env.DSH_MODEL_CONNECTION_SECRET
 *     keyDerivation: raw
 * ```
 * @module @gyaani/dsh-llm-managed
 */

import { Service } from '@gyaani/cordis'
import type { Context } from '@gyaani/cordis'
import z from '@gyaani/schemastery'
import { PiAiAdapter, resolveProfiles } from '@gyaani/dsh-llm-pi-ai'
import type { PiAiProviderProfile, ResolvedPiAiProviderProfile } from '@gyaani/dsh-llm-pi-ai'
import type { AdapterRegistrationHandle } from '@gyaani/dsh-llm'
// Context augmentation only. The service is optional — a composition without
// it must still publish routes — so it is reached through `ctx.get` rather
// than declared in `static inject`.
import type {} from '@gyaani/dsh-agent-default-model'
import { decodeConnection, deriveConnectionKey } from './connection.ts'
import type { ConnectionKeyDerivation, ManagedConnection } from './connection.ts'
import { sortRows, toProfile } from './rows.ts'
import type { ManagedModelRow, ManagedModelSummary } from './types.ts'

export {
  CONNECTION_KEY_DERIVATIONS,
  CONNECTION_VERSION,
  decodeConnection,
  deriveConnectionKey,
} from './connection.ts'
export type { ConnectionKeyDerivation, ManagedConnection } from './connection.ts'
export { resolveReasoning, sortRows, toProfile } from './rows.ts'
export type * from './types.ts'

declare module '@gyaani/cordis' {
  interface Context {
    managedModels: ManagedModelRegistry
  }
}

/** Plugin config. Both fields are deployment facts the admin backend dictates. */
export interface Config {
  /**
   * The shared secret, base64, as the admin backend publishes it. Required:
   * a build with no secret could open no route, so an absent value is a
   * misconfiguration and fails at load rather than at first sign-in.
   *
   * Source this from the packaged deployment configuration, never from a
   * `VITE_` variable — that would bake it into the public browser bundle.
   */
  secret: string
  /** How {@link secret} becomes the AES-256 key; must match the backend. */
  keyDerivation?: ConnectionKeyDerivation
  /**
   * Repoint the Agent default model at a published route when the stored
   * default names a route nobody serves.
   *
   * For a deployment that serves admin routes *only*: the composed default
   * names a provider whose adapter is no longer mounted, and every new Agent
   * would fail with `model-unavailable` before the user could pick anything.
   *
   * Off by default, because a deployment running admin routes beside a
   * developer's own keys must never have its stored selection rewritten.
   */
  repairDefaultModel?: boolean
}

/** One generation's worth of state, swapped atomically by a publish. */
interface Generation {
  /** Validated profiles by route key, the identity `PiAiAdapter` memoizes on. */
  profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /** Bearer token by route key. Memory only. */
  tokens: ReadonlyMap<string, string>
  /** Secret-free descriptions, in picker order. */
  summaries: readonly ManagedModelSummary[]
  /**
   * The selection a repaired default should take: the first enabled route in
   * picker order, with the upstream model id from inside its sealed blob.
   * Captured while `publish` is already staging, because the resolved profile
   * map no longer says which route came first.
   */
  fallback?: { provider: string; model: string }
}

/** The empty generation, which is also the state before the first publish. */
const EMPTY: Generation = { profiles: new Map(), tokens: new Map(), summaries: [] }

/**
 * Owns the admin-supplied route set: its decryption, its validation, and its
 * registration on `ctx.llm`.
 *
 * A registry rather than a store or a controller: it owns a dynamic set of
 * named registrations with duplicate rules, a lifetime, and disposal. Plural
 * key, because it owns several named routes.
 */
export default class ManagedModelRegistry extends Service {
  static inject = ['llm']

  static Config: z<Config> = z.object({
    secret: z.string().required(),
    keyDerivation: z.union(['raw', 'sha256', 'sha256-text'] as const).default('raw'),
    repairDefaultModel: z.boolean().default(false),
  })

  override readonly name: string = 'llm-managed'

  /** The AES key, derived once at load so a bad secret fails loudly there. */
  private readonly key: Buffer
  /** The live generation; replaced wholesale, never mutated in place. */
  private generation: Generation = EMPTY
  /** The adapter instance, created once and kept across route-set swaps. */
  private readonly adapter: PiAiAdapter
  /** The registration handle, absent until the first publish with a route. */
  private registration: AdapterRegistrationHandle | undefined
  /** Whether a default naming an unpublished route should be repaired. */
  private readonly repairDefaultModel: boolean

  constructor(ctx: Context, config: Config) {
    super(ctx, 'managedModels')
    // Programmatic construction may bypass Schemastery normalization, so the
    // derivation default is re-applied rather than assumed.
    this.key = deriveConnectionKey(config.secret, config.keyDerivation ?? 'raw')
    this.repairDefaultModel = config.repairDefaultModel ?? false
    this.adapter = new PiAiAdapter({
      profiles: () => this.generation.profiles,
      // Resolved per stream call and frozen for that call, so a publish
      // landing mid-turn cannot repoint a stream already reading.
      resolveApiKey: provider => Promise.resolve(this.generation.tokens.get(provider)),
      resolveAttachments: () => this.ctx.get('attachments'),
    })
  }

  /**
   * Replace the whole route set with the published rows.
   *
   * Staged then swapped, like the MCP tool bridge's `syncTools`: every row is
   * decrypted and validated into a fresh generation first, and any failure
   * throws before anything is committed, so a malformed row cannot leave the
   * registry half-updated. (An earlier revision of this comment credited the
   * MCP *manager's* reconcile, which is not a stage-then-swap at all — it is a
   * per-entry best-effort loop that removes an entry before re-creating it.
   * `syncTools` is the pattern actually described here.) The route-set change itself goes through the
   * registration handle's `replace`, one atomic registry section — disposing
   * and re-registering would publish an empty route set in between, and an
   * observer reacting to it would see every model vanish and come back.
   * @param rows - every route the user may currently use, in any order.
   */
  publish(rows: readonly ManagedModelRow[]): void {
    const profileRecord: Record<string, PiAiProviderProfile> = {}
    const tokens = new Map<string, string>()
    const summaries: ManagedModelSummary[] = []
    const seen = new Set<string>()
    let fallback: { provider: string; model: string } | undefined
    for (const row of sortRows(rows)) {
      if (typeof row.id !== 'string' || row.id.length === 0) {
        throw new Error('llm-managed: a published route has no id')
      }
      if (seen.has(row.id)) throw new Error(`llm-managed: duplicate published route "${row.id}"`)
      seen.add(row.id)
      const displayName = row.display_name !== undefined && row.display_name.length > 0 ? row.display_name : row.id
      const enabled = row.enabled !== false
      summaries.push({
        id: row.id,
        displayName,
        enabled,
        ...row.connection_expires_at === undefined ? {} : { expiresAt: row.connection_expires_at },
      })
      // A disabled route is published as present but unselectable, so it is
      // described and never registered — and its blob is never opened, which
      // keeps a deliberately parked route from failing the whole swap.
      if (!enabled) continue
      const connection: ManagedConnection = decodeConnection(row.connection, this.key)
      profileRecord[row.id] = toProfile(row, connection)
      tokens.set(row.id, connection.token)
      fallback ??= { provider: row.id, model: connection.model }
    }
    // Throws on anything the adapter cannot serve, still before any commit.
    const profiles = resolveProfiles(profileRecord)
    this.generation = { profiles, tokens, summaries, ...fallback === undefined ? {} : { fallback } }
    this.commit([...profiles.keys()])
    this.repairDefault()
  }

  /**
   * Drop every route: the sign-out and user-switch path. Routes are
   * process-global, so a user switch must clear before re-publishing or the
   * next user inherits the previous one's routes.
   */
  clear(): void {
    this.generation = EMPTY
    this.commit([])
  }

  /**
   * Every published route, in picker order, with no endpoint and no token —
   * the shape is structurally secret-free.
   * @returns the current descriptions.
   */
  list(): readonly ManagedModelSummary[] {
    return this.generation.summaries
  }

  /**
   * The earliest sealed-connection expiry across enabled routes, for a
   * consumer scheduling its refetch.
   * @returns epoch milliseconds, or `undefined` when no route published one.
   */
  earliestExpiry(): number | undefined {
    let earliest: number | undefined
    for (const summary of this.generation.summaries) {
      if (!summary.enabled || summary.expiresAt === undefined) continue
      if (earliest === undefined || summary.expiresAt < earliest) earliest = summary.expiresAt
    }
    return earliest
  }

  /**
   * Point the Agent default model at a published route, but only when the
   * stored default names a route this publish does not serve.
   *
   * Repairing a dangling default is the goal; overwriting a deliberate choice
   * is not, so a default already naming a published route is left alone and a
   * user who picked the second route keeps it across sign-ins.
   *
   * The write is fire-and-forget. `saveSelection` persists through the
   * settings document and `publish` is synchronous, whose throw becomes the
   * RPC's `models-rejected` — a failed settings write must not fail a route
   * publish that has already committed and is serving.
   */
  private repairDefault(): void {
    if (!this.repairDefaultModel) return
    const fallback = this.generation.fallback
    if (fallback === undefined) return
    const defaults = this.ctx.get('agentDefaultModel')
    if (defaults === undefined) return
    if (this.generation.profiles.has(defaults.currentSelection().provider)) return
    void defaults.saveSelection(fallback).catch((error: unknown) => {
      this.ctx.logger.warn('llm-managed: could not repoint the default model at a published route')
      this.ctx.logger.warn(error)
    })
  }

  /** Register or re-point the adapter's route set. */
  private commit(routes: readonly string[]): void {
    if (this.registration !== undefined) {
      this.registration.replace([...routes])
      return
    }
    // `registerAdapter` refuses an empty route set, so the first registration
    // waits for a publish that actually carries one. Before that there is
    // nothing to serve and `session.prompt` refuses with `model-unavailable`,
    // which is already the behaviour for an unserved route.
    if (routes.length === 0) return
    this.registration = this.ctx.llm.registerAdapter([...routes], this.adapter)
  }
}
