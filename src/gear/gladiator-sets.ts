import { seasonLabelOf } from '../rewards/season-achievements.js';
import type { GearType } from './gear.entity.js';

/**
 * Reading Blizzard's PvP Gladiator sets out of its item data.
 *
 * Blizzard sells each season's rated armor as one item, an ensemble named
 * "Ensemble: [Elite ]<Prefix> Gladiator's <Piece>", and its weapons as
 * another, an arsenal named "Arsenal: [Elite ]<Prefix> Gladiator's <Weapons>"
 * ("Arsenal: Sinful Gladiator's Revendreth Weapons"). Armor comes as:
 *
 * - **Gladiator sets**, every season since the first: "Ensemble: Gladiator's
 *   Plate Armor" (season 1, the one with no prefix), "Ensemble: Tyrannical
 *   Gladiator's Plate Armor", "Ensemble: Cruel Gladiator's Satin Armor".
 * - **Elite sets**, the rated look on top, in Legion and since Dragonflight:
 *   "Ensemble: Elite Cruel Gladiator's Satin Armor".
 *
 * Weapons come the same two ways: Gladiator arsenals from season 1
 * ("Arsenal: Gladiator's Weapons"), none in Legion (its weapons were
 * artifacts), and Elite ones since Dragonflight. Most seasons also award a
 * tabard, "<Prefix> Gladiator's Tabard" (from Wrath's Furious, season 6; some
 * seasons one per faction), kept with the sets. The honor sets
 * ("Combatant's", "Aspirant's", "Warmonger's") are not Gladiator sets. Two
 * things on a set name seasons:
 *
 * - the **prefix**, the season's own, the one its top title carries ("Cruel
 *   Gladiator: Legion Season 3");
 * - the **description**, the line Blizzard shows under the name, which names
 *   every season the set was earned in: "Season 13", "Warlords Season 3",
 *   "Legion Season 5, 6, & 7 Elite", "Shadowlands Season 3 & 4". Legion's sets
 *   served two or three seasons each, Cosmic's two.
 *
 * Both are matched against what each stored season's achievements say: its
 * Gladiator title for the prefix, its label ("Legion Season 3") for the
 * description. A bare "Season 13" is Blizzard's overall season number: the
 * seasons before Warlords carry no label in their achievements' names, so it
 * is the stored season of that number when no label matches. Those seasons'
 * names by expansion ("Mists of Pandaria Season 2" for 13), which the newer
 * descriptions use, come with the shipped seasons (`legacy-pvp-seasons.ts`),
 * and a bare description is stored under them (`properDescription`).
 *
 * One season brought no sets of its own: Dragonflight Season 4 (Draconic)
 * wore Season 3's Verdant sets again (`WORN_AGAIN`).
 */

/**
 * Seasons that brought no sets of their own and wore an earlier season's
 * again, by prefix: the Verdant sets (Dragonflight Season 3) are also
 * Draconic's (Season 4). Only Blizzard's Elite Verdant weapons say "Season 3
 * & 4"; its armor says "Season 3" alone.
 */
const WORN_AGAIN: ReadonlyMap<string, readonly string[]> = new Map([['Verdant', ['Draconic']]]);

/** The words Blizzard's search matches every ensemble and every arsenal by. */
export const GEAR_SEARCHES = ['Ensemble:', 'Arsenal:', 'Tabard'] as const;

const GLADIATOR_SET = /^(Ensemble|Arsenal): (Elite )?(?:(.+?) )?Gladiator's /;
/** A season's Gladiator tabard: "Galactic Gladiator's Tabard". */
const GLADIATOR_TABARD = /^(?:(.+?) )?Gladiator's Tabard$/;

/** What a Gladiator set's name says of it. */
export interface GladiatorSetName {
  /** An ensemble's armor, an arsenal's weapons, or the season's tabard. */
  kind: 'armor' | 'weapons' | 'tabard';
  /** Whether it is the Elite look. */
  elite: boolean;
  /** Its season's prefix ("Cruel"); null for the first season's, which has none. */
  prefix: string | null;
}

/** What is stored of a season to match sets against. */
export interface SeasonNames {
  seasonId: number;
  /** The titles its achievements award ("Cruel Gladiator"). */
  titles: readonly string[];
  /** Its achievements' names, which carry its label ("Gladiator: Legion Season 3"). */
  names: readonly string[];
  /**
   * Its name by expansion where shipped ("Mists of Pandaria Season 3"): the
   * seasons before Warlords, whose achievements name only the overall number.
   */
  label?: string | null;
}

/** Season ids by prefix and by label, and every stored season, to place sets with. */
export interface SeasonLookup {
  byPrefix: ReadonlyMap<string, number>;
  byLabel: ReadonlyMap<string, number>;
  seasonIds: ReadonlySet<number>;
  /** The shipped name by expansion of each season that has one. */
  labelOf: ReadonlyMap<number, string>;
}

/**
 * What a Gladiator set's name says of it, or null for any other item:
 * "Ensemble: Elite Cruel Gladiator's Satin Armor" → armor, Elite, "Cruel";
 * "Arsenal: Gladiator's Weapons" → weapons, not Elite, no prefix;
 * "Galactic Gladiator's Tabard" → tabard, "Galactic".
 */
export function gladiatorSet(name: string): GladiatorSetName | null {
  const tabard = GLADIATOR_TABARD.exec(name);
  if (tabard) return { kind: 'tabard', elite: false, prefix: tabard[1] ?? null };

  const match = GLADIATOR_SET.exec(name);
  return match
    ? {
        kind: match[1] === 'Arsenal' ? 'weapons' : 'armor',
        elite: match[2] !== undefined,
        prefix: match[3] ?? null,
      }
    : null;
}

/** The `gear` type of a Gladiator set. */
export function gearType({ kind, elite }: GladiatorSetName): GearType {
  if (kind === 'tabard') return 'gladiator-tabard';
  if (kind === 'weapons') return elite ? 'elite-weapons' : 'gladiator-weapons';
  return elite ? 'elite-set' : 'gladiator-set';
}

/**
 * A set's `label`: its season's prefix, as its name carries it ("Ensemble:
 * Elite Notorious Gladiator's Plate Armor" → "Notorious"); null for the first
 * season's, which has none, and for any other item.
 */
export function gladiatorLabel(name: string): string | null {
  return gladiatorSet(name)?.prefix ?? null;
}

/** A season's prefix, from one of its titles: "Cruel Gladiator" → "Cruel"; the plain title has none. */
export function gladiatorPrefix(title: string): string | null {
  return /^(.+) Gladiator$/.exec(title)?.[1] ?? null;
}

/**
 * The season prefixes a Use text names: "Use: Collect the appearances of the
 * Gladiator's and Merciless Gladiator's weapons sets." → "" (the plain
 * Gladiator's, season 1's) and "Merciless"; "… of the Elite Cruel Gladiator's
 * Satin armor set." → "Cruel". Empty for any other text: one that names no
 * set ("… of the Gladiator's Ragged Armor.") names no season.
 */
export function useTextPrefixes(useText: string): string[] {
  const match = /^Use: Collect the appearances of the (.+) (?:armor|weapons?) sets?\.$/.exec(
    useText.replace(/\s+/g, ' ').trim(),
  );
  if (!match) return [];

  return match[1].split(/,? and |, /).flatMap((part) => {
    const set = /^(?:Elite )?(?:(.+?) )?Gladiator's(?: |$)/.exec(part);
    return set ? [set[1] ?? ''] : [];
  });
}

/**
 * The season labels a description names: "Legion Season 5, 6, & 7 Elite" →
 * "Legion Season 5", "Legion Season 6", "Legion Season 7"; "Season 13" →
 * "Season 13". Empty for a description of another form.
 */
export function descriptionLabels(description: string): string[] {
  const match = /^(?:(.+?) )?Season ([\d\s,&]+?)(?: Elite)?$/.exec(description.trim());
  if (!match) return [];

  const expansion = match[1] ? `${match[1]} ` : '';
  const numbers = match[2].match(/\d+/g) ?? [];
  return numbers.map((season) => `${expansion}Season ${Number(season)}`);
}

/**
 * Season ids by prefix and by label, from each season's stored achievements.
 * The empty prefix, the plain "Gladiator's", is the season whose only
 * Gladiator title is the plain one (season 1; every later season also awards
 * a prefixed one). A key two seasons claim is left out rather than guessed.
 */
export function seasonLookup(seasons: readonly SeasonNames[]): SeasonLookup {
  const byPrefix = unique(
    seasons.flatMap(({ seasonId, titles }) => {
      const prefixes = titles.flatMap((title) => {
        const prefix = gladiatorPrefix(title);
        return prefix ? [prefix] : [];
      });
      if (prefixes.length === 0 && titles.includes('Gladiator')) prefixes.push('');
      return prefixes.map((prefix) => [prefix, seasonId] as const);
    }),
  );
  // Both what its achievements call it ("Warlords Season 1") and its shipped
  // name ("Warlords of Draenor Season 1"): descriptions use either.
  const byLabel = unique(
    seasons.flatMap(({ seasonId, names, label }) =>
      [...new Set([seasonLabelOf(names), label])].flatMap((name) =>
        name ? [[name, seasonId] as const] : [],
      ),
    ),
  );
  const labelOf = new Map(
    seasons.flatMap(({ seasonId, label }) => (label ? [[seasonId, label] as const] : [])),
  );

  return {
    byPrefix,
    byLabel,
    seasonIds: new Set(seasons.map(({ seasonId }) => seasonId)),
    labelOf,
  };
}

/**
 * A description as stored: one naming seasons with a shipped name by
 * expansion is written with that name. A bare "Season 14" (Blizzard's overall
 * number, on the sets before Warlords) → "Mists of Pandaria Season 3";
 * "Season 14 Elite" → "Mists of Pandaria Season 3 Elite"; "Warlords Season
 * 1" → "Warlords of Draenor Season 1". Any other description, one already
 * named so ("Legion Season 5, 6, & 7" is kept as Blizzard wrote it), or one
 * naming a season with no shipped name (or not stored yet), is kept as it is.
 */
export function properDescription(description: string | null, lookup: SeasonLookup): string | null {
  const match = description
    ? /^(?:(.+?) )?Season ([\d\s,&]+?)( Elite)?$/.exec(description.trim())
    : null;
  if (!match) return description;

  const named = descriptionLabels(description!).map((label) => {
    const seasonId = lookup.byLabel.get(label) ?? overallSeason(label, lookup);
    const shipped = seasonId === undefined ? undefined : lookup.labelOf.get(seasonId);
    return shipped ? /^(.+) Season (\d+)$/.exec(shipped) : null;
  });
  const expansion = named[0]?.[1];
  if (
    named.length === 0 ||
    expansion === match[1] ||
    named.some((label) => !label || label[1] !== expansion)
  ) {
    return description;
  }

  const numbers = named.map((label) => label![2]);
  const listed =
    numbers.length === 1
      ? numbers[0]
      : `${numbers.slice(0, -1).join(', ')} & ${numbers[numbers.length - 1]}`;
  return `${expansion} Season ${listed}${match[3] ?? ''}`;
}

/**
 * Every season a set was earned in, oldest first: the one its prefix names
 * (and any season that wore its sets again, `WORN_AGAIN`), every one whose set
 * its Use text names, and every one its description names. Empty while none of them is stored, and for an item that names no
 * season ("Ensemble: Gladiator's Ragged Armor": no prefix, no description, no
 * set in its Use text).
 */
export function gladiatorSetSeasons(
  set: { name: string; description: string | null; useText?: string | null },
  lookup: SeasonLookup,
): number[] {
  const seasons = new Set<number>();
  // A name without a prefix places nothing by itself: only its Use text or
  // description can say it is season 1's.
  const parsed = gladiatorSet(set.name);
  const own = parsed?.prefix ?? null;
  const prefixes = [
    own,
    // Sets only: a season that wore another's sets still had its own tabard.
    ...(own && parsed?.kind !== 'tabard' ? (WORN_AGAIN.get(own) ?? []) : []),
    ...(set.useText ? useTextPrefixes(set.useText) : []),
  ];
  for (const prefix of prefixes) {
    const seasonId = prefix === null ? undefined : lookup.byPrefix.get(prefix);
    if (seasonId !== undefined) seasons.add(seasonId);
  }

  for (const label of set.description ? descriptionLabels(set.description) : []) {
    const seasonId = lookup.byLabel.get(label) ?? overallSeason(label, lookup);
    if (seasonId !== undefined) seasons.add(seasonId);
  }

  return [...seasons].sort((a, b) => a - b);
}

/**
 * Every set's seasons (`gladiatorSetSeasons`), and for a set that names none
 * itself, the seasons its prefix's other sets name in their descriptions. A
 * prefix no title carries is placed only that way: "Arsenal: Hateful
 * Gladiator's Weapons" names no season, but "Ensemble: Hateful Gladiator's
 * Plate Armor" says "Season 5". Keyed by set id.
 */
export function placeGladiatorSets(
  sets: readonly {
    id: number;
    name: string;
    description: string | null;
    useText?: string | null;
  }[],
  lookup: SeasonLookup,
): Map<number, number[]> {
  const placed = new Map(sets.map((set) => [set.id, gladiatorSetSeasons(set, lookup)] as const));

  const byPrefix = new Map<string, Set<number>>();
  for (const set of sets) {
    const prefix = gladiatorSet(set.name)?.prefix;
    if (!prefix || !set.description) continue;
    const seasons = byPrefix.get(prefix) ?? new Set<number>();
    for (const seasonId of placed.get(set.id) ?? []) seasons.add(seasonId);
    byPrefix.set(prefix, seasons);
  }

  for (const set of sets) {
    const prefix = gladiatorSet(set.name)?.prefix;
    const siblings = prefix ? byPrefix.get(prefix) : undefined;
    if (placed.get(set.id)?.length === 0 && siblings && siblings.size > 0) {
      placed.set(
        set.id,
        [...siblings].sort((a, b) => a - b),
      );
    }
  }

  return placed;
}

/** A bare "Season 13": the stored season of that overall number, if any. */
function overallSeason(label: string, lookup: SeasonLookup): number | undefined {
  const match = /^Season (\d+)$/.exec(label);
  const seasonId = match ? Number(match[1]) : undefined;
  return seasonId !== undefined && lookup.seasonIds.has(seasonId) ? seasonId : undefined;
}

function unique(pairs: readonly (readonly [string, number])[]): Map<string, number> {
  const found = new Map<string, number>();
  const clashing = new Set<string>();

  for (const [key, seasonId] of pairs) {
    const known = found.get(key);
    if (known !== undefined && known !== seasonId) clashing.add(key);
    found.set(key, seasonId);
  }
  for (const key of clashing) found.delete(key);

  return found;
}
