import { topicFor } from './events.js';

/**
 * Every event topic, by producer. A new event type is added here in the same change that first
 * publishes it, so topics are created before use (auto-creation is off) and the audit service
 * subscribes to it.
 */
export const EVENT_TOPICS = {
  identity: [
    topicFor('identity.tenant_access.bootstrapped', 1),
    topicFor('identity.invitation.created', 1),
    topicFor('identity.membership.created', 1),
  ],
  tenancy: [
    topicFor('tenancy.tenant.reserved', 1),
    topicFor('tenancy.entitlement.overridden', 1),
    topicFor('billing.account.updated', 1),
    topicFor('billing.subscription.created', 1),
    topicFor('billing.invoice.issued', 1),
    topicFor('billing.payment.recorded', 1),
  ],
  documents: [topicFor('documents.document.upload_started', 1)],
} as const;

export const ALL_EVENT_TOPICS: readonly string[] = Object.values(EVENT_TOPICS).flat();
