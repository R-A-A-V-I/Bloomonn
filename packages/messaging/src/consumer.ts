import {
  AppError,
  deadLetterTopicFor,
  parseEventEnvelope,
  type EventEnvelope,
} from '@bloomonn/contracts';
import { CellMismatchError, sql, type Database, type QueryExecutor } from '@bloomonn/db';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import type { MessageProducer } from './outbox.js';

export interface IncomingMessage {
  topic: string;
  value: string;
  headers?: Record<string, string>;
}

export type EventHandler = (event: EventEnvelope, tx: QueryExecutor) => Promise<void>;

export type HandleOutcome = 'processed' | 'duplicate' | 'dead_lettered';

export interface ConsumerOptions {
  consumerGroup: string;
  /** Attempts before the message goes to the dead-letter topic. Default 5. */
  maxAttempts?: number;
  backoffMs?: number;
  onDeadLetter?: (message: IncomingMessage, error: unknown) => void;
}

/**
 * Failures that retrying cannot fix: the event is for a tenant in another cell, or the handler
 * rejected it as invalid. These go to the dead-letter topic at once instead of holding up the
 * partition through every retry.
 */
const PERMANENT_CODES: ReadonlySet<string> = new Set([
  'INVALID_ARGUMENT',
  'FAILED_PRECONDITION',
  'PERMISSION_DENIED',
  'NOT_FOUND',
]);

export function isPermanentFailure(error: unknown): boolean {
  if (error instanceof CellMismatchError) return true;
  return error instanceof AppError && PERMANENT_CODES.has(error.code);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Processes each event exactly once per consumer group, even when Kafka redelivers it.
 *
 * The handler runs in the event's tenant context, in the same database transaction that records the
 * event ID in `processed_events`. If the handler fails, nothing is recorded and the whole
 * transaction rolls back; after `maxAttempts` the raw message goes to the dead-letter topic.
 * Messages that fail validation, and failures retrying cannot fix (isPermanentFailure), go straight
 * to the dead-letter topic.
 */
export class IdempotentConsumer {
  private readonly maxAttempts: number;
  private readonly backoffMs: number;

  constructor(
    private readonly database: Database,
    private readonly deadLetters: MessageProducer,
    private readonly handler: EventHandler,
    private readonly options: ConsumerOptions,
  ) {
    deadLetterTopicFor('validate.group.v1', options.consumerGroup);
    this.maxAttempts = options.maxAttempts ?? 5;
    this.backoffMs = options.backoffMs ?? 200;
  }

  async handle(message: IncomingMessage): Promise<HandleOutcome> {
    let event: EventEnvelope;
    try {
      event = parseEventEnvelope(JSON.parse(message.value));
    } catch (error) {
      await this.deadLetter(message, error);
      return 'dead_lettered';
    }

    for (let attempt = 1; ; attempt += 1) {
      try {
        return await runWithTenantContext(
          {
            tenantId: event.tenantId,
            cellId: event.cellId,
            actor: event.actor,
            correlationId: event.correlationId,
          },
          () =>
            this.database.withTenantTransaction(async (tx) => {
              const inserted = await tx.execute(sql`
                INSERT INTO processed_events (tenant_id, consumer_group, event_id)
                VALUES (${event.tenantId}, ${this.options.consumerGroup}, ${event.eventId})
                ON CONFLICT DO NOTHING`);
              if (inserted === 0) return 'duplicate' as const;
              await this.handler(event, tx);
              return 'processed' as const;
            }),
        );
      } catch (error) {
        if (attempt >= this.maxAttempts || isPermanentFailure(error)) {
          await this.deadLetter(message, error);
          return 'dead_lettered';
        }
        await sleep(Math.min(this.backoffMs * 2 ** (attempt - 1), 10_000));
      }
    }
  }

  private async deadLetter(message: IncomingMessage, error: unknown): Promise<void> {
    await this.deadLetters.send({
      topic: deadLetterTopicFor(message.topic, this.options.consumerGroup),
      key: message.headers?.['tenant-id'] ?? 'unknown',
      value: message.value,
      headers: {
        ...(message.headers ?? {}),
        'dlq-reason': error instanceof Error ? error.message.slice(0, 500) : 'unknown error',
        'dlq-consumer-group': this.options.consumerGroup,
      },
    });
    this.options.onDeadLetter?.(message, error);
  }
}
