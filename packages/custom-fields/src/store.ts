import { z } from 'zod';
import { AppError } from '@bloomonn/contracts';
import { sql, type QueryExecutor } from '@bloomonn/db';
import { getTenantContext } from '@bloomonn/tenant-context';
import { buildValuesSchema, fieldDefinitionSchema, type FieldDefinition } from './definitions.js';

const definitionRow = z.object({ definition: z.unknown(), version: z.number().int() });
const valuesRow = z.object({
  field_values: z.record(z.string(), z.unknown()),
  version: z.number().int(),
});
const historyRow = z.object({
  version: z.number().int(),
  field_values: z.record(z.string(), z.unknown()),
  changed_by: z.string(),
  changed_at: z.date(),
});

export interface StoredValues {
  values: Record<string, unknown>;
  /** 0 when nothing has been saved yet. Pass back as `expectedVersion` when saving. */
  version: number;
}

export interface HistoryEntry {
  version: number;
  values: Record<string, unknown>;
  changedBy: string;
  changedAt: Date;
}

/**
 * Reads and writes custom field definitions and values. Every method takes the caller's tenant
 * transaction, so RLS applies and writes join the caller's business change.
 */
export const customFields = {
  /** Creates or updates a field definition. Changing a field's type is refused. */
  async define(tx: QueryExecutor, input: unknown): Promise<FieldDefinition> {
    const definition = fieldDefinitionSchema.parse(input);
    const { tenantId } = getTenantContext();
    const existing = await tx.maybeOne(
      definitionRow,
      sql`SELECT definition, version FROM custom_field_definitions
           WHERE tenant_id = ${tenantId} AND entity_type = ${definition.entityType} AND field_key = ${definition.key}
           FOR UPDATE`,
    );
    if (existing) {
      const previous = fieldDefinitionSchema.parse(existing.definition);
      if (previous.type !== definition.type) {
        throw new AppError(
          'FAILED_PRECONDITION',
          'A field type cannot change. Archive it and add a new field.',
        );
      }
      await tx.execute(sql`
        UPDATE custom_field_definitions
           SET definition = ${JSON.stringify(definition)}::jsonb, version = version + 1,
               archived_at = NULL, updated_at = now()
         WHERE tenant_id = ${tenantId} AND entity_type = ${definition.entityType} AND field_key = ${definition.key}`);
    } else {
      await tx.execute(sql`
        INSERT INTO custom_field_definitions (tenant_id, entity_type, field_key, definition)
        VALUES (${tenantId}, ${definition.entityType}, ${definition.key}, ${JSON.stringify(definition)}::jsonb)`);
    }
    return definition;
  },

  /** Archives a field. Stored values and history are kept; the field no longer accepts writes. */
  async archive(tx: QueryExecutor, entityType: string, key: string): Promise<void> {
    const { tenantId } = getTenantContext();
    const changed = await tx.execute(sql`
      UPDATE custom_field_definitions SET archived_at = now(), updated_at = now()
       WHERE tenant_id = ${tenantId} AND entity_type = ${entityType} AND field_key = ${key} AND archived_at IS NULL`);
    if (changed === 0) throw new AppError('NOT_FOUND', 'Custom field not found');
  },

  /** Active definitions for an entity type, in key order. */
  async list(tx: QueryExecutor, entityType: string): Promise<FieldDefinition[]> {
    const { tenantId } = getTenantContext();
    const rows = await tx.many(
      definitionRow,
      sql`SELECT definition, version FROM custom_field_definitions
           WHERE tenant_id = ${tenantId} AND entity_type = ${entityType} AND archived_at IS NULL
           ORDER BY field_key`,
    );
    return rows.map((row) => fieldDefinitionSchema.parse(row.definition));
  },

  async get(tx: QueryExecutor, entityType: string, entityId: string): Promise<StoredValues> {
    const { tenantId } = getTenantContext();
    const row = await tx.maybeOne(
      valuesRow,
      sql`SELECT field_values, version FROM custom_field_values
           WHERE tenant_id = ${tenantId} AND entity_type = ${entityType} AND entity_id = ${entityId}`,
    );
    return row ? { values: row.field_values, version: row.version } : { values: {}, version: 0 };
  },

  /**
   * Applies a patch: keys with a value are set, keys with `null` are removed. The result is
   * validated against the active definitions, saved, and appended to history. `expectedVersion`
   * gives optimistic concurrency: a stale version fails with CONFLICT.
   */
  async save(
    tx: QueryExecutor,
    entityType: string,
    entityId: string,
    patch: Record<string, unknown>,
    expectedVersion: number,
  ): Promise<StoredValues> {
    const { tenantId, actor, correlationId } = getTenantContext();
    const current = await tx.maybeOne(
      valuesRow,
      sql`SELECT field_values, version FROM custom_field_values
           WHERE tenant_id = ${tenantId} AND entity_type = ${entityType} AND entity_id = ${entityId}
           FOR UPDATE`,
    );
    const currentVersion = current?.version ?? 0;
    if (currentVersion !== expectedVersion) {
      throw new AppError(
        'CONFLICT',
        'These fields were changed by someone else. Reload and try again.',
      );
    }
    const mergedMap = new Map(Object.entries(current?.field_values ?? {}));
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) mergedMap.delete(key);
      else mergedMap.set(key, value);
    }
    const definitions = await this.list(tx, entityType);
    const activeKeys = new Set(definitions.map((definition) => definition.key));
    // Values of archived fields stay as they were but cannot be changed.
    const archived: Record<string, unknown> = {};
    const active: Record<string, unknown> = {};
    for (const [key, value] of mergedMap) {
      if (activeKeys.has(key)) {
        active[key] = value;
      } else {
        if (key in patch) {
          throw new AppError('INVALID_ARGUMENT', 'Unknown or archived custom field', {
            fieldViolations: [
              {
                field: key,
                reason: 'unknown_field',
                description: 'This field does not accept values.',
              },
            ],
          });
        }
        archived[key] = value;
      }
    }
    const parsed = buildValuesSchema(definitions).safeParse(active);
    if (!parsed.success) {
      throw new AppError('INVALID_ARGUMENT', 'Some custom fields are not valid', {
        fieldViolations: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.') || '(root)',
          reason: issue.code,
          description: issue.message,
        })),
      });
    }
    const values = { ...archived, ...parsed.data };
    const version = currentVersion + 1;
    const changedBy = `${actor.type}:${actor.id}`;
    const json = JSON.stringify(values);
    if (current) {
      await tx.execute(sql`
        UPDATE custom_field_values
           SET field_values = ${json}::jsonb, version = ${version}, updated_at = now(), updated_by = ${changedBy}
         WHERE tenant_id = ${tenantId} AND entity_type = ${entityType} AND entity_id = ${entityId}`);
    } else {
      await tx.execute(sql`
        INSERT INTO custom_field_values (tenant_id, entity_type, entity_id, field_values, version, updated_by)
        VALUES (${tenantId}, ${entityType}, ${entityId}, ${json}::jsonb, ${version}, ${changedBy})`);
    }
    await tx.execute(sql`
      INSERT INTO custom_field_value_history
        (tenant_id, entity_type, entity_id, version, field_values, changed_by, correlation_id)
      VALUES (${tenantId}, ${entityType}, ${entityId}, ${version}, ${json}::jsonb, ${changedBy}, ${correlationId})`);
    return { values, version };
  },

  /** Every saved version, newest first. */
  async history(tx: QueryExecutor, entityType: string, entityId: string): Promise<HistoryEntry[]> {
    const { tenantId } = getTenantContext();
    const rows = await tx.many(
      historyRow,
      sql`SELECT version, field_values, changed_by, changed_at FROM custom_field_value_history
           WHERE tenant_id = ${tenantId} AND entity_type = ${entityType} AND entity_id = ${entityId}
           ORDER BY version DESC`,
    );
    return rows.map((row) => ({
      version: row.version,
      values: row.field_values,
      changedBy: row.changed_by,
      changedAt: row.changed_at,
    }));
  },
};

/** Removes sensitive fields unless the reader may see them. */
export function hideSensitiveFields(
  definitions: readonly FieldDefinition[],
  values: Record<string, unknown>,
  canReadSensitive: boolean,
): Record<string, unknown> {
  if (canReadSensitive) return { ...values };
  const hidden = new Set(
    definitions.filter((definition) => definition.sensitive).map((definition) => definition.key),
  );
  return Object.fromEntries(Object.entries(values).filter(([key]) => !hidden.has(key)));
}
