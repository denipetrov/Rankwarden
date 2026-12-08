import { seasonLabelOf } from '../rewards/season-achievements.js';

/**
 * Reading Blizzard's PvP Gladiator sets out of its item data.
 *
 * Blizzard sells each season's rated set as one item, an ensemble named
 * "Ensemble: [Elite ]<Prefix> Gladiator's <Piece>":
 *
 * - **Gladiator sets**, every season since the first: "Ensemble: Gladiator's
 *   Plate Armor" (season 1, the one with no prefix), "Ensemble: Tyrannical
 *   Gladiator's Plate Armor", "Ensemble: Cruel Gladiator's Satin Armor".
 * - **Elite sets**, the rated look on top, in Legion and since Dragonflight:
 *   "Ensemble: Elite Cruel Gladiator's Satin Armor".
 *
 * The honor sets ("Combatant's", "Aspirant's") are not Gladiator sets. Two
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

/** The word Blizzard's search matches every ensemble by. */
export const ENSEMBLE_SEARCH = 'Ensemble:';

const GLADIATOR_SET = /^Ensemble: (Elite )?(?:(.+?) )?Gladiator's /;

/** What a Gladiator set's name says of it. */
export interface GladiatorSetName {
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
 * What a Gladiator set's name says of it, or null for any other ensemble:
 * "Ensemble: Elite Cruel Gladiator's Satin Armor" → Elite, "Cruel";
 * "Ensemble: Gladiator's Plate Armor" → not Elite, no prefix.
 */
export function gladiatorSet(name: string): GladiatorSetName | null {
  const match = GLADIATOR_SET.exec(name);
  return match ? { elite: match[1] !== undefined, prefix: match[2] ?? null } : null;
}

/** A season's prefix, from one of its titles: "Cruel Gladiator" → "Cruel"; the plain title has none. */
export function gladiatorPrefix(title: string): string | null {
  return /^(.+) Gladiator$/.exec(title)?.[1] ?? null;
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
 * A key two seasons claim is left out rather than guessed.
 */
export function seasonLookup(seasons: readonly SeasonNames[]): SeasonLookup {
  const byPrefix = unique(
    seasons.flatMap(({ seasonId, titles }) =>
      titles.flatMap((title) => {
        const prefix = gladiatorPrefix(title);
        return prefix ? [[prefix, seasonId] as const] : [];
      }),
    ),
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
 * and every one its description names. Empty while none of them is stored,
 * and for an ensemble that names no season ("Ensemble: Gladiator's Ragged
 * Armor", no description).
 */
export function gladiatorSetSeasons(
  set: { name: string; description: string | null },
  lookup: SeasonLookup,
): number[] {
  const seasons = new Set<number>();
  const prefix = gladiatorSet(set.name)?.prefix;
  const fromPrefix = prefix ? lookup.byPrefix.get(prefix) : undefined;
  if (fromPrefix !== undefined) seasons.add(fromPrefix);

  for (const label of set.description ? descriptionLabels(set.description) : []) {
    const seasonId = lookup.byLabel.get(label) ?? overallSeason(label, lookup);
    if (seasonId !== undefined) seasons.add(seasonId);
  }

  return [...seasons].sort((a, b) => a - b);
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
