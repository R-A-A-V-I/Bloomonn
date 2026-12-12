import { z } from 'zod';

export const fieldTypes = [
  'text',
  'long_text',
  'integer',
  'decimal',
  'date',
  'boolean',
  'select',
  'multi_select',
  'email',
  'url',
  'phone',
] as const;
export type FieldType = (typeof fieldTypes)[number];

const KEY = /^[a-z][a-z0-9_]{0,62}$/;

/** Labels per locale. English is required as the fallback. */
const labels = z.object({ en: z.string().min(1).max(200) }).catchall(z.string().min(1).max(200));

export const fieldDefinitionSchema = z
  .object({
    key: z.string().regex(KEY, 'key must be lowercase snake_case'),
    entityType: z.string().regex(KEY, 'entityType must be lowercase snake_case'),
    type: z.enum(fieldTypes),
    label: labels,
    helpText: labels.optional(),
    required: z.boolean().default(false),
    /**
     * Sensitive fields (health, family, financial) are hidden unless the reader holds
     * `<entityType>:read_sensitive_fields`, and are redacted from logs.
     */
    sensitive: z.boolean().default(false),
    options: z
      .array(z.object({ value: z.string().regex(KEY), label: labels }))
      .max(500)
      .optional(),
    maxLength: z.number().int().min(1).max(10_000).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    /** Decimal places for `decimal` fields. Values are stored as strings to avoid float error. */
    scale: z.number().int().min(0).max(10).optional(),
  })
  .superRefine((definition, issues) => {
    const needsOptions = definition.type === 'select' || definition.type === 'multi_select';
    if (needsOptions && (!definition.options || definition.options.length === 0)) {
      issues.addIssue({ code: 'custom', path: ['options'], message: 'select fields need options' });
    }
    if (!needsOptions && definition.options) {
      issues.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'only select fields take options',
      });
    }
    if (definition.options) {
      const values = definition.options.map((option) => option.value);
      if (new Set(values).size !== values.length) {
        issues.addIssue({
          code: 'custom',
          path: ['options'],
          message: 'option values must be unique',
        });
      }
    }
    if (
      definition.min !== undefined &&
      definition.max !== undefined &&
      definition.min > definition.max
    ) {
      issues.addIssue({ code: 'custom', path: ['min'], message: 'min must not exceed max' });
    }
  });

export type FieldDefinition = z.infer<typeof fieldDefinitionSchema>;

function decimalPattern(scale: number): RegExp {
  return scale === 0 ? /^-?\d{1,18}$/ : new RegExp(`^-?\\d{1,18}(\\.\\d{1,${scale}})?$`);
}

function valueSchema(definition: FieldDefinition): z.ZodType {
  const maxLength = definition.maxLength ?? (definition.type === 'long_text' ? 10_000 : 500);
  switch (definition.type) {
    case 'text':
    case 'long_text':
      return z.string().trim().min(1).max(maxLength);
    case 'integer': {
      let schema = z.number().int().safe();
      if (definition.min !== undefined) schema = schema.min(definition.min);
      if (definition.max !== undefined) schema = schema.max(definition.max);
      return schema;
    }
    case 'decimal': {
      const base = z.string().regex(decimalPattern(definition.scale ?? 2), 'invalid decimal');
      return base.refine(
        (value) =>
          (definition.min === undefined || Number(value) >= definition.min) &&
          (definition.max === undefined || Number(value) <= definition.max),
        'out of range',
      );
    }
    case 'date':
      return z.iso.date();
    case 'boolean':
      return z.boolean();
    case 'select':
      return z.enum(
        (definition.options ?? []).map((option) => option.value) as [string, ...string[]],
      );
    case 'multi_select': {
      const allowed = z.enum(
        (definition.options ?? []).map((option) => option.value) as [string, ...string[]],
      );
      return z
        .array(allowed)
        .min(1)
        .refine((values) => new Set(values).size === values.length, 'duplicate values');
    }
    case 'email':
      return z.email().max(320);
    case 'url':
      return z.url({ protocol: /^https$/ }).max(2_000);
    case 'phone':
      return z
        .string()
        .regex(/^\+[1-9]\d{6,14}$/, 'phone must be in E.164 format, for example +919876543210');
  }
}

/**
 * Builds a strict schema for a complete set of values. Unknown keys are rejected; required fields
 * must be present; `null` is not stored (omit the key instead).
 */
export function buildValuesSchema(
  definitions: readonly FieldDefinition[],
): z.ZodType<Record<string, unknown>> {
  const shape: Record<string, z.ZodType> = {};
  for (const definition of definitions) {
    const schema = valueSchema(definition);
    shape[definition.key] = definition.required ? schema : schema.optional();
  }
  return z.strictObject(shape);
}
