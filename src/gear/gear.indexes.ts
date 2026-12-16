import type { IndexDescription } from 'mongodb';

/**
 * Indexes on `gear`: the item's identity, and a season's sets — the query a
 * reader makes (`{ seasonIds: 21 }`; a multikey index, one key per season).
 */
export const GEAR_INDEXES: IndexDescription[] = [
  { key: { id: 1 }, name: 'gear_id', unique: true },
  { key: { seasonIds: 1, type: 1 }, name: 'gear_season' },
];
