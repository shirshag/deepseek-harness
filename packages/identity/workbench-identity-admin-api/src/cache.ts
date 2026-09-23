/**
 * Freshness-bounded verification cache keyed by a hash of the credential.
 *
 * Three properties matter more than hit rate. The raw bearer is never a key or
 * a value, so a heap dump of a running Host is not a credential store. A
 * `unavailable` outcome is never stored, so one identity-server blip cannot
 * pin every caller into a failing state for the rest of the positive TTL. And
 * entries are bounded, so token rotation — a new token per refresh, every few
 * minutes, per user — cannot grow the map without limit.
 *
 * @module @gyaani/dsh-workbench-identity-admin-api/cache
 */

import { createHash } from 'node:crypto'
import type { WorkbenchIdentityResult } from '@gyaani/dsh-workbench-identity'

/** Opaque cache key; a hash of the credential and the declared organization. */
export type VerificationKey = string & { readonly __verificationKey: unique symbol }

/** Freshness bounds applied to stored outcomes. */
export interface VerificationCacheBounds {
  /** How long a verified principal may be reused, in milliseconds. */
  readonly positiveTtlMs: number
  /** How long a refusal may be reused, in milliseconds. */
  readonly negativeTtlMs: number
  /** Maximum retained entries; the least recently used is evicted beyond it. */
  readonly maxEntries: number
}

interface CacheEntry {
  readonly result: WorkbenchIdentityResult
  readonly expiresAt: number
}

/**
 * Derive the cache key for one credential.
 *
 * The declared organization is part of the key because the same token
 * resolves to a different principal per organization, and a key that ignored
 * it would serve one organization's scope to a caller asking for another. The
 * separator is a NUL, which cannot appear in either component, so no pair of
 * distinct inputs can collide by concatenation.
 * @param bearer - The caller's raw bearer token; hashed, never retained.
 * @param declaredOrganizationId - Organization the caller asked for, if any.
 * @returns the opaque key.
 */
export function verificationKey(bearer: string, declaredOrganizationId?: string): VerificationKey {
  return createHash('sha256')
    .update(bearer, 'utf8')
    .update('\0')
    .update(declaredOrganizationId ?? '', 'utf8')
    .digest('hex') as VerificationKey
}

/**
 * Bounded, freshness-limited store of verification outcomes with
 * single-flight de-duplication.
 *
 * Single-flight is not an optimization here. One page load fires several
 * independent RPCs and stream opens at once, each carrying the same token; without
 * de-duplication every one of them becomes its own upstream verification, so
 * the identity server sees a burst proportional to the Workbench's internal
 * call graph rather than to its users.
 */
export class VerificationCache {
  private readonly entries = new Map<VerificationKey, CacheEntry>()
  private readonly inFlight = new Map<VerificationKey, Promise<WorkbenchIdentityResult>>()

  constructor(private readonly bounds: VerificationCacheBounds, private readonly now: () => number) {}

  /**
   * Read one unexpired outcome.
   * @param key - Cache key.
   * @returns the stored outcome, or `undefined` when absent or stale.
   */
  get(key: VerificationKey): WorkbenchIdentityResult | undefined {
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      return undefined
    }
    // Re-insert so iteration order is least-recently-used first.
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.result
  }

  /**
   * Store one outcome under the bound matching its kind. An `unavailable`
   * failure is deliberately not stored.
   * @param key - Cache key.
   * @param result - Outcome to retain.
   */
  set(key: VerificationKey, result: WorkbenchIdentityResult): void {
    if (!result.ok && result.failure.kind === 'unavailable') return
    const ttl = result.ok ? this.bounds.positiveTtlMs : this.bounds.negativeTtlMs
    if (ttl <= 0) return
    this.entries.delete(key)
    this.entries.set(key, { result, expiresAt: this.now() + ttl })
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.bounds.maxEntries) break
      this.entries.delete(oldest)
    }
  }

  /** Drop every entry. */
  clear(): void {
    this.entries.clear()
  }

  /**
   * Join the verification already running for this key, or start one.
   *
   * The in-flight entry is removed when the call settles, including on
   * rejection, so one aborted caller never poisons the next.
   * @param key - Cache key.
   * @param start - Begins one upstream verification.
   * @returns the shared outcome.
   */
  async singleFlight(key: VerificationKey, start: () => Promise<WorkbenchIdentityResult>): Promise<WorkbenchIdentityResult> {
    const running = this.inFlight.get(key)
    if (running !== undefined) return await running
    // A second verification for this key cannot exist yet: one is only started
    // when the lookup above finds none, which stays true until this `finally`
    // removes the entry. The delete is therefore unconditional.
    const promise = start().finally(() => { this.inFlight.delete(key) })
    this.inFlight.set(key, promise)
    return await promise
  }
}
