import type {
  GameDataAchievement,
  GameDataAchievementCategory,
  GameDataMount,
} from '../blizzard/schemas/game-data.schema.js';
import { ELITE_DESCRIPTION, type GameTables, type MountRow } from './game-tables.js';
import { KNOWN_PVP_SEASONS, parseSeasonLabel, type PvpSeasonIdentity } from './pvp-seasons.js';
import type { MplusRewardTier, RewardMount, RewardSet } from './reward-catalogue.entity.js';
import type { MplusCatalogueSeason, PvpCatalogueSeason } from './reward-catalogue.schema.js';

/**
 * Builds catalogue seasons out of the game's tables and Blizzard's Game Data
 * API. Shared by the running service, which builds every season the seed file
 * does not have, and by `npm run rewards:generate`, which writes the seed:
 * one set of rules, whichever runs them.
 *
 * Every Blizzard read goes through `RewardSources`, so each caller brings its
 * own client — the service its quota-charged one, the generator a plain fetch.
 */
export interface RewardSources {
  /** Null when Blizzard does not know the mount. */
  mount(mountId: number): Promise<GameDataMount | null>;
  /** The render's url, or null when there is none. */
  creatureDisplayImage(displayId: number): Promise<string | null>;
  achievementCategory(categoryId: number): Promise<GameDataAchievementCategory | null>;
  achievement(achievementId: number): Promise<GameDataAchievement | null>;
}

/** A built season, with what a person should look at. */
export type Built<T> = T & { notes: string[] };

/** Blizzard's "Dungeons" achievement category, where every Mythic+ season achievement sits. */
export const DUNGEON_ACHIEVEMENT_CATEGORY = 15272;

const CLASSES = [
  'Warrior',
  'Paladin',
  'Hunter',
  'Rogue',
  'Priest',
  'Death Knight',
  'Shaman',
  'Mage',
  'Warlock',
  'Monk',
  'Druid',
  'Demon Hunter',
  'Evoker',
];

/** Classes by the game's class mask: bit n-1 for class id n. */
export function classesIn(mask: number): { id: number; name: string }[] {
  return CLASSES.flatMap((name, index) => (mask & (1 << index) ? [{ id: index + 1, name }] : []));
}

// ---------------------------------------------------------------------- mounts

async function describeMount(
  row: MountRow,
  achievement: { id: number; name: string } | null,
  sources: RewardSources,
): Promise<RewardMount> {
  const detail = await sources.mount(row.id);
  const displayId = detail?.creature_displays[0]?.id ?? null;
  const faction = detail?.faction?.type;

  return {
    mountId: row.id,
    name: row.name,
    spellId: row.spellId,
    faction: faction === 'ALLIANCE' || faction === 'HORDE' ? faction : null,
    achievementId: achievement?.id ?? null,
    achievementName: achievement?.name ?? null,
    creatureDisplayId: displayId,
    image: displayId ? await sources.creatureDisplayImage(displayId) : null,
  };
}

// ------------------------------------------------------------------------- PvP

/**
 * Who a season is: from the known list, or — for a season newer than it — from
 * Blizzard's season name ("Midnight Season 3") and the Gladiator mount the
 * game's mount table says that season's Gladiator achievement awards, whose
 * name carries the season's prefix ("Twilight Gladiator's Goredrake").
 *
 * Null while the game data does not have the season's Gladiator mount yet.
 */
export function identifyPvpSeason(
  seasonId: number,
  seasonName: string | undefined,
  tables: GameTables,
): PvpSeasonIdentity | null {
  const known = KNOWN_PVP_SEASONS.find((entry) => entry.seasonId === seasonId);
  if (known) return known;

  const label = parseSeasonLabel(seasonName);
  if (!label) return null;

  const achievement = `Achievement: Gladiator: ${label.expansion} Season ${label.expansionSeason}`;
  const mount = tables.mounts.find(
    (row) => row.source.startsWith(achievement) && row.name.includes(" Gladiator's "),
  );
  if (!mount) return null;

  return { seasonId, ...label, prefix: mount.name.slice(0, mount.name.indexOf(" Gladiator's ")) };
}

/** Armour sets only: the tabard, cloak and weapon arsenals are not class sets. */
const isArmourSet = (name: string) => !/Tabard|Cloak|Arsenal|Weapons|Shield/i.test(name);

function setsFor(identity: PvpSeasonIdentity, tables: GameTables, notes: string[]): RewardSet[] {
  const named =
    identity.prefix === 'Gladiator' ? "Gladiator's " : `${identity.prefix} Gladiator's `;
  const matching = tables.transmogSets.filter(
    (set) => set.name.startsWith(named) && isArmourSet(set.name),
  );
  // Rows that name no class are leftovers beside the real sets in several
  // seasons; they count only where nothing else is there.
  const classed = matching.filter((set) => set.classMask !== 0);
  const candidates = classed.length > 0 ? classed : matching;
  const elite = candidates.filter((set) => set.descriptionId === ELITE_DESCRIPTION);

  if (candidates.length === 0) {
    notes.push(`No transmog sets are named "${named.trim()}"; add the class sets by hand.`);
    return [];
  }
  if (elite.length === 0) {
    notes.push('No set is marked Elite; the Gladiator sets are listed instead.');
  }

  // One set per class mask: its Elite set where it has one, otherwise its
  // Gladiator set (Cataclysm's Druid has no Elite row). Where several remain
  // (a set per rank), the lowest id is kept: the game lists them in rank order.
  const byMask = new Map<number, (typeof candidates)[number]>();
  for (const set of [...candidates].sort(
    (a, b) =>
      Number(b.descriptionId === ELITE_DESCRIPTION) -
        Number(a.descriptionId === ELITE_DESCRIPTION) || a.id - b.id,
  )) {
    if (!byMask.has(set.classMask)) byMask.set(set.classMask, set);
  }

  return [...byMask.values()]
    .map((set) => {
      const classes = classesIn(set.classMask);
      if (classes.length === 0) notes.push(`Set ${set.id} "${set.name}" names no class.`);

      return {
        transmogSetId: set.id,
        name: set.name,
        elite: set.descriptionId === ELITE_DESCRIPTION,
        classes,
        itemIds: [...new Set(tables.itemsBySet.get(set.id) ?? [])].sort((a, b) => a - b),
      };
    })
    .sort((a, b) => (a.classes[0]?.id ?? 99) - (b.classes[0]?.id ?? 99));
}

export async function buildPvpSeason(
  identity: PvpSeasonIdentity,
  tables: GameTables,
  sources: RewardSources,
): Promise<Built<PvpCatalogueSeason>> {
  const notes: string[] = [];
  const label = `${identity.expansion} Season ${identity.expansionSeason}`;

  // The Gladiator mount, by name; its achievement is the one its source names.
  const mountRows = tables.mounts
    .filter((row) =>
      identity.mount
        ? row.name === identity.mount
        : row.name.startsWith(`${identity.prefix} Gladiator's `),
    )
    .sort((a, b) => a.id - b.id);
  let gladiatorMount: RewardMount | null = null;

  if (mountRows.length === 0) {
    notes.push(`No Gladiator mount found for "${identity.prefix}"; add it by hand.`);
  } else {
    if (mountRows.length > 1) {
      notes.push(
        `Several mounts match (${mountRows.map((row) => row.id).join(', ')}); kept ${mountRows[0].id}.`,
      );
    }
    const row = mountRows[0];
    const achievementName = /^Achievement: (.+?)(?: \/|$)/.exec(row.source)?.[1];
    const achievement = achievementName
      ? tables.achievements.find((entry) => entry.name === achievementName)
      : undefined;
    gladiatorMount = await describeMount(row, achievement ?? null, sources);
  }

  // The Vicious mounts: a pair per season, from Shadowlands on.
  const viciousMounts: RewardMount[] = [];
  const seasonSource = `PvP: ${identity.expansion}: Season ${identity.expansionSeason} `;
  for (const row of tables.mounts
    .filter((row) => row.name.startsWith('Vicious ') && `${row.source} `.includes(seasonSource))
    .sort((a, b) => a.id - b.id)) {
    viciousMounts.push(await describeMount(row, null, sources));
  }

  return {
    seasonId: identity.seasonId,
    expansion: identity.expansion,
    expansionSeason: identity.expansionSeason,
    name: label,
    prefix: identity.prefix,
    gladiatorMount,
    viciousMounts,
    sets: setsFor(identity, tables, notes),
    notes,
  };
}

/**
 * Whether a season built at runtime has everything a season of its era should:
 * its Gladiator mount and sets, and (Shadowlands on) its Vicious pair.
 * One that does not is built again on the next pass.
 */
export function isCompletePvpSeason(season: PvpCatalogueSeason): boolean {
  return (
    season.gladiatorMount !== null && season.sets.length > 0 && season.viciousMounts.length >= 2
  );
}

// --------------------------------------------------------------------- Mythic+

/** Raider.io's expansion slugs in `mplus_seasons` slugs, to Blizzard's names. */
export const MPLUS_EXPANSIONS: Readonly<Record<string, string>> = {
  bfa: 'Battle for Azeroth',
  sl: 'Shadowlands',
  df: 'Dragonflight',
  tww: 'The War Within',
  mn: 'Midnight',
};

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  One: 1,
  Two: 2,
  Three: 3,
  Four: 4,
  Five: 5,
  Six: 6,
};

const TIER_ORDER: MplusRewardTier[] = [
  'explorer',
  'conqueror',
  'master',
  'hero',
  'legend',
  'myth',
  'title',
  'champion',
];

/**
 * A Mythic+ season achievement's expansion, season and tier, by its name.
 *
 * "Midnight Keystone Master: Season 2", "Battle for Azeroth Keystone Master:
 * Season Four", "Umbral Hero: Midnight Season 1", "Umbral Champion: Midnight
 * Season 1". Null for any other dungeon achievement.
 */
export function readMplusAchievement(
  name: string,
): { expansion: string; expansionSeason: number; tier: MplusRewardTier } | null {
  const number = (value: string) => NUMBER_WORDS[value] ?? Number(value);

  const keystone =
    /^(.+) Keystone (Explorer|Conqueror|Master|Hero|Legend|Myth): Season (\d+|[A-Z][a-z]+)$/.exec(
      name,
    );
  if (keystone && Number.isFinite(number(keystone[3]))) {
    return {
      expansion: keystone[1],
      expansionSeason: number(keystone[3]),
      tier: keystone[2].toLowerCase() as MplusRewardTier,
    };
  }

  const titled = /^\S+ (Hero|Champion): (.+) Season (\d+|[A-Z][a-z]+)$/.exec(name);
  if (titled && Number.isFinite(number(titled[3]))) {
    return {
      expansion: titled[2],
      expansionSeason: number(titled[3]),
      tier: titled[1] === 'Hero' ? 'title' : 'champion',
    };
  }

  return null;
}

/**
 * Whether an `mplus_seasons` slug can have season achievements: `season-mn-2`
 * can, Legion's `season-7.3.0` cannot (Legion had none), and neither can
 * Battle for Azeroth's first three seasons, which awarded nothing.
 */
export function mayHaveMplusRewards(slug: string): boolean {
  const match = /^season-([a-z]+)-(\d+)$/.exec(slug);
  if (!match) return false;

  return !(match[1] === 'bfa' && Number(match[2]) < 4);
}

/**
 * The slug for an expansion name and season.
 *
 * An expansion newer than `MPLUS_EXPANSIONS` has a Raider.io code nothing here
 * knows. When exactly one such code is wanted, an expansion name nothing here
 * knows either is taken to be it: there is only ever one new expansion.
 */
function slugFor(
  expansion: string,
  expansionSeason: number,
  wanted: ReadonlySet<string> | null,
): string | null {
  const known = Object.entries(MPLUS_EXPANSIONS).find(([, name]) => name === expansion)?.[0];
  if (known) return `season-${known}-${expansionSeason}`;

  const unknownCodes = new Set(
    [...(wanted ?? [])].flatMap((slug) => {
      const code = /^season-([a-z]+)-\d+$/.exec(slug)?.[1];
      return code && !MPLUS_EXPANSIONS[code] ? [code] : [];
    }),
  );

  return unknownCodes.size === 1 ? `season-${[...unknownCodes][0]}-${expansionSeason}` : null;
}

/**
 * Every Mythic+ season with rewards, from Blizzard's dungeon achievements.
 *
 * `wanted` limits which seasons are read (by slug); null reads all of them. An
 * achievement is fetched only when its name places it in a wanted season, so
 * one season costs the category plus its handful of achievements.
 */
export async function buildMplusSeasons(
  sources: RewardSources,
  tables: GameTables,
  wanted: ReadonlySet<string> | null,
): Promise<Built<MplusCatalogueSeason>[]> {
  const category = await sources.achievementCategory(DUNGEON_ACHIEVEMENT_CATEGORY);
  const seasons = new Map<string, Built<MplusCatalogueSeason>>();

  for (const entry of category?.achievements ?? []) {
    const read = readMplusAchievement(entry.name);
    if (!read) continue;

    const slug = slugFor(read.expansion, read.expansionSeason, wanted);
    if (!slug || (wanted && !wanted.has(slug))) continue;

    const achievement = await sources.achievement(entry.id);
    const description = achievement?.reward_description;
    if (!achievement || !description) continue;

    const season = seasons.get(slug) ?? {
      slug,
      expansion: read.expansion,
      expansionSeason: read.expansionSeason,
      name: `${read.expansion} Season ${read.expansionSeason}`,
      rewards: [],
      notes: [],
    };
    seasons.set(slug, season);

    let mount: RewardMount | null = null;
    let item: { id: number; name: string } | null = null;
    const rewardItem = achievement.reward_item;

    if (rewardItem) {
      const mountName = /Mount: ([^&]+)/.exec(description)?.[1].trim();
      const row = tables.mounts.find(
        (candidate) => candidate.name === rewardItem.name || candidate.name === mountName,
      );

      if (row) mount = await describeMount(row, { id: entry.id, name: entry.name }, sources);
      else if (mountName) season.notes.push(`"${entry.name}" rewards a mount not found by name.`);
      else item = { id: rewardItem.id, name: rewardItem.name };
    }

    season.rewards.push({
      achievementId: entry.id,
      achievementName: entry.name,
      tier: read.tier,
      description,
      title: /Title: ([^&]+)/.exec(description)?.[1].trim() ?? null,
      mount,
      item,
    });
  }

  for (const season of seasons.values()) {
    season.rewards.sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier));
  }

  const order = Object.values(MPLUS_EXPANSIONS);
  return [...seasons.values()].sort(
    (a, b) =>
      order.indexOf(a.expansion) - order.indexOf(b.expansion) ||
      a.expansionSeason - b.expansionSeason,
  );
}
