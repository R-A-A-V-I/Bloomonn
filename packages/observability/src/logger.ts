import { pino, type DestinationStream, type Logger } from 'pino';
import { findTenantContext } from '@bloomonn/tenant-context';
import { redact } from './redact.js';

export interface LoggerOptions {
  service: string;
  level?: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  /** For tests. Defaults to stdout. */
  destination?: DestinationStream;
}

/**
 * JSON logger for every service. Each line carries service, tenant, cell and correlation ID from the
 * current tenant context, and every logged object passes through `redact` first.
 * The actor ID is not logged; audit events record who did what.
 */
export function createLogger(options: LoggerOptions): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      base: { service: options.service },
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: 'message',
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => redact(object) as Record<string, unknown>,
      },
      mixin() {
        const context = findTenantContext();
        return context
          ? {
              tenantId: context.tenantId,
              cellId: context.cellId,
              correlationId: context.correlationId,
            }
          : {};
      },
    },
    options.destination,
  );
}

export type { Logger };
