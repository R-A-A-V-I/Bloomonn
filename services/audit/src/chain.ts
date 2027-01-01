import { createHash } from 'node:crypto';

/** The first entry of every tenant's chain links to 32 zero bytes. */
export const GENESIS_HASH: Buffer = Buffer.alloc(32);

/** The fields of an audit entry that its hash covers. */
export interface ChainedEntry {
  seq: number;
  eventId: string;
  eventType: string;
  schemaVersion: number;
  occurredAt: string;
  actorType: string;
  actorId: string;
  correlationId: string;
  causationId: string | null;
  payload: unknown;
}

/**
 * JSON with object keys sorted at every level, so the same value always produces the same bytes,
 * including after a round trip through jsonb (which reorders keys).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new TypeError('value is not JSON');
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

/** Times are hashed in one fixed form (millisecond ISO, UTC) so storage cannot change them. */
export function normaliseTimestamp(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('invalid timestamp');
  return date.toISOString();
}

export function entryHash(prevHash: Buffer, entry: ChainedEntry): Buffer {
  if (prevHash.length !== 32) throw new Error('previous hash must be 32 bytes');
  return createHash('sha256')
    .update(prevHash)
    .update(canonicalJson({ ...entry, occurredAt: normaliseTimestamp(entry.occurredAt) }))
    .digest();
}

export interface VerifyResult {
  valid: boolean;
  checked: number;
  firstInvalidSeq: number;
}

/**
 * Checks entries in ascending order: numbering has no gaps, each links to the previous hash and
 * each hash matches its contents. Pass `state` to continue across batches.
 */
export function verifyEntries(
  entries: Iterable<ChainedEntry & { prevHash: Buffer; hash: Buffer }>,
  state: { lastSeq: number; lastHash: Buffer } = { lastSeq: 0, lastHash: GENESIS_HASH },
): VerifyResult & { lastSeq: number; lastHash: Buffer } {
  let { lastSeq, lastHash } = state;
  let checked = 0;
  for (const entry of entries) {
    checked += 1;
    const { prevHash, hash, ...fields } = entry;
    if (
      fields.seq !== lastSeq + 1 ||
      !prevHash.equals(lastHash) ||
      !entryHash(prevHash, fields).equals(hash)
    ) {
      return { valid: false, checked, firstInvalidSeq: fields.seq, lastSeq, lastHash };
    }
    lastSeq = fields.seq;
    lastHash = hash;
  }
  return { valid: true, checked, firstInvalidSeq: 0, lastSeq, lastHash };
}
