import type { MountFaction } from './mount.entity.js';

/** What the assignment needs of a mount: its id, side and (once placed) season. */
export interface ViciousMountRef {
  id: number;
  faction: MountFaction | null;
  seasonId: number | null;
}

/** Whether a mount from Blizzard's index is a Vicious mount, by its name. */
export function isViciousMount(name: string): boolean {
  return name.startsWith('Vicious ');
}

/**
 * Whether an item, by its name, can be the one that teaches the mount named
 * `mountName`: the same name, or the reins of it ("Reins of the Vicious War
 * Steed", "Horn of the Vicious War Wolf"). Blizzard's search matches words, so
 * it also serves every other "Vicious …" item.
 */
export function isMountItemName(mountName: string, itemName: string): boolean {
  return itemName === mountName || itemName.endsWith(` of the ${mountName}`);
}

/** A mount's item, or the items it can be when Blizzard cannot tell which. */
export interface MountItem {
  itemId: number | null;
  /** Empty unless `itemId` is null for want of telling the items apart. */
  itemCandidateIds: number[];
}

/**
 * The item of a mount among those named for it, once the items already stored
 * against other mounts are left out: the only one; else the only one that
 * requires the mount's side; else the only one that does not require the other
 * side. When that leaves more than one, `itemId` is null and those are the
 * candidates: an Alliance and a Horde mount share a name, and Blizzard serves
 * no faction on their items (every pair from Dragonflight on) and no link from
 * a mount to its item.
 */
export function pickMountItem(
  faction: MountFaction | null,
  candidates: readonly { id: number; faction: string | null }[],
): MountItem {
  const one = (itemId: number | null): MountItem => ({ itemId, itemCandidateIds: [] });
  if (candidates.length <= 1) return one(candidates[0]?.id ?? null);

  const own = candidates.filter((item) => item.faction !== null && item.faction === faction);
  if (own.length === 1) return one(own[0].id);

  const open = candidates.filter((item) => item.faction === null || item.faction === faction);
  if (open.length <= 1) return one(open[0]?.id ?? null);

  return { itemId: null, itemCandidateIds: open.map((item) => item.id).sort((a, b) => a - b) };
}

const FACTIONS: readonly MountFaction[] = ['ALLIANCE', 'HORDE'];

/**
 * The seasons of Vicious mounts the collection does not hold yet.
 *
 * Every season adds one pair, an Alliance and a Horde mount, and Blizzard
 * serves nothing that links a mount to its season. What it does serve is the
 * mount index, so a mount new to it is placed by these rules:
 *
 * - Seasons are filled in order, starting from the last one that has mounts
 *   (if it is still missing a side) up to the current season. A season takes
 *   the new mount of each side it is missing that is **closest by id** to the
 *   mounts of the season before it: Blizzard adds a season's mounts later than
 *   the last season's, and near them, though not always in order (Skyflayer
 *   is 2150 and 2211), so the nearest stands for the next.
 * - With the current season full, a new pair is the **next season's**: Blizzard
 *   adds it with the patch, before the season it belongs to starts.
 * - Anything left over waits for a later run. A new mount with no side is no
 *   season's pair (a Trading Post one, say), and is returned with `null`.
 *
 * Returns each mount placed, by id, with its season (or null).
 */
export function assignViciousMounts(
  stored: readonly ViciousMountRef[],
  candidates: readonly Omit<ViciousMountRef, 'seasonId'>[],
  currentSeasonId: number,
): Map<number, number | null> {
  const placed = new Map<number, number | null>();
  const bySeason = new Map<number, ViciousMountRef[]>();
  for (const mount of stored) {
    if (mount.seasonId === null) continue;
    bySeason.set(mount.seasonId, [...(bySeason.get(mount.seasonId) ?? []), mount]);
  }

  const remaining = [];
  for (const candidate of candidates) {
    if (candidate.faction === null) placed.set(candidate.id, null);
    else remaining.push(candidate);
  }

  // Without a season to measure from, nothing can be placed: the shipped
  // seasons are written first, so this is only an empty collection.
  const seasons = [...bySeason.keys()];
  if (seasons.length === 0) return placed;

  const nextSeasonId = currentSeasonId + 1;

  for (
    let seasonId = Math.max(...seasons);
    seasonId <= nextSeasonId && remaining.length > 0;
    seasonId++
  ) {
    // A season only takes the next season's pair once the current one is full.
    if (seasonId === nextSeasonId && !isFull(bySeason.get(currentSeasonId))) break;

    const own = bySeason.get(seasonId) ?? [];
    const reference = own.length > 0 ? own : previousPair(bySeason, seasonId);

    for (const faction of FACTIONS) {
      if (own.some((mount) => mount.faction === faction)) continue;

      const pick = closest(
        remaining.filter((mount) => mount.faction === faction),
        reference.map((mount) => mount.id),
      );
      if (!pick) continue;

      remaining.splice(remaining.indexOf(pick), 1);
      own.push({ ...pick, seasonId });
      placed.set(pick.id, seasonId);
    }

    if (own.length > 0) bySeason.set(seasonId, own);
  }

  return placed;
}

function isFull(pair: readonly ViciousMountRef[] | undefined): boolean {
  return FACTIONS.every((faction) => pair?.some((mount) => mount.faction === faction));
}

/** The mounts of the latest season before `seasonId` that has any. */
function previousPair(
  bySeason: ReadonlyMap<number, ViciousMountRef[]>,
  seasonId: number,
): ViciousMountRef[] {
  const before = [...bySeason.keys()].filter((season) => season < seasonId);

  return before.length > 0 ? bySeason.get(Math.max(...before))! : [];
}

/** The candidate nearest by id to any of `reference`, the lower id on a tie. */
function closest<T extends { id: number }>(
  candidates: readonly T[],
  reference: readonly number[],
): T | undefined {
  const distance = (id: number) => Math.min(...reference.map((ref) => Math.abs(id - ref)));

  return [...candidates].sort((a, b) => distance(a.id) - distance(b.id) || a.id - b.id)[0];
}
