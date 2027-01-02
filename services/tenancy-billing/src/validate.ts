import { AppError, type FieldViolation } from '@bloomonn/contracts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,189}\.[^\s@]{2,63}$/;

/** Collects every problem with a request, so a form can show them all at once. */
export class Checks {
  private readonly violations: FieldViolation[] = [];

  that(ok: boolean, field: string, description: string, reason = 'invalid'): void {
    if (!ok) this.violations.push({ field, reason, description });
  }

  text(value: string, field: string, max: number, min = 1): string {
    const text = value.trim();
    this.that(
      text.length >= min && text.length <= max,
      field,
      min > 0 ? `Enter ${min} to ${max} characters` : `At most ${max} characters`,
    );
    return text;
  }

  email(value: string, field: string): string {
    const email = value.trim().toLowerCase();
    this.that(EMAIL.test(email), field, 'Enter a valid email address');
    return email;
  }

  country(value: string, field: string): string {
    const country = value.trim().toUpperCase();
    this.that(/^[A-Z]{2}$/.test(country), field, 'Use the two-letter country code');
    return country;
  }

  done(message = 'Check the highlighted fields'): void {
    if (this.violations.length > 0) {
      throw new AppError('INVALID_ARGUMENT', message, { fieldViolations: this.violations });
    }
  }
}

export function requireUuid(value: string, field: string): string {
  const id = value.toLowerCase();
  if (!UUID.test(id)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a UUID`, {
      fieldViolations: [{ field, reason: 'INVALID_UUID', description: 'Must be a UUID' }],
    });
  }
  return id;
}
