import type { Achievement, AchievementRef } from '../blizzard/schemas/achievement.schema.js';
import type { SeasonAchievement } from './season-achievement.entity.js';

/**
 * Selecting a season's achievements out of Blizzard's own data.
 *
 * Blizzard links a PvP season to its title achievements (the season's reward
 * index) but nothing links a season to the rest of its achievements, and its
 * Mythic+ season record names nothing at all. What ties them together is the
 * season label Blizzard puts in every such achievement's name: "Venomous
 * Gladiator: Midnight Season 2", "Gladiator: Midnight Season 2", "Midnight
 * Keystone Master: Season 2". The label is read from the season's own title
 * achievements, never written down here.
 */

/** "Midnight Season 2" → Midnight, 2. Null for a label of another form. */
export function parseSeasonLabel(label: string): { expansion: string; season: number } | null {
  const match = /^(.+) Season (\d+)$/.exec(label);
  return match ? { expansion: match[1], season: Number(match[2]) } : null;
}

/**
 * The season label shared by a season's title achievements: the part after
 * the last ": " that most of them carry and that reads as "<expansion> Season
 * <n>". "Hero of the Horde: Venomous" carries none and is outvoted.
 */
export function seasonLabelOf(names: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const name of names) {
    const at = name.lastIndexOf(': ');
    const label = at >= 0 ? name.slice(at + 2) : '';
    if (parseSeasonLabel(label)) counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  let best: string | null = null;
  for (const [label, count] of counts) {
    if (best === null || count > (counts.get(best) ?? 0)) best = label;
  }

  return best;
}

/**
 * A PvP season's achievements: those in its titles' category that carry its
 * label, and the titles themselves (some, like "Hero of the Horde: Venomous",
 * carry only the season's prefix).
 */
export function pvpSeasonAchievements(
  category: readonly AchievementRef[],
  label: string,
  titles: readonly AchievementRef[],
): AchievementRef[] {
  const selected = new Map<number, AchievementRef>();
  for (const entry of category) {
    if (entry.name.endsWith(`: ${label}`)) selected.set(entry.id, entry);
  }
  for (const entry of titles) selected.set(entry.id, entry);

  return [...selected.values()].sort((a, b) => a.id - b.id);
}

/**
 * A Mythic+ season's candidate achievements, out of Blizzard's achievement
 * index.
 *
 * - `keystone`: the season's "<expansion> Keystone …: Season <n>" achievements.
 *   Where the expansion numbers its seasons ("Season 2"), the number is read
 *   from the name, as the label's is: a one-off keystone achievement then
 *   matches its own number or none, and moves nothing. Older expansions spell
 *   the season as a word ("Season Four"), which nothing in Blizzard's data
 *   translates, so those spellings are ranked by the earliest achievement id
 *   carrying each — Blizzard adds a season's achievements as the season comes —
 *   and the n-th is season n. Only word spellings are ranked, so a numbered
 *   one-off cannot take a place among them.
 * - `labelled`: anything else ending in the label ("Venomous Hero: Midnight
 *   Season 2"). The PvP season's achievements end in it too, so the caller
 *   keeps only those in the keystone achievements' own category.
 */
export function mplusSeasonCandidates(
  index: readonly AchievementRef[],
  label: string,
): { keystone: AchievementRef[]; labelled: AchievementRef[] } {
  const parsed = parseSeasonLabel(label);
  if (!parsed) return { keystone: [], labelled: [] };

  const prefix = `${parsed.expansion} Keystone `;
  const numbered: AchievementRef[] = [];
  const bySpelling = new Map<string, AchievementRef[]>();
  for (const entry of index) {
    if (!entry.name.startsWith(prefix)) continue;
    const spelling = /: Season (\S+)$/.exec(entry.name)?.[1];
    if (!spelling) continue;
    if (/^\d+$/.test(spelling)) {
      if (Number(spelling) === parsed.season) numbered.push(entry);
    } else {
      bySpelling.set(spelling, [...(bySpelling.get(spelling) ?? []), entry]);
    }
  }

  const ranked = [...bySpelling.values()].sort(
    (a, b) => Math.min(...a.map((e) => e.id)) - Math.min(...b.map((e) => e.id)),
  );
  const keystone = (numbered.length > 0 ? numbered : (ranked[parsed.season - 1] ?? [])).sort(
    (a, b) => a.id - b.id,
  );
  const keystoneIds = new Set(keystone.map((entry) => entry.id));
  const labelled = index
    .filter((entry) => entry.name.endsWith(`: ${label}`) && !keystoneIds.has(entry.id))
    .sort((a, b) => a.id - b.id);

  return { keystone, labelled };
}

/**
 * One entry per reward. Blizzard keeps a faction's copy of some achievements
 * ("Fearless Combatant" is 11003 for the Alliance and 11004 for the Horde) with
 * the same name and reward; the first (lowest id) stands for both. Entries that
 * differ in name — "Hero of the Alliance" and "Hero of the Horde" — are kept.
 */
export function distinctRewards(entries: readonly SeasonAchievement[]): SeasonAchievement[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const key = JSON.stringify([
      entry.name,
      entry.reward,
      entry.title,
      entry.mount?.id ?? null,
      entry.item?.id ?? null,
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The title Blizzard's reward text names: "Seasonal Character Title: Gladiator" → Gladiator. */
export function titleIn(reward: string): string | null {
  return /Title: (.+)$/.exec(reward)?.[1].trim() || null;
}

/**
 * An achievement as stored, or null when it awards nothing. The mount is the
 * one Blizzard's mount index lists under the reward item's name; its model and
 * image are filled in by the caller, from the mount's own record.
 */
export function toSeasonAchievement(
  achievement: Achievement,
  mountsByName: ReadonlyMap<string, number>,
): SeasonAchievement | null {
  const reward = achievement.reward_description?.trim();
  if (!reward) return null;

  const item = achievement.reward_item ?? null;
  const mountId = item ? mountsByName.get(item.name) : undefined;

  return {
    achievementId: achievement.id,
    name: achievement.name,
    reward,
    title: titleIn(reward),
    mount:
      item && mountId !== undefined
        ? { id: mountId, name: item.name, creatureDisplayId: null, image: null }
        : null,
    item: item ? { id: item.id, name: item.name } : null,
  };
}
