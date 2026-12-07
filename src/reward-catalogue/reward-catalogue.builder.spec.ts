import { describe, expect, it } from 'vitest';

import { buildGameTables, parseCsv, plainSource, type CsvRow } from './game-tables.js';
import { parseSeasonLabel } from './pvp-seasons.js';
import {
  buildMplusSeasons,
  buildPvpSeason,
  classesIn,
  identifyPvpSeason,
  isCompletePvpSeason,
  mayHaveMplusRewards,
  readMplusAchievement,
  type RewardSources,
} from './reward-catalogue.builder.js';

const ELITE = 3859;
const RANK = 13301;

const mount = (ID: number, Name_lang: string, SourceText_lang: string) => ({
  ID: String(ID),
  Name_lang,
  SourceText_lang,
  SourceSpellID: String(ID * 10),
});
const set = (ID: number, Name_lang: string, ClassMask: number, description = 0) => ({
  ID: String(ID),
  Name_lang,
  ClassMask: String(ClassMask),
  ItemNameDescriptionID: String(description),
});

/** A small slice of the game tables: one modern season, one Cataclysm season. */
function tables(extra: { Mount?: CsvRow[]; TransmogSet?: CsvRow[] } = {}) {
  return buildGameTables({
    Mount: [
      mount(
        2821,
        "Venomous Gladiator's Goredrake",
        '|cFFFFD200Achievement: |rGladiator: Midnight Season 2|n|cFFFFD200Category: |rPlayer vs. Player',
      ),
      mount(3002, 'Vicious Lightbloom Boar', '|cFFFFD200PvP:|r Midnight: Season 2|nRated Arena'),
      mount(3003, 'Vicious Lightbloom Boar', '|cFFFFD200PvP:|r Midnight: Season 2|nRated Arena'),
      mount(2793, 'Vicious Snaplizard', '|cFFFFD200PvP:|r Midnight: Season 1|nRated Arena'),
      mount(424, "Vicious Gladiator's Twilight Drake", '|cFFFFD200Legacy|r'),
      mount(
        3063,
        'Breath of Blight',
        '|cFFFFD200Achievement: |rMidnight Keystone Master: Season Two',
      ),
      ...(extra.Mount ?? []),
    ],
    Achievement: [
      { ID: '62930', Title_lang: 'Gladiator: Midnight Season 2', Reward_lang: 'Title' },
    ],
    TransmogSet: [
      set(5732, "Venomous Gladiator's Plate Armor", 1, RANK),
      set(5733, "Venomous Gladiator's Plate Armor", 1, ELITE),
      set(5789, "Venomous Gladiator's Chain Armor", 4, ELITE),
      set(5790, "Venomous Gladiator's Chain Armor", 4, ELITE),
      set(5900, "Venomous Gladiator's Tabard", 0),
      set(5901, "Venomous Gladiator's Silk Armor", 0, RANK),
      set(627, "Vicious Gladiator's Plate Armor", 1, ELITE),
      set(757, "Vicious Gladiator's Dragonhide Armor", 1024, RANK),
      ...(extra.TransmogSet ?? []),
    ],
    TransmogSetItem: [
      { TransmogSetID: '5733', ItemModifiedAppearanceID: '1', Flags: '1' },
      { TransmogSetID: '5733', ItemModifiedAppearanceID: '2', Flags: '0' },
      { TransmogSetID: '5733', ItemModifiedAppearanceID: '2', Flags: '0' },
      { TransmogSetID: '5733', ItemModifiedAppearanceID: '3', Flags: '1' },
      // An appearance the tables do not have: left out.
      { TransmogSetID: '5733', ItemModifiedAppearanceID: '4', Flags: '1' },
    ],
    ItemModifiedAppearance: [
      { ID: '1', ItemID: '270002', ItemAppearanceID: '10' },
      { ID: '2', ItemID: '270001', ItemAppearanceID: '11' },
      { ID: '3', ItemID: '270003', ItemAppearanceID: '11' },
      { ID: '4', ItemID: '270004', ItemAppearanceID: '99' },
    ],
    ItemAppearance: [
      // Chest, with no icon in the game data.
      { ID: '10', DisplayType: '3', ItemDisplayInfoID: '730378', DefaultIconFileDataID: '0' },
      // Head.
      { ID: '11', DisplayType: '0', ItemDisplayInfoID: '731372', DefaultIconFileDataID: '7515797' },
    ],
  });
}

/** Blizzard, as far as the builder asks: every mount known, faction by id. */
function sources(
  achievements: Record<number, { name: string; reward?: string; item?: string }> = {},
) {
  const asked: string[] = [];
  const fake: RewardSources = {
    mount: async (id) => {
      asked.push(`mount ${id}`);
      return {
        id,
        name: `mount ${id}`,
        creature_displays: [{ id: id + 100_000 }],
        ...(id === 3002 ? { faction: { type: 'ALLIANCE' } } : {}),
        ...(id === 3003 ? { faction: { type: 'HORDE' } } : {}),
      };
    },
    creatureDisplayImage: async (id) => `https://render.example/creature-display-${id}.jpg`,
    achievementCategory: async () => ({
      id: 15272,
      achievements: Object.entries(achievements).map(([id, entry]) => ({
        id: Number(id),
        name: entry.name,
      })),
    }),
    achievement: async (id) => {
      asked.push(`achievement ${id}`);
      const entry = achievements[id];
      return entry
        ? {
            id,
            name: entry.name,
            ...(entry.reward ? { reward_description: entry.reward } : {}),
            ...(entry.item ? { reward_item: { id: id * 2, name: entry.item } } : {}),
          }
        : null;
    },
  };

  return { fake, asked };
}

describe('game tables', () => {
  it('parses quoted CSV, with commas, doubled quotes and CRLF', () => {
    expect(parseCsv('ID,Name\r\n1,"Gladiator\'s, ""Elite"""\r\n2,Plain\r\n')).toEqual([
      { ID: '1', Name: 'Gladiator\'s, "Elite"' },
      { ID: '2', Name: 'Plain' },
    ]);
  });

  it('reads a source text without the colour codes', () => {
    expect(
      plainSource(
        '|cFFFFD200Achievement: |rGladiator: Midnight Season 2|n|cFFFFD200Category: |rPvP',
      ),
    ).toBe('Achievement: Gladiator: Midnight Season 2 / Category: PvP');
  });

  it('refuses a table missing a column it needs', () => {
    expect(() =>
      buildGameTables({
        Mount: [{ ID: '1', Name_lang: 'x', SourceText_lang: '' }],
        Achievement: [{ ID: '1', Title_lang: 'x', Reward_lang: '' }],
        TransmogSet: [set(1, 'x', 1)],
        TransmogSetItem: [{ TransmogSetID: '1', ItemModifiedAppearanceID: '1', Flags: '0' }],
        ItemModifiedAppearance: [{ ID: '1', ItemID: '1', ItemAppearanceID: '1' }],
        ItemAppearance: [
          { ID: '1', DisplayType: '0', ItemDisplayInfoID: '1', DefaultIconFileDataID: '1' },
        ],
      }),
    ).toThrow(/Mount has no SourceSpellID/);
  });

  it('names classes by mask, one bit per class id', () => {
    expect(classesIn(1 | 4 | 4096).map((entry) => entry.name)).toEqual([
      'Warrior',
      'Hunter',
      'Evoker',
    ]);
    expect(classesIn(0)).toEqual([]);
  });
});

describe('PvP seasons', () => {
  it('builds a season: Gladiator mount with its achievement, the Vicious pair, Elite sets', async () => {
    const { fake } = sources();
    const season = await buildPvpSeason(
      { seasonId: 42, expansion: 'Midnight', expansionSeason: 2, prefix: 'Venomous' },
      tables(),
      fake,
    );

    expect(season.gladiatorMount).toEqual({
      mountId: 2821,
      name: "Venomous Gladiator's Goredrake",
      spellId: 28210,
      faction: null,
      achievementId: 62930,
      achievementName: 'Gladiator: Midnight Season 2',
      creatureDisplayId: 102821,
      image: 'https://render.example/creature-display-102821.jpg',
    });
    // Season 2's pair only, not season 1's Snaplizard; one per faction.
    expect(season.viciousMounts.map((entry) => [entry.mountId, entry.faction])).toEqual([
      [3002, 'ALLIANCE'],
      [3003, 'HORDE'],
    ]);
    // The Elite set per class (the lowest id where two are Elite); the tabard
    // and the set that names no class are not class sets.
    expect(season.sets).toEqual([
      {
        transmogSetId: 5733,
        name: "Venomous Gladiator's Plate Armor",
        elite: true,
        classes: [{ id: 1, name: 'Warrior' }],
        // One piece per appearance, in paper-doll order; the item the set is
        // collected through first.
        pieces: [
          {
            slot: 'HEAD',
            appearanceId: 11,
            displayId: 731372,
            icon: 'https://render.worldofwarcraft.com/us/icons/56/7515797.jpg',
            itemIds: [270003, 270001],
          },
          { slot: 'CHEST', appearanceId: 10, displayId: 730378, icon: null, itemIds: [270002] },
        ],
      },
      {
        transmogSetId: 5789,
        name: "Venomous Gladiator's Chain Armor",
        elite: true,
        classes: [{ id: 3, name: 'Hunter' }],
        pieces: [],
      },
    ]);
    expect(isCompletePvpSeason(season)).toBe(true);
  });

  it("falls back to a class's Gladiator set where it has no Elite one", async () => {
    const season = await buildPvpSeason(
      { seasonId: 9, expansion: 'Cataclysm', expansionSeason: 1, prefix: 'Vicious' },
      tables(),
      sources().fake,
    );

    expect(season.sets.map((entry) => [entry.transmogSetId, entry.elite])).toEqual([
      [627, true],
      [757, false],
    ]);
    // A legacy mount names no achievement; nothing is invented for it.
    expect(season.gladiatorMount).toMatchObject({ mountId: 424, achievementId: null });
    expect(season.viciousMounts).toEqual([]);
  });

  it('notes what it could not find rather than guessing', async () => {
    const season = await buildPvpSeason(
      { seasonId: 20, expansion: 'Legion', expansionSeason: 2, prefix: 'Fearless' },
      tables(),
      sources().fake,
    );

    expect(season).toMatchObject({ gladiatorMount: null, sets: [] });
    expect(season.notes).toEqual([
      'No Gladiator mount found for "Fearless"; add it by hand.',
      `No transmog sets are named "Fearless Gladiator's"; add the class sets by hand.`,
    ]);
    expect(isCompletePvpSeason(season)).toBe(false);
  });

  it('identifies a season newer than the known list from its name and the mount table', () => {
    const withNext = tables({
      Mount: [
        mount(
          2822,
          "Twilight Gladiator's Goredrake",
          '|cFFFFD200Achievement:|r Gladiator: Midnight Season 3|n|cFFFFD200Category:|r PvP',
        ),
      ],
    });

    expect(identifyPvpSeason(43, 'Player vs. Player (Midnight Season 3)', withNext)).toEqual({
      seasonId: 43,
      expansion: 'Midnight',
      expansionSeason: 3,
      prefix: 'Twilight',
    });
    // Not in the game data yet, or no usable name: unknown, not guessed.
    expect(identifyPvpSeason(43, 'Player vs. Player (Midnight Season 3)', tables())).toBeNull();
    expect(identifyPvpSeason(43, 'Player vs. Player (Season 43)', withNext)).toBeNull();
    // A known season comes from the list, whatever its name says.
    expect(identifyPvpSeason(9, undefined, tables())).toMatchObject({ prefix: 'Vicious' });
  });

  it("reads a season's label out of Blizzard's season name", () => {
    expect(parseSeasonLabel('Player vs. Player (The War Within Season 3)')).toEqual({
      expansion: 'The War Within',
      expansionSeason: 3,
    });
    expect(parseSeasonLabel(undefined)).toBeNull();
    expect(parseSeasonLabel('Player vs. Player (Season 42)')).toBeNull();
  });
});

describe('Mythic+ seasons', () => {
  it('reads the season achievements by name, whatever the numbering', () => {
    expect(readMplusAchievement('Midnight Keystone Master: Season 2')).toEqual({
      expansion: 'Midnight',
      expansionSeason: 2,
      tier: 'master',
    });
    expect(readMplusAchievement('Battle for Azeroth Keystone Conqueror: Season Four')).toEqual({
      expansion: 'Battle for Azeroth',
      expansionSeason: 4,
      tier: 'conqueror',
    });
    expect(readMplusAchievement('Enterprising Hero: The War Within Season Two')).toMatchObject({
      expansionSeason: 2,
      tier: 'title',
    });
    expect(readMplusAchievement('Umbral Champion: Midnight Season 1')).toMatchObject({
      tier: 'champion',
    });
    expect(readMplusAchievement('Keystone Hero: Windrunner Spire')).toBeNull();
    expect(readMplusAchievement('Midnight Season 2: Resilient Keystone 22')).toBeNull();
  });

  it('builds only the seasons asked for, with titles, mounts and other items', async () => {
    const { fake, asked } = sources({
      1: { name: 'Midnight Keystone Conqueror: Season 2', reward: 'Title: The Venomous' },
      2: {
        name: 'Midnight Keystone Master: Season 2',
        reward: 'Mount: Breath of Blight',
        item: 'Breath of Blight',
      },
      3: { name: 'Midnight Keystone Hero: Season 2' },
      4: {
        name: 'Midnight Keystone Myth: Season 2',
        reward: 'Title: The Venomous Contender & Item: Timelost Saddle',
      },
      5: { name: 'Venomous Hero: Midnight Season 2', reward: 'Title: The Venomous Hero' },
      6: { name: 'Midnight Keystone Master: Season 1', reward: 'Mount: Calamitous Carrion' },
      7: { name: 'Odd Reward: Midnight Season 2', reward: 'x' },
      8: {
        name: 'Midnight Keystone Legend: Season 2',
        reward: 'Pet: Something',
        item: 'Something',
      },
    });

    const [season, ...others] = await buildMplusSeasons(fake, tables(), new Set(['season-mn-2']));

    expect(others).toEqual([]);
    expect(season).toMatchObject({ slug: 'season-mn-2', name: 'Midnight Season 2', notes: [] });
    expect(
      season.rewards.map((reward) => [
        reward.tier,
        reward.title,
        reward.mount?.mountId ?? null,
        reward.item,
      ]),
    ).toEqual([
      ['conqueror', 'The Venomous', null, null],
      ['master', null, 3063, null],
      ['legend', null, null, { id: 16, name: 'Something' }],
      ['myth', 'The Venomous Contender', null, null],
      ['title', 'The Venomous Hero', null, null],
    ]);
    // Season 1 was not asked for, so its achievement was never fetched.
    expect(asked).not.toContain('achievement 6');
  });

  it('pairs a new expansion with the one Raider.io code nothing knows', async () => {
    const { fake } = sources({
      1: { name: 'The Last Titan Keystone Conqueror: Season 1', reward: 'Title: The Titanic' },
    });

    const built = await buildMplusSeasons(fake, tables(), new Set(['season-tlt-1']));

    expect(built).toMatchObject([
      { slug: 'season-tlt-1', expansion: 'The Last Titan', expansionSeason: 1 },
    ]);
  });

  it('knows which slugs can have rewards', () => {
    expect(mayHaveMplusRewards('season-mn-2')).toBe(true);
    expect(mayHaveMplusRewards('season-bfa-4')).toBe(true);
    expect(mayHaveMplusRewards('season-bfa-3')).toBe(false);
    expect(mayHaveMplusRewards('season-7.3.0')).toBe(false);
  });
});
