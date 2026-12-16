import { describe, expect, it } from 'vitest';

import { toDate, toDates } from './dates.js';

describe('toDate', () => {
  it('reads what Date.parse reads, and null for nothing or anything else', () => {
    expect(toDate('2026-01-19T22:41:01Z')).toEqual(new Date('2026-01-19T22:41:01Z'));
    expect(toDate('not a date')).toBeNull();
    expect(toDate('')).toBeNull();
    expect(toDate(null)).toBeNull();
    expect(toDate(undefined)).toBeNull();
  });
});

describe('toDates', () => {
  it('keeps the entries that are dates', () => {
    expect(toDates({ us: '2026-01-19T00:00:00Z', eu: 'soon' })).toEqual({
      us: new Date('2026-01-19T00:00:00Z'),
    });
    expect(toDates(null)).toEqual({});
  });
});
