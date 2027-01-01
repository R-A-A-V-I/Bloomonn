import type { Database } from '@bloomonn/db';
import { KafkaProducer } from './kafka.js';
import { OutboxRelay } from './outbox.js';
import { startRelayLoop } from './relay-loop.js';
import { ensureTopics } from './topics.js';

export interface OutboxPublisherOptions {
  database: Database;
  brokers: string[];
  clientId: string;
  replicationFactor: number;
  /** Topics this service publishes; created if missing. */
  topics: readonly string[];
  onError?: (error: unknown) => void;
  onFailedEvent?: (eventId: string, error: unknown) => void;
}

/**
 * Everything a producing service needs: its topics exist, an idempotent producer is connected and
 * the outbox relay runs until `stop()`.
 */
export async function startOutboxPublisher(options: OutboxPublisherOptions) {
  await ensureTopics(
    {
      brokers: options.brokers,
      clientId: `${options.clientId}-admin`,
      replicationFactor: options.replicationFactor,
    },
    options.topics,
  );
  const producer = new KafkaProducer({ brokers: options.brokers, clientId: options.clientId });
  await producer.connect();
  const relay = new OutboxRelay(options.database, producer, {
    ...(options.onFailedEvent ? { onFailure: options.onFailedEvent } : {}),
  });
  const loop = startRelayLoop(relay, { ...(options.onError ? { onError: options.onError } : {}) });
  return {
    async stop(): Promise<void> {
      await loop.stop();
      await producer.disconnect();
    },
  };
}
