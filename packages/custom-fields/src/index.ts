import { readFileSync } from 'node:fs';

export { buildValuesSchema, fieldDefinitionSchema, fieldTypes } from './definitions.js';
export type { FieldDefinition, FieldType } from './definitions.js';
export { customFields, hideSensitiveFields } from './store.js';
export type { HistoryEntry, StoredValues } from './store.js';

/** SQL that creates the custom field tables. Copy into a service migration. */
export const customFieldsMigration = {
  up: readFileSync(new URL('../sql/custom-fields.up.sql', import.meta.url), 'utf8'),
  down: readFileSync(new URL('../sql/custom-fields.down.sql', import.meta.url), 'utf8'),
};
