import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  entryHash,
  GENESIS_HASH,
  verifyEntries,
  type ChainedEntry,
} from './chain.js';

const entry = (seq: number, payload: unknown = { documentId: 'd1' }): ChainedEntry => ({
  seq,
  eventId: `00000000-0000-4000-8000-00000000000${seq}`,
  eventType: 'documents.document.available',
  schemaVersion: 1,
  occurredAt: '2027-01-01T10:00:00Z',
  actorType: 'user',
  actorId: 'u1',
  correlationId: 'corr-12345678',
  causationId: null,
  payload,
});

function chain(count: number) {
  let prev: Buffer = GENESIS_HASH;
  const out = [];
  for (let seq = 1; seq <= count; seq += 1) {
    const e = entry(seq);
    const hash = entryHash(prev, e);
    out.push({ ...e, prevHash: prev, hash });
    prev = hash;
  }
  return out;
}

describe('canonicalJson', () => {
  it('sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null }, u: undefined })).toBe(
      '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}',
    );
  });
});

describe('entryHash', () => {
  it('does not depend on key order or timestamp form', () => {
    const a = entryHash(GENESIS_HASH, entry(1, { x: 1, y: 2 }));
    const b = entryHash(GENESIS_HASH, {
      ...entry(1, { y: 2, x: 1 }),
      occurredAt: '2027-01-01T10:00:00.000Z',
    });
    expect(a.equals(b)).toBe(true);
  });

  it('changes when any covered field changes', () => {
    const base = entryHash(GENESIS_HASH, entry(1));
    expect(entryHash(GENESIS_HASH, { ...entry(1), actorId: 'u2' }).equals(base)).toBe(false);
    expect(entryHash(GENESIS_HASH, entry(1, { documentId: 'd2' })).equals(base)).toBe(false);
  });
});

describe('verifyEntries', () => {
  it('accepts an intact chain', () => {
    expect(verifyEntries(chain(5))).toMatchObject({ valid: true, checked: 5, firstInvalidSeq: 0 });
  });

  it('finds an edited entry', () => {
    const entries = chain(5);
    const third = entries[2];
    if (!third) throw new Error('missing entry');
    entries[2] = { ...third, payload: { documentId: 'forged' } };
    expect(verifyEntries(entries)).toMatchObject({ valid: false, firstInvalidSeq: 3 });
  });

  it('finds a removed entry', () => {
    const entries = chain(5);
    entries.splice(1, 1);
    expect(verifyEntries(entries)).toMatchObject({ valid: false, firstInvalidSeq: 3 });
  });

  it('continues across batches', () => {
    const entries = chain(6);
    const first = verifyEntries(entries.slice(0, 3));
    expect(verifyEntries(entries.slice(3), first)).toMatchObject({ valid: true, checked: 3 });
  });
});
