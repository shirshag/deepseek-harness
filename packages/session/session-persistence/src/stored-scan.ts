/**
 * The backend-agnostic rules row-shaped backends share: the torn-tail scan over
 * decoded rows, and the mapping from stored columns onto a {@link SessionHeader}.
 *
 * Every row-shaped backend faces the same two questions on load — which of the
 * rows it read are the committed log rather than a tail an interrupted process
 * never finished writing, and which nullable columns become omitted optional
 * header fields. Both are properties of the persistence contract, not of a
 * driver, so they live here and each backend supplies only its own row decoder
 * and its own column reads.
 *
 * @module dsh-session-persistence/stored-scan
 */

import type { OwnerClientId, OwnerOrgId, OwnerUserId, SessionEvent, SessionHeader, SessionId, SurfaceOp } from '@gyaani/dsh-session'

/**
 * A stored session's header columns, already decoded into their JavaScript
 * types by the backend. `null` means the column is absent, which the header
 * expresses by omitting the field rather than by carrying an explicit
 * `undefined`.
 */
export interface StoredHeaderColumns {
  readonly version: number
  readonly id: string
  readonly createdAt: number
  /** The owning client id column. Required: a stored session always has one. */
  readonly ownerClientId: string
  /** The owning organization id column. */
  readonly ownerOrgId: string
  /** The owning user id column. */
  readonly ownerUserId: string
  readonly cwd: string | null
  readonly parentSession: string | null
  readonly seedLength: number | null
  readonly origin: 'subagent' | null
  readonly delegationDepth: number | null
  readonly agentPreset: string | null
}

/**
 * Rebuild a {@link SessionHeader} from decoded stored columns.
 * @param columns - the row's values, `null` for every absent column.
 * @returns the header, with absent columns omitted rather than undefined.
 * @throws when `createdAt` is not a non-negative safe integer, or when any
 *   owner column is empty — durable boundaries, so an unusable value is refused
 *   here rather than propagated. An empty owner part in particular would make
 *   the stored scope unmatchable, which reads as "belongs to nobody".
 */
export function sessionHeaderFrom(columns: StoredHeaderColumns): SessionHeader {
  if (!Number.isSafeInteger(columns.createdAt) || columns.createdAt < 0) {
    throw new Error('stored session createdAt must be a non-negative safe integer')
  }
  for (const [part, value] of [
    ['owner_client_id', columns.ownerClientId],
    ['owner_org_id', columns.ownerOrgId],
    ['owner_user_id', columns.ownerUserId],
  ] as const) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error(`stored session ${part} must be a non-empty string`)
    }
  }
  return {
    version: columns.version,
    id: columns.id as SessionId,
    createdAt: columns.createdAt,
    owner: {
      clientId: columns.ownerClientId as OwnerClientId,
      organizationId: columns.ownerOrgId as OwnerOrgId,
      userId: columns.ownerUserId as OwnerUserId,
    },
    ...columns.cwd !== null ? { cwd: columns.cwd } : {},
    ...columns.parentSession !== null ? { parentSession: columns.parentSession as SessionId } : {},
    ...columns.seedLength !== null ? { seedLength: columns.seedLength } : {},
    ...columns.origin !== null ? { origin: columns.origin } : {},
    ...columns.delegationDepth !== null ? { delegationDepth: columns.delegationDepth } : {},
    ...columns.agentPreset !== null ? { agentPreset: columns.agentPreset } : {},
  }
}

/** The columns the scan reads directly, before a row is decoded. */
export interface StoredEventRow {
  /**
   * The row's own sequence number, used only to name a corrupt row. Drivers
   * that decode a 64-bit column to a string keep it as one; the decoded event's
   * seq, not this column, is what the scan compares.
   */
  readonly seq: number | string
  /** The row's event type, present even when the payload column is corrupt. */
  readonly type: string
}

/**
 * A stored event's columns, decoded into their JavaScript types by the backend.
 * The three envelope columns are `null` when the event carries no such
 * metadata, which the event expresses by omitting the field.
 */
export interface StoredEventColumns {
  readonly type: string
  readonly seq: number
  readonly time: number
  /** The payload as stored text, parsed here so a bad payload throws here. */
  readonly data: string
  /** JSON-encoded `number[]`, or null. */
  readonly sourceEventSeqs: string | null
  /** JSON-encoded `SurfaceOp`, or null. */
  readonly surfaceOp: string | null
  /** Whether the envelope carried `ignorable: true`. */
  readonly ignorable: boolean
}

/**
 * Rebuild a {@link SessionEvent} from decoded stored columns.
 * @param columns - the row's values; `data` and the surface columns hold JSON text.
 * @returns the reconstructed event.
 * @throws when a JSON column does not parse, which {@link scanStoredEvents}
 *   reads as a hole rather than as corruption when it sits in a tail.
 */
export function sessionEventFrom(columns: StoredEventColumns): SessionEvent {
  // Surface-metadata fields are conditional on the event type in the type
  // system; spread them so each variant gets only the fields it declares.
  const surfaceFields = {
    ...columns.sourceEventSeqs !== null
      ? { sourceEventSeqs: JSON.parse(columns.sourceEventSeqs) as number[] }
      : {},
    ...columns.surfaceOp !== null ? { surfaceOp: JSON.parse(columns.surfaceOp) as SurfaceOp } : {},
  }
  return {
    type: columns.type as SessionEvent['type'],
    seq: columns.seq,
    time: columns.time,
    data: JSON.parse(columns.data) as SessionEvent['data'],
    ...surfaceFields,
    ...columns.ignorable ? { ignorable: true as const } : {},
  } as SessionEvent
}

/**
 * Find the preserved prefix of ordered event rows. Fully written rows in an
 * interrupted final turn remain in the prefix. The first undecodable row or seq
 * gap after the last `turn/end` marks a tolerated torn tail; the same hole in
 * the committed region rejects.
 *
 * @param rows - one session's event rows, ordered by seq ascending.
 * @param decode - the backend's row-to-event decoder; a throw is a hole.
 * @param base - the seq the first row is expected to carry; `0` for a whole
 *   log, the requested `fromSeq` for a suffix read.
 * @returns the preserved event prefix, plus `tornFrom` — the seq a physical
 *   delete would start at — when a torn tail exists.
 */
export function scanStoredEvents<Row extends StoredEventRow>(
  rows: readonly Row[],
  decode: (row: Row) => SessionEvent,
  base = 0,
): { preserved: SessionEvent[]; tornFrom?: number } {
  // Pass 1: decode each row; a row whose payload does not parse is a hole.
  // (The seq/type COLUMNS are always present even when the payload is corrupt.)
  interface Parsed { ok: boolean; event?: SessionEvent }
  const parsed: Parsed[] = rows.map((row) => {
    try {
      return { ok: true, event: decode(row) }
    } catch {
      return { ok: false }
    }
  })

  // The last index that is a valid `turn/end` — holes through a closed turn
  // are always committed corruption.
  let lastTurnEnd = -1
  for (let i = parsed.length - 1; i >= 0; i--) {
    if (parsed[i]?.ok && rows[i]?.type === 'turn/end') { lastTurnEnd = i; break }
  }

  // Preserve the contiguous prefix, including a complete interrupted turn;
  // holes through the last committed boundary throw, while later holes stop.
  const preserved: SessionEvent[] = []
  for (let i = 0; i < rows.length; i++) {
    const p = parsed[i]
    if (!p?.ok || p.event === undefined) {
      if (i <= lastTurnEnd) throw new Error(`corrupt session log: unparsable committed event at seq ${rows[i]?.seq}`)
      break // torn tail fragment after the last turn/end — stop, tolerate
    }
    if (p.event.seq !== base + i) {
      if (i <= lastTurnEnd) throw new Error(`corrupt session log: seq gap in committed region (expected ${base + i}, got ${p.event.seq})`)
      break // gap after the last turn/end — torn tail, stop
    }
    preserved.push(p.event)
  }

  // Any rows past the preserved prefix are a never-committed torn tail; their
  // first seq is the deletion point for load's physical repair.
  return preserved.length < rows.length ? { preserved, tornFrom: base + preserved.length } : { preserved }
}
