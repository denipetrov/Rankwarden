import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import { RAIDS_COLLECTION } from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import type { RaidDocument } from '../src/raid/entities/raid.entity.js';
import { RaidRewardsService } from '../src/raid-rewards/raid-rewards.service.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { World } from './support/world.js';

const OPEN = new Date('2030-01-01T00:00:00Z');
const ENDED = new Date('2025-01-01T00:00:00Z');
const image = (display: number) =>
  `https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-${display}.jpg`;

/** A raid as the catalogue stores it (Raider.io's ids and names). */
const raid = (
  id: number,
  slug: string,
  name: string,
  encounters: [number, string][],
  end: Date,
): Omit<RaidDocument, 'guilds' | 'guildsRefusedAt'> => ({
  id,
  slug,
  name,
  shortName: null,
  icon: null,
  expansionId: 11,
  starts: { us: new Date('2024-01-01T00:00:00Z') },
  ends: { us: end, eu: end },
  encounters: encounters.map(([encounterId, encounterName]) => ({
    id: encounterId,
    slug: encounterName.toLowerCase(),
    name: encounterName,
  })),
  catalogueUpdatedAt: new Date(),
});

const RAIDS = [
  // Running, and named as Blizzard names it.
  raid(
    1,
    'the-venomous-abyss',
    'The Venomous Abyss',
    [
      [101, "Nek'zali the Soulcoiler"],
      [102, "Ula'tek"],
    ],
    OPEN,
  ),
  // A re-release: Blizzard has only the original.
  raid(2, 'fated-castle-nathria', 'Fated Castle Nathria', [[201, 'Fated Sire Denathrius']], ENDED),
  // One raid upstream, two in Blizzard's Adventure Guide; Raider.io leaves out
  // the boss's epithet.
  raid(
    3,
    'tier-mn-1',
    'MN Tier 1 (VS / DR)',
    [
      [301, 'Crown of the Cosmos'],
      [302, 'Chimaerus'],
    ],
    ENDED,
  ),
  // Nothing in Blizzard's data is named for it.
  raid(4, 'unknown-raid', 'Unknown Raid', [[401, 'Nobody']], OPEN),
];

/** An achievement as Blizzard serves it. */
const achievement = (
  id: number,
  name: string,
  description: string,
  categoryId: number,
  reward?: string,
  item?: { id: number; name: string },
) => ({
  id,
  name,
  description,
  category: { id: categoryId, name: `Category ${categoryId}` },
  ...(reward ? { reward_description: reward } : {}),
  ...(item ? { reward_item: item } : {}),
});

function seedBlizzard(harness: TestApp): void {
  const data = harness.blizzard.staticData;

  // The Adventure Guide.
  data.set('data/wow/journal-expansion/index', {
    tiers: [
      { id: 499, name: 'Shadowlands' },
      { id: 516, name: 'Midnight' },
    ],
  });
  data.set('data/wow/journal-expansion/499', {
    id: 499,
    name: 'Shadowlands',
    raids: [{ id: 1190, name: 'Castle Nathria' }],
  });
  data.set('data/wow/journal-expansion/516', {
    id: 516,
    name: 'Midnight',
    raids: [
      { id: 1312, name: 'Midnight' },
      { id: 1307, name: 'The Voidspire' },
      { id: 1314, name: 'The Dreamrift' },
      { id: 1320, name: 'The Venomous Abyss' },
    ],
  });
  for (const [id, name, encounters] of [
    [1190, 'Castle Nathria', [[2424, 'Sire Denathrius']]],
    [1312, 'Midnight', [[2900, 'A World Boss']]],
    [1307, 'The Voidspire', [[2800, 'Crown of the Cosmos']]],
    [1314, 'The Dreamrift', [[2810, 'Chimaerus, the Undreamt God']]],
    [
      1320,
      'The Venomous Abyss',
      [
        [2888, "Nek'zali the Soulcoiler"],
        [2895, "Ula'tek"],
      ],
    ],
  ] as const) {
    data.set(`data/wow/journal-instance/${id}`, {
      id,
      name,
      encounters: encounters.map(([encounterId, encounterName]) => ({
        id: encounterId,
        name: encounterName,
      })),
    });
  }
  const loot = (...items: [number, string][]) =>
    items.map(([id, name]) => ({ item: { id, name } }));
  data.set('data/wow/journal-encounter/2888', { id: 2888, name: "Nek'zali the Soulcoiler" });
  data.set('data/wow/journal-encounter/2895', {
    id: 2895,
    name: "Ula'tek",
    items: loot([275_658, 'Primeval Skyfriend'], [268_202, 'Jaw of the Shackled Goddess']),
  });
  data.set('data/wow/journal-encounter/2424', { id: 2424, name: 'Sire Denathrius', items: [] });
  data.set('data/wow/journal-encounter/2800', { id: 2800, name: 'Crown of the Cosmos' });
  data.set('data/wow/journal-encounter/2810', {
    id: 2810,
    name: 'Chimaerus, the Undreamt God',
    items: loot([277_000, 'Dreaming Core']),
  });

  // Mount items: the search finds them by class; each names its mount by its Use spell.
  harness.blizzard.searchableItems.push(
    { id: 268_202, name: 'Jaw of the Shackled Goddess' },
    { id: 275_658, name: 'Primeval Skyfriend', mount: true },
    { id: 277_000, name: 'Dreaming Core', mount: true },
  );
  const mountItem = (id: number, name: string, spell: string) => ({
    id,
    name,
    preview_item: { spells: [{ spell: { id: id + 1, name: spell }, description: 'Use: …' }] },
  });
  data.set('data/wow/item/275658', mountItem(275_658, 'Primeval Skyfriend', 'Primeval Skyfriend'));
  data.set('data/wow/item/277000', mountItem(277_000, 'Dreaming Core', 'Undreamt Strider'));
  data.set('data/wow/mount/index', {
    mounts: [
      { id: 3030, name: 'Primeval Skyfriend' },
      { id: 4000, name: 'Undreamt Strider' },
    ],
  });
  for (const [id, display] of [
    [3030, 140_001],
    [4000, 140_002],
  ] as const) {
    data.set(`data/wow/mount/${id}`, {
      id,
      name: `Mount ${id}`,
      creature_displays: [{ id: display }],
    });
    data.set(`data/wow/media/creature-display/${display}`, {
      assets: [{ key: 'zoom', value: image(display) }],
    });
  }

  // Achievements: the index by name, each one's category and description.
  const midnightRaid = 15_566;
  const shadowlandsRaid = 15_438;
  const feats = 15_271;
  const all = [
    achievement(
      63_521,
      'The Venomous Abyss',
      'Defeat the following bosses on any difficulty.',
      midnightRaid,
    ),
    achievement(
      63_476,
      "Mythic: Ula'tek",
      "Defeat Ula'tek in the Venomous Abyss on Mythic difficulty.",
      midnightRaid,
      "Title: Venom's End",
    ),
    achievement(
      63_609,
      'No Egg Scramble',
      "Defeat Ula'tek before the Greasy Hatchling breaks in The Venomous Abyss on Normal difficulty or higher.",
      midnightRaid,
      "Companion Pet: Ula'took",
      { id: 279_387, name: "Ula'took" },
    ),
    achievement(
      61_377,
      'Mythic: Crown of the Cosmos',
      'Defeat Crown of the Cosmos in The Voidspire on Mythic difficulty.',
      midnightRaid,
      'Title: Spirebane',
    ),
    achievement(
      61_489,
      'Mythic: Chimaerus, the Undreamt God',
      'Defeat Chimaerus, the Undreamt God in The Dreamrift on Mythic difficulty.',
      midnightRaid,
      'Title: Dream-Eater',
    ),
    achievement(
      61_346,
      'We Will, In Fact, See It Again',
      'Defeat Crown of the Cosmos after slaying a Fleshy Monstrosity in The Voidspire.',
      midnightRaid,
    ),
    achievement(
      14_365,
      'Mythic: Sire Denathrius',
      'Defeat Sire Denathrius in Castle Nathria on Mythic difficulty.',
      shadowlandsRaid,
      'Title: Sinbreaker',
    ),
    achievement(63_650, "Ahead of the Curve: Ula'tek", '', feats),
    achievement(63_651, "Cutting Edge: Ula'tek", '', feats),
    achievement(61_625, 'Cutting Edge: Crown of the Cosmos', '', feats),
    // Another raid's: its name ends in a boss name of none of these.
    achievement(41_624, 'Ahead of the Curve: The Jailer', '', feats),
  ];
  data.set('data/wow/achievement/index', {
    achievements: all.map(({ id, name }) => ({ id, name })),
  });
  for (const entry of all) data.set(`data/wow/achievement/${entry.id}`, entry);
  for (const categoryId of [midnightRaid, shadowlandsRaid, feats]) {
    data.set(`data/wow/achievement-category/${categoryId}`, {
      id: categoryId,
      name: `Category ${categoryId}`,
      achievements: all
        .filter((entry) => entry.category.id === categoryId)
        .map(({ id, name }) => ({ id, name })),
    });
  }
}

describe('raid rewards', () => {
  let harness: TestApp;
  let db: Db;

  const rewardsOf = async (slug: string) =>
    (await db.collection<RaidDocument>(RAIDS_COLLECTION).findOne({ slug }))?.rewards;

  beforeAll(async () => {
    harness = await bootTestApp(World.seed({ regions: ['us'], players: 10, seed: 31 }));
    db = harness.app.get(MongoService).db;
    seedBlizzard(harness);
    await db.collection(RAIDS_COLLECTION).insertMany(RAIDS.map((entry) => ({ ...entry })));
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
  });

  it('reads every raid: titles, other rewards, feats and boss mounts', async () => {
    const result = await harness.app.get(RaidRewardsService).refresh();

    expect(result).toEqual({
      raids: 4,
      missing: ['unknown-raid'],
      achievements: 5,
      feats: 3,
      mounts: 2,
    });

    const abyss = await rewardsOf('the-venomous-abyss');
    expect(abyss).toMatchObject({ status: 'ok', journalInstanceIds: [1320], finalised: false });
    expect(abyss!.achievements).toEqual([
      {
        achievementId: 63_476,
        name: "Mythic: Ula'tek",
        reward: "Title: Venom's End",
        title: "Venom's End",
        mount: null,
        item: null,
      },
      {
        achievementId: 63_609,
        name: 'No Egg Scramble',
        reward: "Companion Pet: Ula'took",
        title: null,
        mount: null,
        item: { id: 279_387, name: "Ula'took" },
      },
    ]);
    expect(abyss!.feats.map((feat) => [feat.name, feat.kind])).toEqual([
      ["Ahead of the Curve: Ula'tek", 'ahead-of-the-curve'],
      ["Cutting Edge: Ula'tek", 'cutting-edge'],
    ]);
    // The boss's mount, not its other loot.
    expect(abyss!.mounts).toEqual([
      {
        encounterId: 102,
        encounterName: "Ula'tek",
        item: { id: 275_658, name: 'Primeval Skyfriend' },
        mount: {
          id: 3030,
          name: 'Primeval Skyfriend',
          creatureDisplayId: 140_001,
          image: image(140_001),
        },
      },
    ]);
  });

  it("gives a re-release its original's rewards", async () => {
    const fated = await rewardsOf('fated-castle-nathria');

    expect(fated).toMatchObject({ status: 'ok', journalInstanceIds: [1190], finalised: true });
    expect(fated!.achievements.map((entry) => entry.title)).toEqual(['Sinbreaker']);
    expect(fated!.feats).toEqual([]);
    expect(fated!.mounts).toEqual([]);
  });

  it("splits a tier listed as one raid into Blizzard's raids, by their bosses", async () => {
    const tier = await rewardsOf('tier-mn-1');

    expect(tier).toMatchObject({ status: 'ok', journalInstanceIds: [1307, 1314], finalised: true });
    // The world bosses' entry has a boss of none of its own, so is not one of them.
    expect(tier!.achievements.map((entry) => entry.title)).toEqual(['Spirebane', 'Dream-Eater']);
    expect(tier!.feats.map((feat) => feat.name)).toEqual(['Cutting Edge: Crown of the Cosmos']);
    // Named by its Use spell, not by the item; the boss found without its epithet.
    expect(tier!.mounts).toEqual([
      expect.objectContaining({
        encounterId: 302,
        encounterName: 'Chimaerus, the Undreamt God',
        item: { id: 277_000, name: 'Dreaming Core' },
        mount: expect.objectContaining({ id: 4000, name: 'Undreamt Strider' }),
      }),
    ]);
  });

  it('marks a raid Blizzard has nothing for as missing, and tries it again', async () => {
    expect(await rewardsOf('unknown-raid')).toMatchObject({
      status: 'missing',
      journalInstanceIds: [],
      finalised: false,
    });
  });

  it('reads only the raids still to settle on the next run', async () => {
    const before = (await rewardsOf('fated-castle-nathria'))!.fetchedAt;
    const result = await harness.app.get(RaidRewardsService).refresh();

    // The running raid and the unmatched one; the ended ones are kept as read.
    expect(result).toMatchObject({ raids: 2, missing: ['unknown-raid'] });
    expect((await rewardsOf('fated-castle-nathria'))!.fetchedAt).toEqual(before);
    expect((await rewardsOf('tier-mn-1'))!.achievements).toHaveLength(2);
  });
});
