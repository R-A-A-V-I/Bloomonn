import { readFileSync } from 'node:fs';

export { IdempotentConsumer, isPermanentFailure } from './consumer.js';
export type { ConsumerOptions, EventHandler, HandleOutcome, IncomingMessage } from './consumer.js';
export { KafkaConsumer, KafkaProducer } from './kafka.js';
export type { KafkaOptions } from './kafka.js';
export { addToOutbox, OutboxRelay } from './outbox.js';
export type { MessageProducer, OutgoingMessage, RelayOptions, RelayResult } from './outbox.js';
export { startOutboxPublisher } from './publisher.js';
export type { OutboxPublisherOptions } from './publisher.js';
export { startRelayLoop } from './relay-loop.js';
export type { RelayLoopOptions } from './relay-loop.js';
export { ensureTopics } from './topics.js';
export type { TopicOptions } from './topics.js';

/** SQL that creates the outbox and de-duplication tables. Copy into a service migration. */
export const outboxMigration = {
  up: readFileSync(new URL('../sql/outbox.up.sql', import.meta.url), 'utf8'),
  down: readFileSync(new URL('../sql/outbox.down.sql', import.meta.url), 'utf8'),
};
