import type { SeasonAchievement, SeasonMount } from '../rewards/season-achievement.entity.js';

/** Ahead of the Curve (Heroic) or Cutting Edge (Mythic): the end boss killed while it was current. */
export type RaidFeatKind = 'ahead-of-the-curve' | 'cutting-edge';

/** An Ahead of the Curve or Cutting Edge achievement of the raid. They award nothing but the feat. */
export interface RaidFeat {
  achievementId: number;
  /** As Blizzard names it, e.g. "Cutting Edge: Ula'tek". */
  name: string;
  kind: RaidFeatKind;
  /** The boss it is for, as Blizzard names it. */
  encounterName: string;
}

/** A mount a boss of the raid drops, from Blizzard's Adventure Guide loot. */
export interface RaidMountDrop {
  /** The boss, by the raid's own encounter id (`raids.encounters[].id`); null if none matched its name. */
  encounterId: number | null;
  /** The boss as Blizzard's Adventure Guide names it. */
  encounterName: string;
  /** The item that teaches the mount, e.g. 275658 "Primeval Skyfriend". */
  item: { id: number; name: string };
  /**
   * The mount, where Blizzard's mount index lists one by the item's name (the
   * same, or the reins of it: "Fractal Cypher of the Zereth Overseer" is the
   * "Zereth Overseer"). Null otherwise.
   */
  mount: SeasonMount | null;
}

/**
 * What a raid awards, from Blizzard's own data: `raids.rewards`.
 *
 * Blizzard's ids are not Raider.io's, so the raid is found in the Adventure
 * Guide by name, and everything else hangs off what Blizzard says there.
 */
export interface RaidRewards {
  /** `missing` when no raid of the Adventure Guide matched the raid's name or bosses. */
  status: 'ok' | 'missing';
  /**
   * The Adventure Guide raids it is: one, several for a tier Raider.io lists as
   * one ("MN Tier 1": The Voidspire, The Dreamrift, March on Quel'Danas), or the
   * original's for a re-release (Fated, Awakened), which has none of its own.
   */
  journalInstanceIds: number[];
  /**
   * The raid's achievements that award something (a title, a pet, a toy…), in
   * the same shape as a season's: the achievements of its expansion's raid
   * category whose description names the raid.
   */
  achievements: SeasonAchievement[];
  /** Its Ahead of the Curve and Cutting Edge achievements. */
  feats: RaidFeat[];
  /** The mounts its bosses drop. */
  mounts: RaidMountDrop[];
  fetchedAt: Date;
  /** The raid had ended when this was read, so it is not read again. */
  finalised: boolean;
}
