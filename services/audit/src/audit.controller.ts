import { Controller, Inject } from '@nestjs/common';
import {
  AuditServiceControllerMethods,
  type AuditEvent,
  type AuditServiceController,
  type ListAuditEventsRequest,
  type ListAuditEventsResponse,
  type VerifyAuditChainResponse,
} from '@bloomonn/contracts/gen/platform/audit/v1/audit';
import type { AuditRow } from './audit.repository.js';
import { AuditService } from './audit.service.js';

function toMessage(row: AuditRow): AuditEvent {
  return {
    seq: String(row.seq),
    eventId: row.event_id,
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    occurredAt: row.occurred_at.toISOString(),
    recordedAt: row.recorded_at.toISOString(),
    actorType: row.actor_type,
    actorId: row.actor_id,
    correlationId: row.correlation_id,
    payloadJson: JSON.stringify(row.payload),
    hash: row.hash.toString('hex'),
  };
}

/**
 * Read-only API; every handler needs tenant context. The gateway admits only callers holding
 * audit:read, and RLS keeps every query inside the caller's tenant.
 */
@Controller()
@AuditServiceControllerMethods()
export class AuditController implements AuditServiceController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  async listAuditEvents(request: ListAuditEventsRequest): Promise<ListAuditEventsResponse> {
    const result = await this.audit.list({
      pageSize: request.pageSize,
      pageToken: request.pageToken,
      eventTypePrefix: request.eventTypePrefix,
      actorId: request.actorId,
    });
    return { events: result.rows.map(toMessage), nextPageToken: result.nextPageToken };
  }

  async verifyAuditChain(): Promise<VerifyAuditChainResponse> {
    const result = await this.audit.verify();
    return {
      valid: result.valid,
      checkedCount: String(result.checked),
      firstInvalidSeq: String(result.firstInvalidSeq),
    };
  }
}
