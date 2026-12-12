import { describe, expect, it } from 'vitest';
import { buildValuesSchema, fieldDefinitionSchema, hideSensitiveFields } from './index.js';

const define = (input: Record<string, unknown>) =>
  fieldDefinitionSchema.parse({ entityType: 'employee', label: { en: 'Label' }, ...input });

describe('field definitions', () => {
  it('requires options for select fields and only for them', () => {
    expect(() => define({ key: 'size', type: 'select' })).toThrow();
    expect(() =>
      define({ key: 'nick', type: 'text', options: [{ value: 'a', label: { en: 'A' } }] }),
    ).toThrow();
    expect(() =>
      define({
        key: 'size',
        type: 'select',
        options: [
          { value: 'm', label: { en: 'M' } },
          { value: 'm', label: { en: 'M again' } },
        ],
      }),
    ).toThrow(/unique/);
  });

  it('requires an English label and snake_case keys', () => {
    expect(() =>
      fieldDefinitionSchema.parse({
        key: 'x',
        entityType: 'employee',
        type: 'text',
        label: { hi: 'नाम' },
      }),
    ).toThrow();
    expect(() => define({ key: 'Shirt Size', type: 'text' })).toThrow();
  });
});

describe('value validation', () => {
  const definitions = [
    define({
      key: 'shirt_size',
      type: 'select',
      required: true,
      options: [
        { value: 's', label: { en: 'S' } },
        { value: 'm', label: { en: 'M' } },
      ],
    }),
    define({ key: 'allowance', type: 'decimal', scale: 2, min: 0 }),
    define({ key: 'joined_on', type: 'date' }),
    define({
      key: 'languages',
      type: 'multi_select',
      options: [
        { value: 'en', label: { en: 'English' } },
        { value: 'hi', label: { en: 'Hindi' } },
      ],
    }),
    define({ key: 'emergency_phone', type: 'phone', sensitive: true }),
    define({ key: 'portfolio', type: 'url' }),
  ];
  const schema = buildValuesSchema(definitions);

  it('accepts valid values', () => {
    expect(
      schema.parse({
        shirt_size: 'm',
        allowance: '1250.50',
        joined_on: '2026-04-01',
        languages: ['en', 'hi'],
        emergency_phone: '+919876543210',
        portfolio: 'https://example.com/me',
      }),
    ).toMatchObject({ shirt_size: 'm', allowance: '1250.50' });
  });

  it('rejects bad values, unknown keys and missing required fields', () => {
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ shirt_size: 'xl' }).success).toBe(false);
    expect(schema.safeParse({ shirt_size: 's', allowance: 1250.5 }).success).toBe(false);
    expect(schema.safeParse({ shirt_size: 's', allowance: '1.234' }).success).toBe(false);
    expect(schema.safeParse({ shirt_size: 's', allowance: '-1' }).success).toBe(false);
    expect(schema.safeParse({ shirt_size: 's', joined_on: '01/04/2026' }).success).toBe(false);
    expect(schema.safeParse({ shirt_size: 's', languages: ['en', 'en'] }).success).toBe(false);
    expect(schema.safeParse({ shirt_size: 's', emergency_phone: '98765' }).success).toBe(false);
    expect(
      schema.safeParse({ shirt_size: 's', portfolio: 'http://insecure.example.com' }).success,
    ).toBe(false);
    expect(schema.safeParse({ shirt_size: 's', unknown: 1 }).success).toBe(false);
  });

  it('hides sensitive fields from readers without permission', () => {
    const values = { shirt_size: 'm', emergency_phone: '+919876543210' };
    expect(hideSensitiveFields(definitions, values, false)).toEqual({ shirt_size: 'm' });
    expect(hideSensitiveFields(definitions, values, true)).toEqual(values);
  });
});
