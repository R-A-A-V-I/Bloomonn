export { AppError, errorCatalogue, GrpcStatus, toAppError, toProblemDetails } from './errors.js';
export type { ErrorCode, FieldViolation, ProblemDetails } from './errors.js';
export {
  createEvent,
  deadLetterTopicFor,
  eventEnvelopeSchema,
  parseEventEnvelope,
  topicFor,
} from './events.js';
export type { EventEnvelope, NewEvent } from './events.js';
export { CORRELATION_HEADER, MetadataKeys, TENANT_HEADER } from './metadata.js';
export {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  normalisePageSize,
  PageCursorCodec,
} from './pagination.js';
export { DATA_REGIONS, isDataRegion } from './regions.js';
export type { DataRegion } from './regions.js';
export { ALL_EVENT_TOPICS, EVENT_TOPICS } from './topics.js';
export {
  BILLING_CURRENCIES,
  ENTITLEMENT_KEYS,
  isBillingCurrency,
  isEntitlementKey,
  MODULE_ENTITLEMENTS,
} from './entitlements.js';
export type { BillingCurrency, EntitlementKey } from './entitlements.js';
export {
  OPERATOR_ROLE_PERMISSIONS,
  OPERATOR_ROLES,
  PLATFORM_PERMISSIONS,
} from './platform-permissions.js';
export type { OperatorRole, PlatformPermission } from './platform-permissions.js';
