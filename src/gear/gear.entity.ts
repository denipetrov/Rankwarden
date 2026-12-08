/** A class allowed to use a piece of gear, as Blizzard names it. */
export interface GearClass {
  id: number;
  name: string;
}

/**
 * One document of `gear`: a PvP Gladiator set, as Blizzard sells it in one
 * item, "Ensemble: Cruel Gladiator's Satin Armor" or its Elite look "Ensemble:
 * Elite Cruel Gladiator's Satin Armor", that teaches every appearance of the
 * set.
 */
export interface GearDocument {
  /** Blizzard's item id of the ensemble. */
  id: number;
  /**
   * `gladiator-set`, the season's rated set (every season), or `elite-set`, its
   * Elite look (Legion, and since Dragonflight).
   */
  type: 'gladiator-set' | 'elite-set';
  /** The ensemble's name, e.g. "Ensemble: Elite Cruel Gladiator's Satin Armor". */
  name: string;
  /**
   * The classes that can use it (Blizzard's `playable_classes`): one since
   * Dragonflight, the classes of an armor type before ("Satin Armor"). Empty
   * when Blizzard names none.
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
  /** When the service first stored it. */
  addedAt: Date;
}
