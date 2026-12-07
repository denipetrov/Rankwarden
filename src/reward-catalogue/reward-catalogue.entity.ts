/**
 * The season reward catalogue: what each PvP and Mythic+ season awarded beyond
 * a title and its cutoff — mounts and class transmog sets.
 *
 * Kept apart from `season_state` / `archive_seasons`, which hold the titles and
 * cutoffs per region: these rewards are the same in every region, and exist for
 * seasons Rankwarden has no ladders for (PvP before Legion's fourth season).
 */

import type { RewardSetPiece } from './game-tables.js';

export type { RewardSetPiece, RewardSlot } from './game-tables.js';

/** Where a catalogue season came from. */
export type RewardCatalogueSource =
  /** The reviewed file in the repository, `src/reward-catalogue/data/`. */
  | 'catalogue'
  /** Built by the running service, for a season the file does not have yet. */
  | 'runtime';

/** A mount, by Blizzard's mount id: the game data and the Web API share it. */
export interface RewardMount {
  mountId: number;
  name: string;
  /** The spell that teaches it, which is what most mount databases link by. */
  spellId: number | null;
  /** `ALLIANCE` / `HORDE` for a faction's half of a pair; null when either can use it. */
  faction: 'ALLIANCE' | 'HORDE' | null;
  /** The achievement that awards it, where one does. Null for most mounts before Legion. */
  achievementId: number | null;
  achievementName: string | null;
  creatureDisplayId: number | null;
  /** A render of the mount from Blizzard's media endpoint. */
  image: string | null;
}

/** A class's transmog set for a season: its Elite set where the game marks one. */
export interface RewardSet {
  /** The game's transmog set id, as wowhead and the in-game collection use it. */
  transmogSetId: number;
  name: string;
  /** Whether this is the season's Elite appearance; false where the season has none marked. */
  elite: boolean;
  /**
   * Who can wear it. One class for most seasons; an armour type's classes where
   * the season's sets were per armour type (Battle for Azeroth, early Shadowlands).
   */
  classes: { id: number; name: string }[];
  /**
   * One per appearance, in paper-doll order: the slot, an icon to show, and
   * the display id a 3D model viewer takes for that slot.
   */
  pieces: RewardSetPiece[];
}

/** `pvp_season_rewards`: one document per PvP season. */
export interface PvpSeasonRewardsDocument {
  /**
   * Blizzard's PvP season id, which is the game's own running season count —
   * so it lines up with `season_state` and `archive_seasons` for the seasons
   * the API serves, and still means something for the ones before.
   */
  seasonId: number;
  expansion: string;
  /** The season within its expansion, from 1. */
  expansionSeason: number;
  /** "Cataclysm Season 1". */
  name: string;
  /** The season's name as its titles and gear carry it: "Vicious", "Venomous". */
  prefix: string;
  gladiatorMount: RewardMount | null;
  /** The season's Vicious mounts, one per faction. Shadowlands on; empty before. */
  viciousMounts: RewardMount[];
  /** One per class (or armour type), ordered by class id. */
  sets: RewardSet[];
  source: RewardCatalogueSource;
  /**
   * Runtime builds only: when a pass first found the season over in every
   * region. Null while it runs; absent on catalogue seasons.
   */
  endedSeenAt?: Date | null;
  /**
   * Runtime builds only: when the build became final. A settled season is
   * never read upstream again. Null while it may still change.
   */
  settledAt?: Date | null;
  updatedAt: Date;
}

/** What a Mythic+ season achievement stands for. */
export type MplusRewardTier =
  | 'explorer'
  | 'conqueror'
  | 'master'
  | 'hero'
  | 'legend'
  | 'myth'
  /** The top 0.1% title, e.g. "Umbral Hero: Midnight Season 1". */
  | 'title'
  /** A season's extra mount for the top end, e.g. "Umbral Champion: Midnight Season 1". */
  | 'champion';

export interface MplusReward {
  achievementId: number;
  achievementName: string;
  tier: MplusRewardTier;
  /** Blizzard's own wording: "Title: The Umbral", "Mount: Breath of Blight". */
  description: string;
  title: string | null;
  mount: RewardMount | null;
  /** An item reward that is not a mount. */
  item: { id: number; name: string } | null;
}

/**
 * `mplus_season_rewards`: one document per Mythic+ season that can have
 * rewards. A finished runtime season with none found keeps an empty list.
 */
export interface MplusSeasonRewardsDocument {
  /** The `mplus_seasons` slug, e.g. `season-mn-2`. */
  slug: string;
  expansion: string;
  expansionSeason: number;
  /** "Midnight Season 2". */
  name: string;
  /** In tier order: explorer to myth, then the title and champion rewards. */
  rewards: MplusReward[];
  source: RewardCatalogueSource;
  /**
   * Runtime builds only: when a pass first found the season over in every
   * region. Null while it runs; absent on catalogue seasons.
   */
  endedSeenAt?: Date | null;
  /**
   * Runtime builds only: when the build became final. A settled season is
   * never read upstream again. Null while it may still change.
   */
  settledAt?: Date | null;
  updatedAt: Date;
}
