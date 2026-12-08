/**
 * What a `gear` document is: a season's rated armor (`gladiator-set`) or its
 * Elite look (`elite-set`), from an ensemble; its weapons (`gladiator-weapons`)
 * or their Elite look (`elite-weapons`), from an arsenal.
 */
export type GearType = 'gladiator-set' | 'elite-set' | 'gladiator-weapons' | 'elite-weapons';

/** A class allowed to use a piece of gear, as Blizzard names it. */
export interface GearClass {
  id: number;
  name: string;
}

/**
 * One document of `gear`: a PvP Gladiator set, as Blizzard sells it in one
 * item that teaches every appearance of the set: an ensemble, "Ensemble: Cruel
 * Gladiator's Satin Armor" or its Elite look "Ensemble: Elite Cruel
 * Gladiator's Satin Armor", or an arsenal, "Arsenal: Crimson Gladiator's
 * Weapons".
 */
export interface GearDocument {
  /** Blizzard's item id of the ensemble or arsenal. */
  id: number;
  /**
   * `gladiator-set`, the season's rated armor (every season), `elite-set`, its
   * Elite look (Legion, and since Dragonflight), `gladiator-weapons` (every
   * season but Legion's) and `elite-weapons` (since Dragonflight).
   */
  type: GearType;
  /** The item's name, e.g. "Ensemble: Elite Cruel Gladiator's Satin Armor", "Arsenal: Crimson Gladiator's Weapons". */
  name: string;
  /**
   * The classes that can use it (Blizzard's `playable_classes`): one since
   * Dragonflight, the classes of an armor type before ("Satin Armor"). Empty
   * when Blizzard names none, as for every arsenal.
   */
  classes: GearClass[];
  /**
   * Every Blizzard PvP season the set was earned in, oldest first: the one
   * whose Gladiator title shares its prefix ("Elite Cruel Gladiator's …" and
   * "Cruel Gladiator", 21), and every one its description names ("Legion
   * Season 3 & 4 Elite": 21 and 22; "Season 13", the overall number, for the
   * seasons before Warlords). Empty until those seasons' achievements are
   * stored, or when the set names no season; worked out again on every run, so
   * a season stored later is added then.
   */
  seasonIds: number[];
  /** The line Blizzard shows under the item's name, e.g. "Legion Season 3 & 4 Elite"; null if none. What `seasonIds` is read from. */
  description: string | null;
  /**
   * Blizzard's Use text, which names the sets it teaches: "Use: Collect the
   * appearances of the Gladiator's and Merciless Gladiator's weapons sets."
   * (seasons 1 and 2). Null if none. `seasonIds` is read from it too.
   */
  useText: string | null;
  /** When the service first stored it. */
  addedAt: Date;
}
