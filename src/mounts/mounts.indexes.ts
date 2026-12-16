import type { IndexDescription } from 'mongodb';

/**
 * Indexes on `mounts`: the mount's identity, and a season's pair — the one
 * query a reader makes (`{ seasonId: 42 }`).
 */
export const MOUNTS_INDEXES: IndexDescription[] = [
  { key: { id: 1 }, name: 'mount_id', unique: true },
  { key: { seasonId: 1, faction: 1 }, name: 'mount_season' },
];
