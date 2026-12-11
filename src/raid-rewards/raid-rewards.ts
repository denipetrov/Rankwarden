import type { AchievementRef } from '../blizzard/schemas/achievement.schema.js';
import { isMountItemName } from '../mounts/vicious-mounts.js';
import type { RaidFeat, RaidFeatKind } from './raid-rewards.entity.js';

/**
 * Matching Raider.io's raids to Blizzard's data, by name only: neither serves
 * the other's ids. No raid, boss or achievement is named here; only the
 * shapes of Blizzard's own names are.
 */

/** Lowercase, one kind of apostrophe and of space: how two spellings of a name are compared. */
export function normalizeName(name: string): string {
  return name
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u2018\u2019`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether Raider.io's name `ours` is Blizzard's `theirs`: the same; the same
 * after a prefix of its own ("Fated Castle Nathria" is "Castle Nathria",
 * "Awakened Eranog" is "Eranog"); or Blizzard's without the epithet it adds
 * after a comma ("Dimensius" is "Dimensius, the All-Devouring").
 */
export function namesMatch(ours: string, theirs: string): boolean {
  const a = normalizeName(ours);
  const b = normalizeName(theirs);

  return a === b || a.endsWith(` ${b}`) || b.startsWith(`${a}, `);
}

/**
 * The Adventure Guide raids a raid is: those its name matches; else, for a
 * tier Raider.io lists as one raid, those whose bosses are all among its own.
 * `instances` need their encounters only for the second.
 */
export function journalInstancesFor(
  raid: { name: string; encounters: readonly { name: string }[] },
  instances: readonly { id: number; name: string; encounters?: readonly { name: string }[] }[],
): number[] {
  const byName = instances.filter((instance) => namesMatch(raid.name, instance.name));
  if (byName.length > 0) return byName.map((instance) => instance.id);

  return instances
    .filter(
      (instance) =>
        (instance.encounters?.length ?? 0) > 0 &&
        instance.encounters!.every((boss) =>
          raid.encounters.some((ours) => namesMatch(ours.name, boss.name)),
        ),
    )
    .map((instance) => instance.id);
}

/**
 * Whether an achievement is a raid's: its name or description names the raid
 * ("Mythic: Liberation of Undermine", "Defeat Ula'tek in the Venomous Abyss on
 * Mythic difficulty"). Compared without a leading "The", which Blizzard writes
 * either way.
 */
export function namesRaid(
  achievement: { name: string; description?: string | null },
  raidNames: readonly string[],
): boolean {
  const text = normalizeName(`${achievement.name} ${achievement.description ?? ''}`);

  return raidNames.some((name) => text.includes(normalizeName(name).replace(/^the /, '')));
}

const FEATS: readonly [RegExp, RaidFeatKind][] = [
  [/^Ahead of the Curve: (.+)$/, 'ahead-of-the-curve'],
  [/^Cutting Edge: (.+)$/, 'cutting-edge'],
];

/** A raid's Ahead of the Curve and Cutting Edge achievements, out of the achievement index, by its bosses' names. */
export function raidFeats(
  index: readonly AchievementRef[],
  bossNames: readonly string[],
): RaidFeat[] {
  const feats: RaidFeat[] = [];
  for (const entry of index) {
    for (const [pattern, kind] of FEATS) {
      const boss = pattern.exec(entry.name)?.[1];
      // Blizzard's names on both sides: the same name, not one ending in it
      // ("The Eye of the Jailer" is not "The Jailer").
      if (boss && bossNames.some((name) => normalizeName(name) === normalizeName(boss))) {
        feats.push({ achievementId: entry.id, name: entry.name, kind, encounterName: boss });
      }
    }
  }

  return feats.sort((a, b) => a.achievementId - b.achievementId);
}

/**
 * The mount an item teaches: the only one named as the item's Use spell
 * ("Living Infernal Core" teaches "Felblaze Infernal"); else, for an item whose
 * spell Blizzard does not name, the only one the item itself is named as (the
 * same, or the reins of it).
 */
export function mountOfItem(
  item: { name: string; spellNames: readonly string[] },
  mounts: readonly AchievementRef[],
): number | null {
  const only = (matching: readonly AchievementRef[]) => {
    const ids = new Set(matching.map((mount) => mount.id));
    return ids.size === 1 ? [...ids][0] : null;
  };
  const spells = new Set(item.spellNames.map(normalizeName));
  if (spells.size > 0) {
    const bySpell = only(mounts.filter((mount) => spells.has(normalizeName(mount.name))));
    if (bySpell !== null) return bySpell;
  }

  return only(mounts.filter((mount) => isMountItemName(mount.name, item.name)));
}

/** Whether every region the raid ran in has closed it. A running raid's end is a placeholder years ahead. */
export function raidHasEnded(ends: Partial<Record<string, Date>>, now: Date): boolean {
  const dates = Object.values(ends).filter((date): date is Date => date instanceof Date);

  return dates.length > 0 && dates.every((date) => date.getTime() <= now.getTime());
}
