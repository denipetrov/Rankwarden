import type { IndexDescription } from 'mongodb';

/**
 * Indexes on the reward catalogue. One document per season and a few dozen in
 * all, so identity is the only index either needs: a reader asks for one
 * season, or for all of them.
 */
export const PVP_SEASON_REWARDS_INDEXES: IndexDescription[] = [
  { key: { seasonId: 1 }, name: 'pvp_season_rewards_season', unique: true },
];

export const MPLUS_SEASON_REWARDS_INDEXES: IndexDescription[] = [
  { key: { slug: 1 }, name: 'mplus_season_rewards_slug', unique: true },
];
