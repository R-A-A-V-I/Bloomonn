import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { actorSchema, getTenantContext } from '@bloomonn/tenant-context';

/**
 * Kafka event envelope (Architecture.md, "Data and contracts").
 *
 * - Event type: `<domain>.<entity>.<past_tense_verb>`, for example `tenancy.tenant.activated`.
 * - Topic: `<domain>.<entity>.v<schemaVersion>`, keyed by tenant ID so each tenant's events stay ordered.
 * - Payloads carry references (IDs) rather than personal data wherever a reference is enough.
 * - Consumers are idempotent on `eventId` and must re-validate the envelope.
 */
const EVENT_TYPE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export const eventEnvelopeSchema = z.object({
  eventId: z.uuid(),
  eventType: z.string().regex(EVENT_TYPE, 'eventType must be <domain>.<entity>.<verb>'),
  schemaVersion: z.number().int().min(1),
  tenantId: z.uuid(),
  cellId: z.string().min(1),
  actor: actorSchema,
  correlationId: z.string().min(8).max(128),
  /** The event or request that caused this one, when there is one. */
  causationId: z.string().min(1).max(128).optional(),
  occurredAt: z.iso.datetime({ offset: false }),
  payload: z.record(z.string(), z.unknown()),
});

export type EventEnvelope<P extends Record<string, unknown> = Record<string, unknown>> = Omit<
  z.infer<typeof eventEnvelopeSchema>,
  'payload'
> & { payload: P };

export interface NewEvent<P extends Record<string, unknown>> {
  eventType: string;
  schemaVersion: number;
  payload: P;
  causationId?: string;
}

/** Builds an envelope from the current tenant context. Throws outside a tenant context. */
export function createEvent<P extends Record<string, unknown>>(
  event: NewEvent<P>,
): EventEnvelope<P> {
  const context = getTenantContext();
  const envelope = {
    eventId: randomUUID(),
    eventType: event.eventType,
    schemaVersion: event.schemaVersion,
    tenantId: context.tenantId,
    cellId: context.cellId,
    actor: { ...context.actor },
    correlationId: context.correlationId,
    ...(event.causationId === undefined ? {} : { causationId: event.causationId }),
    occurredAt: new Date().toISOString(),
    payload: event.payload,
  };
  eventEnvelopeSchema.parse(envelope);
  return envelope;
}

/** Validates an incoming message. Consumers must call this before trusting any field. */
export function parseEventEnvelope(input: unknown): EventEnvelope {
  return eventEnvelopeSchema.parse(input);
}

/** Topic for an event type and schema version: `tenancy.tenant.activated` v1 → `tenancy.tenant.v1`. */
export function topicFor(eventType: string, schemaVersion: number): string {
  if (!EVENT_TYPE.test(eventType)) {
    throw new Error(`Invalid event type: ${eventType}`);
  }
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error(`Invalid schema version: ${schemaVersion}`);
  }
  const [domain, entity] = eventType.split('.');
  return `${domain}.${entity}.v${schemaVersion}`;
}

/** Dead-letter topic for a consumer group on a topic. */
export function deadLetterTopicFor(topic: string, consumerGroup: string): string {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(consumerGroup)) {
    throw new Error(`Invalid consumer group: ${consumerGroup}`);
  }
  return `${topic}.dlq.${consumerGroup}`;
}
