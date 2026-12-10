import { parseSeasonLabel } from '../rewards/season-achievements.js';

/** What is known of a PvP season to give it its expansion. */
export interface SeasonForExpansion {
  seasonId: number;
  /** Its label, "Battle for Azeroth Season 2"; null when nothing stored names it yet. */
  label: string | null;
}

/**
 * Each PvP season's expansion, in Blizzard's numbering (6 Legion … 11
 * Midnight), the one `mplus_seasons.expansionId` uses. A season's comes from:
 *
 * 1. `known`: the shipped seasons' own (`legacy-pvp-seasons.ts`, 1–26) and,
 *    from Raider.io, the Mythic+ season matched to it (`mplus_seasons.rewards.pvpSeasonId`);
 * 2. otherwise its label's expansion name, as another season's label carries
 *    it with a known expansion: "Battle for Azeroth Season 2" takes Battle for
 *    Azeroth Season 1's (7). That places the seasons no Mythic+ season was
 *    matched to (27–31), and a new season before its Mythic+ season is.
 *
 * Null when neither says. A name two expansions claim is left out rather than guessed.
 */
export function seasonExpansions(
  seasons: readonly SeasonForExpansion[],
  known: ReadonlyMap<number, number>,
): Map<number, number | null> {
  const byName = new Map<string, number>();
  const clashing = new Set<string>();
  for (const { seasonId, label } of seasons) {
    const expansionId = known.get(seasonId);
    const name = label ? parseSeasonLabel(label)?.expansion : undefined;
    if (expansionId === undefined || !name) continue;

    const claimed = byName.get(name);
    if (claimed !== undefined && claimed !== expansionId) clashing.add(name);
    byName.set(name, expansionId);
  }
  for (const name of clashing) byName.delete(name);

  return new Map(
    seasons.map(({ seasonId, label }) => {
      const name = label ? parseSeasonLabel(label)?.expansion : undefined;
      return [seasonId, known.get(seasonId) ?? (name ? byName.get(name) : undefined) ?? null];
    }),
  );
}

/**
 * The label in Blizzard's season name: "Player vs. Player (Midnight Season 2)"
 * → "Midnight Season 2". Null for any other name.
 */
export function labelOfSeasonName(name: string | null | undefined): string | null {
  const label = name ? /\(([^()]+ Season \d+)\)\s*$/.exec(name)?.[1] : undefined;
  return label ?? null;
}
