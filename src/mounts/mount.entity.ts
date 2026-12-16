import type { Faction } from '../blizzard/faction.js';

/** The side a mount is for; null when both can use it. */
export type MountFaction = Faction;

/** Where a mount's season came from. */
export type MountSource =
  /** Shipped with the service (`static-vicious-mounts.ts`): the seasons that had finished when it was written. */
  | 'static'
  /** Assigned at runtime, when Blizzard's mount index listed a mount the collection did not hold. */
  | 'live';

/**
 * One document of `mounts`: a PvP Vicious mount, and the season it is the
 * reward of.
 *
 * Every season since Battle for Azeroth Season 1 (26) adds one pair of Vicious
 * mounts, an Alliance one and a Horde one, earned by winning rated games at
 * Combatant or above. Blizzard serves no link between the mount and its season
 * (the achievement that awards it is hidden from the API), so the link is kept
 * here. A Vicious mount no season awards (the older ones sold for a Vicious
 * Saddle, a Trading Post one) is kept too, with `seasonId: null`, so it is not
 * taken for a new season's.
 */
export interface MountDocument {
  /** Blizzard's mount id. */
  id: number;
  /** Always `vicious` for now: the collection is named for what it holds, not for this kind. */
  type: 'vicious';
  name: string;
  /**
   * The item that teaches the mount (for a Wowhead link, as a Gladiator
   * mount's `item.id`); null when Blizzard serves none, or none that can be
   * told apart from the other side's item of the same name.
   */
  itemId: number | null;
  /**
   * When `itemId` is null because Blizzard cannot tell a pair's items apart
   * (same name, no faction on either), the items the mount's is one of,
   * ascending; one of them is the other side's. Empty otherwise.
   */
  itemCandidateIds: number[];
  faction: MountFaction | null;
  /** The mount's model, for a 3D viewer; null if Blizzard has none. */
  creatureDisplayId: number | null;
  /** The model's rendered image on Blizzard's render CDN (public URL); null if none. */
  image: string | null;
  /** The Blizzard PvP season whose pair it is; null for a Vicious mount no season awards. */
  seasonId: number | null;
  source: MountSource;
  /** When the service first stored it. */
  addedAt: Date;
}
