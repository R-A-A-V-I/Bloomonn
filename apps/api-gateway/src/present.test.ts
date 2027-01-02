import { describe, expect, it } from 'vitest';
import { present, presentPage } from './present.js';

describe('present', () => {
  it('shortens enums, empties times and leaves text and amounts alone', () => {
    expect(
      present({
        status: 'INVOICE_STATUS_OPEN',
        paidAt: '',
        totalMinor: '118000',
        voidReason: '',
        // Typed by a person, so it must never be read as an enum.
        description: 'INVOICE_STATUS_OPEN',
        subscription: null,
        lines: [
          { interval: 'BILLING_INTERVAL_MONTH' },
          { interval: 'BILLING_INTERVAL_UNSPECIFIED' },
        ],
      }),
    ).toEqual({
      status: 'open',
      paidAt: null,
      totalMinor: '118000',
      voidReason: '',
      description: 'INVOICE_STATUS_OPEN',
      subscription: null,
      lines: [{ interval: 'month' }, { interval: null }],
    });
  });

  it('ends a list with a null token', () => {
    expect(presentPage({ nextPageToken: '' })).toEqual({ nextPageToken: null });
  });
});
