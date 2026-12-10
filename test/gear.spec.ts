import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import {
  ARCHIVE_SEASONS_COLLECTION,
  GEAR_COLLECTION,
  SEASON_STATE_COLLECTION,
} from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import type { GearDocument } from '../src/gear/gear.entity.js';
import { GearService } from '../src/gear/gear.service.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { World } from './support/world.js';

const FIRST_PLATE = 146_613;
const CRUEL_SATIN = 149_001;
const CRUEL_SATIN_TWIN = 149_002;
const VENOMOUS_WARRIOR = 278_653;
const NOT_SERVED = 278_700;
const CRUEL_RATED = 149_010;
const CRUEL_HONOR = 149_020;
const FIRST_WEAPONS = 146_651;
const VENOMOUS_ELITE_WEAPONS = 278_654;
const VENOMOUS_HONOR_WEAPONS = 278_621;
/** A set stored before sets had a label, its description as Blizzard wrote it. */
const OLD_GRIEVOUS = 99_013;
/** Midnight Season 2's tabards, one per faction. */
const VENOMOUS_TABARD_ALLIANCE = 272_005;
const VENOMOUS_TABARD_HORDE = 272_006;

/** A season's stored achievements: its prefixed Gladiator title, named with its label. */
const achievements = (prefix: string, label: string, id: number) => [
  {
    achievementId: id,
    name: `${prefix} Gladiator: ${label}`,
    reward: null,
    title: `${prefix} Gladiator`,
    mount: null,
    item: null,
  },
  {
    achievementId: id + 1,
    name: `Gladiator: ${label}`,
    reward: null,
    title: 'Gladiator',
    mount: null,
    item: null,
  },
];

/**
 * Blizzard's ensembles: more than one search window of ordinary ones (so the
 * walk has to move on by id range to reach the Gladiator sets), then the
 * Gladiator and Elite sets, one of which Blizzard lists but will not serve,
 * and an honor set, which is not one; and the arsenals, the same way.
 */
function seedItems(harness: TestApp): void {
  const { searchableItems, staticData } = harness.blizzard;
  for (let id = 100_000; id < 101_200; id++) {
    searchableItems.push({ id, name: `Ensemble: Ordinary Set ${id}` });
  }
  searchableItems.push(
    { id: FIRST_PLATE, name: "Ensemble: Gladiator's Plate Armor" },
    { id: CRUEL_RATED, name: "Ensemble: Cruel Gladiator's Satin Armor" },
    { id: CRUEL_HONOR, name: "Ensemble: Cruel Combatant's Satin Armor" },
    { id: CRUEL_SATIN, name: "Ensemble: Elite Cruel Gladiator's Satin Armor" },
    { id: CRUEL_SATIN_TWIN, name: "Ensemble: Elite Cruel Gladiator's Satin Armor" },
    { id: VENOMOUS_WARRIOR, name: "Ensemble: Elite Venomous Gladiator's Warrior Armor" },
    { id: NOT_SERVED, name: "Ensemble: Elite Venomous Gladiator's Mage Armor" },
    { id: 300_000, name: 'Elite Gladiator Shoulders' },
    { id: FIRST_WEAPONS, name: "Arsenal: Gladiator's Weapons" },
    { id: VENOMOUS_ELITE_WEAPONS, name: "Arsenal: Elite Venomous Gladiator's Weapons" },
    { id: VENOMOUS_HONOR_WEAPONS, name: "Arsenal: Venomous Aspirant's Weapons" },
    { id: 300_001, name: 'Arsenal: Hellbloom Sword' },
    { id: VENOMOUS_TABARD_ALLIANCE, name: "Venomous Gladiator's Tabard" },
    { id: VENOMOUS_TABARD_HORDE, name: "Venomous Gladiator's Tabard" },
    { id: 300_002, name: 'Tabard of the Argent Crusade' },
  );

  const item = (id: number, name: string, classes: [number, string][], description: string) => ({
    id,
    name,
    preview_item: {
      requirements: {
        playable_classes: {
          links: classes.map(([classId, className]) => ({ id: classId, name: className })),
        },
      },
      name_description: { display_string: description },
    },
  });
  for (const id of [CRUEL_SATIN, CRUEL_SATIN_TWIN]) {
    staticData.set(
      `data/wow/item/${id}`,
      item(
        id,
        "Ensemble: Elite Cruel Gladiator's Satin Armor",
        [[5, 'Priest']],
        'Legion Season 3 & 4 Elite',
      ),
    );
  }
  // Arsenals name no class.
  staticData.set(`data/wow/item/${FIRST_WEAPONS}`, {
    id: FIRST_WEAPONS,
    name: "Arsenal: Gladiator's Weapons",
    preview_item: {
      spells: [
        {
          description:
            "Use: Collect the appearances of the Gladiator's and Merciless Gladiator's weapons sets.",
        },
      ],
    },
  });
  staticData.set(`data/wow/item/${VENOMOUS_ELITE_WEAPONS}`, {
    id: VENOMOUS_ELITE_WEAPONS,
    name: "Arsenal: Elite Venomous Gladiator's Weapons",
    preview_item: { name_description: { display_string: 'Midnight Season 2' } },
  });
  staticData.set(
    `data/wow/item/${FIRST_PLATE}`,
    item(FIRST_PLATE, "Ensemble: Gladiator's Plate Armor", [[1, 'Warrior']], 'Season 1'),
  );
  staticData.set(
    `data/wow/item/${CRUEL_RATED}`,
    item(
      CRUEL_RATED,
      "Ensemble: Cruel Gladiator's Satin Armor",
      [[5, 'Priest']],
      'Legion Season 3 & 4',
    ),
  );
  staticData.set(
    `data/wow/item/${VENOMOUS_WARRIOR}`,
    item(
      VENOMOUS_WARRIOR,
      "Ensemble: Elite Venomous Gladiator's Warrior Armor",
      [[1, 'Warrior']],
      'Midnight Season 2',
    ),
  );
  for (const [id, faction] of [
    [VENOMOUS_TABARD_ALLIANCE, 'ALLIANCE'],
    [VENOMOUS_TABARD_HORDE, 'HORDE'],
  ] as const) {
    staticData.set(`data/wow/item/${id}`, {
      id,
      name: "Venomous Gladiator's Tabard",
      preview_item: {
        requirements: { faction: { value: { type: faction, name: faction } } },
        name_description: { display_string: 'Midnight Season 2' },
      },
    });
  }
  // Stored before sets had a faction: read once more for it.
  staticData.set(`data/wow/item/${OLD_GRIEVOUS}`, {
    id: OLD_GRIEVOUS,
    name: "Ensemble: Grievous Gladiator's Plate Armor",
    preview_item: { name_description: { display_string: 'Season 14' } },
  });
}

describe('Gladiator sets', () => {
  let harness: TestApp;
  let db: Db;

  const gear = () =>
    db
      .collection<GearDocument>(GEAR_COLLECTION)
      .find({}, { projection: { _id: 0, addedAt: 0 } })
      .sort({ id: 1 })
      .toArray();
  const setOf = (id: number) =>
    db.collection<GearDocument>(GEAR_COLLECTION).findOne({ id }, { projection: { _id: 0 } });
  const seasonsOf = async (id: number) => (await setOf(id))?.seasonIds;

  beforeAll(async () => {
    harness = await bootTestApp(World.seed({ regions: ['us'], players: 10, seed: 23 }));
    db = harness.app.get(MongoService).db;
    seedItems(harness);

    // Seasons 1's and 21's achievements are stored (archived seasons); 22's and 42's not yet.
    await db.collection(ARCHIVE_SEASONS_COLLECTION).insertMany([
      {
        seasonId: 1,
        region: 'us',
        // The first season's carry no label and no prefix.
        achievements: [
          {
            achievementId: 2091,
            name: 'Gladiator',
            reward: null,
            title: 'Gladiator',
            mount: null,
            item: null,
          },
        ],
      },
      {
        seasonId: 21,
        region: 'us',
        achievements: achievements('Cruel', 'Legion Season 3', 11037),
      },
    ]);
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
  });

  it('stores every Gladiator and Elite set and Gladiator tabard Blizzard lists, with its classes, faction and the seasons stored so far', async () => {
    harness.blizzard.reset();
    const result = await harness.app.get(GearService).refresh();

    expect(result).toEqual({ listed: 10, added: 9, updated: 0, unplaced: 4, missing: 1 });
    // Ensembles in two windows (the first is full, 1,000), arsenals and tabards in one each.
    expect(harness.blizzard.countMatching('data/wow/search/item')).toBe(4);
    expect(harness.blizzard.countMatching('data/wow/item/300002')).toBe(0);
    expect(harness.blizzard.countMatching(`data/wow/item/${CRUEL_HONOR}`)).toBe(0);
    expect(harness.blizzard.countMatching(`data/wow/item/${VENOMOUS_HONOR_WEAPONS}`)).toBe(0);
    expect(await gear()).toEqual([
      {
        id: FIRST_PLATE,
        type: 'gladiator-set',
        name: "Ensemble: Gladiator's Plate Armor",
        // The first season's carry no prefix.
        label: null,
        classes: [{ id: 1, name: 'Warrior' }],
        faction: null,
        // No prefix: "Season 1", the overall number, places it, and is
        // stored under the season's name by expansion.
        seasonIds: [1],
        description: 'The Burning Crusade Season 1',
        useText: null,
      },
      // No prefix and no description: its Use text names the plain Gladiator's set.
      {
        id: FIRST_WEAPONS,
        type: 'gladiator-weapons',
        name: "Arsenal: Gladiator's Weapons",
        label: null,
        classes: [],
        faction: null,
        seasonIds: [1],
        description: null,
        useText:
          "Use: Collect the appearances of the Gladiator's and Merciless Gladiator's weapons sets.",
      },
      {
        id: CRUEL_SATIN,
        type: 'elite-set',
        name: "Ensemble: Elite Cruel Gladiator's Satin Armor",
        label: 'Cruel',
        classes: [{ id: 5, name: 'Priest' }],
        faction: null,
        // "Legion Season 3 & 4": only season 3 (21) is stored yet.
        seasonIds: [21],
        description: 'Legion Season 3 & 4 Elite',
        useText: null,
      },
      expect.objectContaining({ id: CRUEL_SATIN_TWIN, seasonIds: [21] }),
      expect.objectContaining({ id: CRUEL_RATED, type: 'gladiator-set', seasonIds: [21] }),
      // One tabard per faction, waiting for Midnight Season 2's achievements.
      {
        id: VENOMOUS_TABARD_ALLIANCE,
        type: 'gladiator-tabard',
        name: "Venomous Gladiator's Tabard",
        label: 'Venomous',
        classes: [],
        faction: 'ALLIANCE',
        seasonIds: [],
        description: 'Midnight Season 2',
        useText: null,
      },
      expect.objectContaining({ id: VENOMOUS_TABARD_HORDE, faction: 'HORDE' }),
      expect.objectContaining({
        id: VENOMOUS_WARRIOR,
        label: 'Venomous',
        classes: [{ id: 1, name: 'Warrior' }],
        seasonIds: [],
        description: 'Midnight Season 2',
      }),
      expect.objectContaining({
        id: VENOMOUS_ELITE_WEAPONS,
        type: 'elite-weapons',
        classes: [],
        seasonIds: [],
      }),
    ]);
  });

  it('adds a season to stored sets once its achievements are, reading only the set it could not before', async () => {
    await db.collection(ARCHIVE_SEASONS_COLLECTION).insertMany([
      {
        seasonId: 22,
        region: 'us',
        achievements: achievements('Ferocious', 'Legion Season 4', 11062),
      },
      // Before Warlords: the overall number only, as the shipped seasons' read.
      {
        seasonId: 14,
        region: 'us',
        achievements: [
          {
            achievementId: 8643,
            name: 'Grievous Gladiator: Season 14',
            reward: null,
            title: 'Grievous Gladiator',
            mount: null,
            item: null,
          },
        ],
      },
    ]);
    // Stored before sets had a label, with Blizzard's bare overall number.
    await db.collection(GEAR_COLLECTION).insertOne({
      id: OLD_GRIEVOUS,
      type: 'gladiator-set',
      name: "Ensemble: Grievous Gladiator's Plate Armor",
      classes: [],
      seasonIds: [],
      description: 'Season 14',
      useText: null,
      addedAt: new Date(),
    });
    await db.collection(SEASON_STATE_COLLECTION).insertOne({
      region: 'us',
      seasonId: 42,
      achievements: achievements('Venomous', 'Midnight Season 2', 62922),
    });
    harness.blizzard.reset();
    const result = await harness.app.get(GearService).refresh();

    // Five of Blizzard's sets, the two tabards, and the old set.
    expect(result).toEqual({ listed: 10, added: 0, updated: 8, unplaced: 0, missing: 1 });
    expect(harness.blizzard.countMatching(`data/wow/item/${OLD_GRIEVOUS}`)).toBe(1);
    expect(harness.blizzard.countMatching(`data/wow/item/${VENOMOUS_WARRIOR}`)).toBe(0);
    expect(harness.blizzard.countMatching(`data/wow/item/${NOT_SERVED}`)).toBe(1);
    expect(await seasonsOf(CRUEL_SATIN)).toEqual([21, 22]);
    expect(await seasonsOf(CRUEL_SATIN_TWIN)).toEqual([21, 22]);
    expect(await seasonsOf(CRUEL_RATED)).toEqual([21, 22]);
    expect(await seasonsOf(FIRST_PLATE)).toEqual([1]);
    expect(await seasonsOf(VENOMOUS_WARRIOR)).toEqual([42]);
    expect(await seasonsOf(VENOMOUS_ELITE_WEAPONS)).toEqual([42]);
    expect(await seasonsOf(VENOMOUS_TABARD_ALLIANCE)).toEqual([42]);
    expect(await seasonsOf(VENOMOUS_TABARD_HORDE)).toEqual([42]);
    // Placed once its season is stored, under its name by expansion, and labelled.
    expect(await setOf(OLD_GRIEVOUS)).toMatchObject({
      seasonIds: [14],
      description: 'Mists of Pandaria Season 3',
      label: 'Grievous',
      faction: null,
    });
  });

  it('changes nothing when nothing new is stored', async () => {
    harness.blizzard.reset();
    const result = await harness.app.get(GearService).refresh();

    expect(result).toEqual({ listed: 10, added: 0, updated: 0, unplaced: 0, missing: 1 });
    // Every faction is known now: nothing read again.
    expect(harness.blizzard.countMatching(`data/wow/item/${OLD_GRIEVOUS}`)).toBe(0);
  });
});
