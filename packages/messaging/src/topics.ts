import { KafkaJS } from '@confluentinc/kafka-javascript';

export interface TopicOptions {
  brokers: string[];
  clientId: string;
  /** Default 6: events are keyed by tenant, so partitions spread tenants across consumers. */
  partitions?: number;
  /** 1 locally, 3 in production. */
  replicationFactor: number;
}

/**
 * Creates topics that do not exist yet (broker auto-creation is off). Idempotent; existing topics
 * are left unchanged.
 */
export async function ensureTopics(
  options: TopicOptions,
  topics: readonly string[],
): Promise<void> {
  if (topics.length === 0) return;
  const admin = new KafkaJS.Kafka({
    kafkaJS: { brokers: options.brokers, clientId: options.clientId },
  }).admin();
  await admin.connect();
  try {
    const existing = new Set(await admin.listTopics());
    const missing = [...new Set(topics)].filter((topic) => !existing.has(topic));
    if (missing.length > 0) {
      await admin.createTopics({
        topics: missing.map((topic) => ({
          topic,
          numPartitions: options.partitions ?? 6,
          replicationFactor: options.replicationFactor,
        })),
      });
    }
  } finally {
    await admin.disconnect();
  }
}
