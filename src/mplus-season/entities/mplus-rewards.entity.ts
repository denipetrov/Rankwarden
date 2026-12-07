import type { SeasonAchievement } from '../../rewards/season-achievement.entity.js';

/**
 * The titles and mounts a Mythic+ season awards, on its `mplus_seasons`
 * document under `rewards`. All from Blizzard (`SeasonAchievementsService`).
 *
 * Blizzard's Mythic+ season record names nothing, so the season is matched to
 * the PvP season that opened with it (`pvpSeasonId`, starts within
 * `MPLUS_REWARDS_PVP_START_TOLERANCE_MS`), whose achievements carry the label
 * (`label`, "Midnight Season 2") the Keystone achievements carry too.
 */
export interface MplusSeasonRewards {
  /**
   * `ok` — read. `missing` — no PvP season opened with it, or Blizzard serves
   * none of its rewards (Legion and Battle for Azeroth's first season): asked
   * once and not again once the season is over. `failed` — the read failed
   * and is retried. `unavailable` — it kept failing after the season ended
   * and is given up on.
   */
  status: 'ok' | 'missing' | 'failed' | 'unavailable';
  pvpSeasonId: number | null;
  label: string | null;
  achievements: SeasonAchievement[];
  fetchedAt: Date;
  /** Set by the archive's read of a finished season; nothing a live pass wrote settles it. */
  finalised: boolean;
  attempts?: number;
  lastError?: string;
}
