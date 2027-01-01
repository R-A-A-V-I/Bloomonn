import {
  AppError,
  normalisePageSize,
  PageCursorCodec,
  topicFor,
  type EventEnvelope,
} from '@bloomonn/contracts';
import type { Database, QueryExecutor } from '@bloomonn/db';
import { redact, type Logger } from '@bloomonn/observability';
import { auditLog, type AuditRow } from './audit.repository.js';
import {
  entryHash,
  GENESIS_HASH,
  normaliseTimestamp,
  verifyEntries,
  type ChainedEntry,
} from './chain.js';

const LIST_NAME = 'audit.events';
const PREFIX = /^[a-z0-9_.]{1,100}$/;
const VERIFY_BATCH = 1000;

function chained(row: AuditRow): ChainedEntry & { prevHash: Buffer; hash: Buffer } {
  return {
    seq: row.seq,
    eventId: row.event_id,
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    occurredAt: normaliseTimestamp(row.occurred_at),
    actorType: row.actor_type,
    actorId: row.actor_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    payload: row.payload,
    prevHash: row.prev_hash,
    hash: row.hash,
  };
}

export class AuditService {
  private readonly cursors: PageCursorCodec;

  constructor(
    private readonly db: Database,
    cursorSecret: Buffer,
    private readonly logger: Logger,
  ) {
    this.cursors = new PageCursorCodec(cursorSecret);
  }

  /**
   * Appends one event to its tenant's chain. Runs inside the idempotent consumer's tenant
   * transaction, so a redelivered event is skipped before it gets here and a failure rolls back the
   * whole entry.
   */
  async record(event: EventEnvelope, tx: QueryExecutor): Promise<void> {
    const head = await auditLog.lockHead(tx, GENESIS_HASH);
    // Already recorded, for example by an earlier consumer group or after an offset reset. Checked
    // under the head lock, so two consumers cannot both append it.
    if (await auditLog.contains(tx, event.eventId)) return;
    const fields: ChainedEntry = {
      seq: head.lastSeq + 1,
      eventId: event.eventId,
      eventType: event.eventType,
      schemaVersion: event.schemaVersion,
      occurredAt: normaliseTimestamp(event.occurredAt),
      actorType: event.actor.type,
      actorId: event.actor.id,
      correlationId: event.correlationId,
      causationId: event.causationId ?? null,
      // Defence in depth: producers send IDs, but anything that looks like a secret is masked.
      payload: redact(event.payload),
    };
    const hash = entryHash(head.lastHash, fields);
    await auditLog.append(tx, {
      ...fields,
      sourceTopic: topicFor(event.eventType, event.schemaVersion),
      prevHash: head.lastHash,
      hash,
    });
    this.logger.debug({ eventId: event.eventId, seq: fields.seq }, 'audit event recorded');
  }

  async list(input: {
    pageSize: number | undefined;
    pageToken: string;
    eventTypePrefix: string;
    actorId: string;
  }): Promise<{ rows: AuditRow[]; nextPageToken: string }> {
    const limit = normalisePageSize(input.pageSize);
    if (input.eventTypePrefix && !PREFIX.test(input.eventTypePrefix)) {
      throw new AppError('INVALID_ARGUMENT', 'event_type_prefix is not valid', {
        fieldViolations: [
          {
            field: 'event_type_prefix',
            reason: 'invalid',
            description: 'Use lowercase letters, digits, "_" and ".".',
          },
        ],
      });
    }
    if (input.actorId.length > 200) {
      throw new AppError('INVALID_ARGUMENT', 'actor_id is too long', {
        fieldViolations: [
          { field: 'actor_id', reason: 'invalid', description: 'At most 200 characters.' },
        ],
      });
    }
    const filter = { eventTypePrefix: input.eventTypePrefix, actorId: input.actorId };
    let beforeSeq: number | undefined;
    if (input.pageToken) {
      const position = this.cursors.decode(LIST_NAME, input.pageToken);
      // The cursor also pins the filters, so it cannot be replayed against a different query.
      if (
        position['p'] !== filter.eventTypePrefix ||
        position['a'] !== filter.actorId ||
        typeof position['s'] !== 'number'
      ) {
        throw new AppError('INVALID_ARGUMENT', 'page_token is not valid for this list', {
          fieldViolations: [
            { field: 'page_token', reason: 'invalid', description: 'Use a token from this list.' },
          ],
        });
      }
      beforeSeq = position['s'];
    }
    const rows = await this.db.withTenantTransaction((tx) =>
      auditLog.list(tx, {
        ...filter,
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
        limit: limit + 1,
      }),
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextPageToken =
      rows.length > limit && last
        ? this.cursors.encode(LIST_NAME, {
            s: last.seq,
            p: filter.eventTypePrefix,
            a: filter.actorId,
          })
        : '';
    return { rows: page, nextPageToken };
  }

  /** Re-computes the tenant's whole chain and checks it ends at the recorded head. */
  async verify(): Promise<{ valid: boolean; checked: number; firstInvalidSeq: number }> {
    return this.db.withTenantTransaction(async (tx) => {
      const head = await auditLog.head(tx);
      let state: { lastSeq: number; lastHash: Buffer } = { lastSeq: 0, lastHash: GENESIS_HASH };
      let checked = 0;
      for (;;) {
        const batch = await auditLog.range(tx, state.lastSeq, VERIFY_BATCH);
        if (batch.length === 0) break;
        const result = verifyEntries(batch.map(chained), state);
        checked += result.checked;
        if (!result.valid)
          return { valid: false, checked, firstInvalidSeq: result.firstInvalidSeq };
        state = { lastSeq: result.lastSeq, lastHash: result.lastHash };
        if (batch.length < VERIFY_BATCH) break;
      }
      // Entries removed from the end leave the head ahead of the last entry.
      const headSeq = head?.lastSeq ?? 0;
      const headHash = head?.lastHash ?? GENESIS_HASH;
      if (headSeq !== state.lastSeq || !headHash.equals(state.lastHash)) {
        return { valid: false, checked, firstInvalidSeq: state.lastSeq + 1 };
      }
      return { valid: true, checked, firstInvalidSeq: 0 };
    });
  }
}
