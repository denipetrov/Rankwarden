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
 * artifacts), and Elite ones since Dragonflight. The honor sets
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
 * is the stored season of that number when no label matches.
 */

/** The words Blizzard's search matches every ensemble and every arsenal by. */
export const GEAR_SEARCHES = ['Ensemble:', 'Arsenal:'] as const;

const GLADIATOR_SET = /^(Ensemble|Arsenal): (Elite )?(?:(.+?) )?Gladiator's /;

/** What a Gladiator set's name says of it. */
export interface GladiatorSetName {
  /** An ensemble's armor, or an arsenal's weapons. */
  kind: 'armor' | 'weapons';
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
}

/** Season ids by prefix and by label, and every stored season, to place sets with. */
export interface SeasonLookup {
  byPrefix: ReadonlyMap<string, number>;
  byLabel: ReadonlyMap<string, number>;
  seasonIds: ReadonlySet<number>;
}

/**
 * What a Gladiator set's name says of it, or null for any other item:
 * "Ensemble: Elite Cruel Gladiator's Satin Armor" → armor, Elite, "Cruel";
 * "Arsenal: Gladiator's Weapons" → weapons, not Elite, no prefix.
 */
export function gladiatorSet(name: string): GladiatorSetName | null {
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
  if (kind === 'weapons') return elite ? 'elite-weapons' : 'gladiator-weapons';
  return elite ? 'elite-set' : 'gladiator-set';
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
  const byLabel = unique(
    seasons.flatMap(({ seasonId, names }) => {
      const label = seasonLabelOf(names);
      return label ? [[label, seasonId] as const] : [];
    }),
  );

  return { byPrefix, byLabel, seasonIds: new Set(seasons.map(({ seasonId }) => seasonId)) };
}

/**
 * Every season a set was earned in, oldest first: the one its prefix names,
 * every one whose set its Use text names, and every one its description
 * names. Empty while none of them is stored, and for an item that names no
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
  const prefixes = [
    gladiatorSet(set.name)?.prefix ?? null,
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
