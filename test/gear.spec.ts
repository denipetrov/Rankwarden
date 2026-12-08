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
  const seasonsOf = async (id: number) => (await gear()).find((set) => set.id === id)?.seasonIds;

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

  it('stores every Gladiator and Elite set Blizzard lists, with its classes and the seasons stored so far', async () => {
    harness.blizzard.reset();
    const result = await harness.app.get(GearService).refresh();

    expect(result).toEqual({ listed: 8, added: 7, updated: 0, unplaced: 2, missing: 1 });
    // Ensembles in two windows (the first is full, 1,000), arsenals in one.
    expect(harness.blizzard.countMatching('data/wow/search/item')).toBe(3);
    expect(harness.blizzard.countMatching(`data/wow/item/${CRUEL_HONOR}`)).toBe(0);
    expect(harness.blizzard.countMatching(`data/wow/item/${VENOMOUS_HONOR_WEAPONS}`)).toBe(0);
    expect(await gear()).toEqual([
      {
        id: FIRST_PLATE,
        type: 'gladiator-set',
        name: "Ensemble: Gladiator's Plate Armor",
        classes: [{ id: 1, name: 'Warrior' }],
        // No prefix: "Season 1", the overall number, places it.
        seasonIds: [1],
        description: 'Season 1',
        useText: null,
      },
      // No prefix and no description: its Use text names the plain Gladiator's set.
      {
        id: FIRST_WEAPONS,
        type: 'gladiator-weapons',
        name: "Arsenal: Gladiator's Weapons",
        classes: [],
        seasonIds: [1],
        description: null,
        useText:
          "Use: Collect the appearances of the Gladiator's and Merciless Gladiator's weapons sets.",
      },
      {
        id: CRUEL_SATIN,
        type: 'elite-set',
        name: "Ensemble: Elite Cruel Gladiator's Satin Armor",
        classes: [{ id: 5, name: 'Priest' }],
        // "Legion Season 3 & 4": only season 3 (21) is stored yet.
        seasonIds: [21],
        description: 'Legion Season 3 & 4 Elite',
        useText: null,
      },
      expect.objectContaining({ id: CRUEL_SATIN_TWIN, seasonIds: [21] }),
      expect.objectContaining({ id: CRUEL_RATED, type: 'gladiator-set', seasonIds: [21] }),
      expect.objectContaining({
        id: VENOMOUS_WARRIOR,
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
    await db.collection(ARCHIVE_SEASONS_COLLECTION).insertOne({
      seasonId: 22,
      region: 'us',
      achievements: achievements('Ferocious', 'Legion Season 4', 11062),
    });
    await db.collection(SEASON_STATE_COLLECTION).insertOne({
      region: 'us',
      seasonId: 42,
      achievements: achievements('Venomous', 'Midnight Season 2', 62922),
    });
    harness.blizzard.reset();
    const result = await harness.app.get(GearService).refresh();

    expect(result).toEqual({ listed: 8, added: 0, updated: 5, unplaced: 0, missing: 1 });
    expect(harness.blizzard.countMatching(`data/wow/item/${VENOMOUS_WARRIOR}`)).toBe(0);
    expect(harness.blizzard.countMatching(`data/wow/item/${NOT_SERVED}`)).toBe(1);
    expect(await seasonsOf(CRUEL_SATIN)).toEqual([21, 22]);
    expect(await seasonsOf(CRUEL_SATIN_TWIN)).toEqual([21, 22]);
    expect(await seasonsOf(CRUEL_RATED)).toEqual([21, 22]);
    expect(await seasonsOf(FIRST_PLATE)).toEqual([1]);
    expect(await seasonsOf(VENOMOUS_WARRIOR)).toEqual([42]);
    expect(await seasonsOf(VENOMOUS_ELITE_WEAPONS)).toEqual([42]);
  });

  it('changes nothing when nothing new is stored', async () => {
    const result = await harness.app.get(GearService).refresh();

    expect(result).toEqual({ listed: 8, added: 0, updated: 0, unplaced: 0, missing: 1 });
  });
});
