import type { Faction } from '../blizzard/faction.js';

/**
 * What a `gear` document is: a season's rated armor (`gladiator-set`) or its
 * Elite look (`elite-set`), from an ensemble; its weapons (`gladiator-weapons`)
 * or their Elite look (`elite-weapons`), from an arsenal; or its Gladiator
 * tabard (`gladiator-tabard`).
 */
export type GearType =
  'gladiator-set' | 'elite-set' | 'gladiator-weapons' | 'elite-weapons' | 'gladiator-tabard';

/** The faction an item is for, as Blizzard's requirements name it. */
export type GearFaction = Faction;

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
 * Weapons"; or a season's tabard, "Galactic Gladiator's Tabard".
 */
export interface GearDocument {
  /** Blizzard's item id of the ensemble, arsenal or tabard. */
  id: number;
  /**
   * `gladiator-set`, the season's rated armor (every season), `elite-set`, its
   * Elite look (Legion, and since Dragonflight), `gladiator-weapons` (every
   * season but Legion's), `elite-weapons` (since Dragonflight) and
   * `gladiator-tabard` (from Wrath's Furious, season 6, with gaps: none for
   * seasons 9–12, 19 or 20; some seasons one per faction).
   */
  type: GearType;
  /**
   * The item's name, e.g. "Ensemble: Elite Cruel Gladiator's Satin Armor",
   * "Arsenal: Crimson Gladiator's Weapons", "Galactic Gladiator's Tabard".
   */
  name: string;
  /**
   * Its season's prefix, from its name: "Notorious" for "Ensemble: Elite
   * Notorious Gladiator's Plate Armor" (Battle for Azeroth Season 3), the word
   * the season's Gladiator title carries. Null for the first season's sets,
   * plain "Gladiator's".
   */
  label: string | null;
  /**
   * The classes that can use it (Blizzard's `playable_classes`): one since
   * Dragonflight, the classes of an armor type before ("Satin Armor"). Empty
   * when Blizzard names none, as for every arsenal and tabard.
   */
  classes: GearClass[];
  /**
   * The faction it is for, from Blizzard's requirements ("Alliance Only"):
   * some seasons' tabards come one per faction. Null when any can use it.
   */
  faction: GearFaction | null;
  /**
   * Every Blizzard PvP season the set was earned in, oldest first: the one
   * whose Gladiator title shares its prefix ("Elite Cruel Gladiator's …" and
   * "Cruel Gladiator", 21), and every one its description names ("Legion
   * Season 3 & 4 Elite": 21 and 22; "Mists of Pandaria Season 2", 13). The
   * Verdant sets (not its tabard) are also Dragonflight Season 4's (37), which
   * wore them again. Empty until those seasons' achievements are
   * stored, or when the set names no season; worked out again on every run, so
   * a season stored later is added then.
   */
  seasonIds: number[];
  /**
   * The line Blizzard shows under the item's name, e.g. "Legion Season 3 & 4
   * Elite"; null if none. What `seasonIds` is read from. The sets before
   * Warlords say only the overall number ("Season 14"): theirs is stored
   * under the season's name by expansion, "Mists of Pandaria Season 3", once
   * that season is stored; Warlords' short "Warlords Season 1" likewise, as
   * "Warlords of Draenor Season 1".
   */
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
