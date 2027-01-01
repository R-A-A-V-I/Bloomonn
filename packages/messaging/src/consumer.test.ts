import { describe, expect, it } from 'vitest';
import { AppError } from '@bloomonn/contracts';
import { CellMismatchError } from '@bloomonn/db';
import { isPermanentFailure } from './consumer.js';

describe('isPermanentFailure', () => {
  it('dead-letters at once what a retry cannot fix', () => {
    expect(isPermanentFailure(new CellMismatchError('cell-a', 'cell-b'))).toBe(true);
    expect(isPermanentFailure(new AppError('INVALID_ARGUMENT', 'bad payload'))).toBe(true);
    expect(isPermanentFailure(new AppError('FAILED_PRECONDITION', 'tenant inactive'))).toBe(true);
  });

  it('retries transient failures', () => {
    expect(isPermanentFailure(new AppError('UNAVAILABLE', 'database down'))).toBe(false);
    expect(isPermanentFailure(new AppError('DEADLINE_EXCEEDED', 'slow'))).toBe(false);
    expect(isPermanentFailure(new Error('connection reset'))).toBe(false);
  });
});
