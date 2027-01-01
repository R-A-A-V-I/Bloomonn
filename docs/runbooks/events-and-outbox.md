# Runbook: events, outbox and consumers

Services publish Kafka events through a transactional outbox (`@bloomonn/messaging`) and consume them
with an idempotent consumer. This keeps events and database changes consistent without distributed
transactions (Architecture.md).

## Publishing

1. Include `outboxMigration.up` from `@bloomonn/messaging` in the service's migrations.
2. In the same tenant transaction as the business change:

   ```ts
   await db.withTenantTransaction(async (tx) => {
     await tx.execute(sql`UPDATE ...`);
     await addToOutbox(
       tx,
       createEvent({
         eventType: 'people.employee.transferred',
         schemaVersion: 1,
         payload: { employeeId },
       }),
     );
   });
   ```

3. Run `OutboxRelay.runOnce()` on a short interval (for example every 500 ms) in each service.
   Several replicas are safe: rows are claimed with `FOR UPDATE SKIP LOCKED`.

Topics are `<domain>.<entity>.v<schemaVersion>`, keyed by tenant ID so each tenant's events stay
ordered. Kafka auto-creation is off; create topics in the service's deployment step.

Payloads carry IDs, not personal data, wherever an ID is enough.

## Consuming

`IdempotentConsumer` records each event ID per consumer group in `processed_events`, in the same
transaction as the handler, inside the event's tenant context. A redelivered event is skipped.
A failing handler is retried with backoff; after the last attempt the original message goes to
`<topic>.dlq.<consumer-group>` with the reason in the `dlq-reason` header.

## When things go wrong

| Symptom                          | Check                                                                                                                                        | Action                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Events not arriving              | `SET app.outbox_relay = 'on'; SELECT count(*) FROM outbox_events WHERE published_at IS NULL` (RLS hides rows otherwise, even from the owner) | Check broker health and relay logs                                                           |
| Outbox rows with `failed_at` set | `last_error` column                                                                                                                          | Fix the cause, then clear `failed_at` and reset `attempts` to republish                      |
| Messages in a DLQ topic          | `dlq-reason` header                                                                                                                          | Fix the handler, then replay the DLQ topic into the main topic; processed events are skipped |

The relay reads across tenants only on the outbox table, and only in transactions that set
`app.outbox_relay`. Business code never sets it.

A consumer sends failures that retrying cannot fix (an event for another cell, or one the handler
rejects as invalid, not found or not allowed) to the dead-letter topic at once, so one bad event
does not hold up its partition. Everything else is retried with backoff first.
