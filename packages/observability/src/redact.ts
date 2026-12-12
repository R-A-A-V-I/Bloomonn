/**
 * Redaction of secrets and personal data before anything is logged, traced or audited
 * (Skills.md: "Do not log secrets, employee documents or payroll payloads").
 *
 * Matching is by key name, case-insensitive, ignoring `_` and `-`. Extend the list when a module
 * introduces a new sensitive field; never remove entries.
 */
export const SENSITIVE_KEYS: readonly string[] = [
  // credentials and tokens
  'password',
  'passwd',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'apikey',
  'authorization',
  'cookie',
  'setcookie',
  'otp',
  'totp',
  'mfacode',
  'privatekey',
  'clientsecret',
  'session',
  'sessionid',
  // national and government identifiers
  'nationalid',
  'ssn',
  'aadhaar',
  'aadhar',
  'pan',
  'pannumber',
  'passport',
  'passportnumber',
  'taxid',
  'tin',
  'nino',
  'uan',
  'esicnumber',
  'emiratesid',
  // money and banking
  'salary',
  'basicpay',
  'grosspay',
  'netpay',
  'ctc',
  'compensation',
  'bonus',
  'bankaccount',
  'accountnumber',
  'iban',
  'ifsc',
  'swift',
  'routingnumber',
  'cardnumber',
  'cvv',
  // personal and special-category data
  'dateofbirth',
  'dob',
  'birthdate',
  'personalemail',
  'personalphone',
  'phone',
  'mobile',
  'homeaddress',
  'address',
  'medical',
  'diagnosis',
  'disability',
  'religion',
  'caste',
  'ethnicity',
  'biometric',
  'fingerprint',
  'geolocation',
  'latitude',
  'longitude',
];

const sensitive = new Set(SENSITIVE_KEYS);
export const REDACTED = '[REDACTED]';

function normalise(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

export function isSensitiveKey(key: string): boolean {
  return sensitive.has(normalise(key));
}

/** Returns a deep copy with sensitive values replaced. Handles cycles, arrays, Maps and Errors. */
export function redact(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  if (value instanceof Date) return value;
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, seen));
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value.entries()].map(([k, v]) => [
        String(k),
        isSensitiveKey(String(k)) ? REDACTED : redact(v, seen),
      ]),
    );
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = isSensitiveKey(key) ? REDACTED : redact(item, seen);
  }
  return result;
}
