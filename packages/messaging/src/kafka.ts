import { KafkaJS } from '@confluentinc/kafka-javascript';
import type { IncomingMessage } from './consumer.js';
import type { MessageProducer, OutgoingMessage } from './outbox.js';

export interface KafkaOptions {
  brokers: string[];
  clientId: string;
}

/** Idempotent Kafka producer (acks=all, no duplicates from producer retries). */
export class KafkaProducer implements MessageProducer {
  private readonly producer: KafkaJS.Producer;

  constructor(options: KafkaOptions) {
    const kafka = new KafkaJS.Kafka({
      kafkaJS: { brokers: options.brokers, clientId: options.clientId },
    });
    this.producer = kafka.producer({ kafkaJS: { idempotent: true, acks: -1 } });
  }

  async connect(): Promise<void> {
    await this.producer.connect();
  }

  async send(message: OutgoingMessage): Promise<void> {
    await this.producer.send({
      topic: message.topic,
      messages: [{ key: message.key, value: message.value, headers: message.headers }],
    });
  }

  async disconnect(): Promise<void> {
    await this.producer.disconnect();
  }
}

/**
 * Consumes topics and hands each message to `onMessage`. Offsets are committed only after
 * `onMessage` resolves, so a crash means redelivery (handled by IdempotentConsumer), never loss.
 */
export class KafkaConsumer {
  private readonly consumer: KafkaJS.Consumer;

  constructor(options: KafkaOptions & { groupId: string }) {
    const kafka = new KafkaJS.Kafka({
      kafkaJS: { brokers: options.brokers, clientId: options.clientId },
    });
    this.consumer = kafka.consumer({
      kafkaJS: { groupId: options.groupId, fromBeginning: true, autoCommit: false },
    });
  }

  async start(
    topics: string[],
    onMessage: (message: IncomingMessage) => Promise<void>,
  ): Promise<void> {
    await this.consumer.connect();
    await this.consumer.subscribe({ topics });
    await this.consumer.run({
      eachMessage: async ({ topic, partition, message }) => {
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(message.headers ?? {})) {
          if (value !== undefined)
            headers[key] = Array.isArray(value) ? String(value[0]) : String(value);
        }
        await onMessage({ topic, value: message.value?.toString('utf8') ?? '', headers });
        await this.consumer.commitOffsets([
          { topic, partition, offset: (BigInt(message.offset) + 1n).toString() },
        ]);
      },
    });
  }

  async stop(): Promise<void> {
    await this.consumer.disconnect();
  }
}
