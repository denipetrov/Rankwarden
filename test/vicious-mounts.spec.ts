import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import { MOUNTS_COLLECTION } from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service.js';
import type { MountDocument } from '../src/mounts/mount.entity.js';
import { STATIC_VICIOUS_MOUNTS } from '../src/mounts/static-vicious-mounts.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { World } from './support/world.js';

const SEASON = 42;
const image = (display: number) =>
  `https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-${display}.jpg`;

/**
 * Blizzard's mount index as it stands once season 43's pair is out: the
 * shipped mounts, season 42's Lightbloom Boars, the next pair (Frost Rams,
 * made up), and a new Vicious mount with no faction (a Trading Post one, say).
 * The Boars' items are as Blizzard serves them: same name, no side. The Rams'
 * share their name too, but the Alliance one requires its side. The Trading
 * Post mount has no item.
 */
function seedMounts(harness: TestApp): void {
  const data = harness.blizzard.staticData;
  data.set('data/wow/mount/index', {
    mounts: [
      ...STATIC_VICIOUS_MOUNTS.map(({ id, name }) => ({ id, name })),
      { id: 3002, name: 'Vicious Lightbloom Boar' },
      { id: 3003, name: 'Vicious Lightbloom Boar' },
      { id: 3200, name: 'Vicious Frost Ram' },
      { id: 3201, name: 'Vicious Frost Ram' },
      { id: 3100, name: 'Vicious Traded Wanderer' },
      { id: 3101, name: 'Swift Unrelated Steed' },
    ],
  });
  for (const [id, name, faction, display] of [
    [3002, 'Vicious Lightbloom Boar', 'ALLIANCE', 144739],
    [3003, 'Vicious Lightbloom Boar', 'HORDE', 144740],
    [3200, 'Vicious Frost Ram', 'ALLIANCE', 146001],
    [3201, 'Vicious Frost Ram', 'HORDE', 146002],
    [3100, 'Vicious Traded Wanderer', null, 150000],
  ] as const) {
    data.set(`data/wow/mount/${id}`, {
      id,
      name,
      creature_displays: [{ id: display }],
      ...(faction ? { faction: { type: faction, name: faction } } : {}),
    });
    data.set(`data/wow/media/creature-display/${display}`, {
      assets: [{ key: 'zoom', value: image(display) }],
    });
  }

  harness.blizzard.searchableItems.push(
    { id: 263_001, name: 'Vicious Frost Ram' },
    { id: 263_002, name: 'Vicious Frost Ram' },
    { id: 263_003, name: "Vicious Gladiator's Frost Ram Barding" },
    // Season 42's items as Blizzard serves them: same name, no faction.
    { id: 275_432, name: 'Vicious Lightbloom Boar' },
    { id: 275_433, name: 'Vicious Lightbloom Boar' },
    { id: 263_100, name: 'Reins of the Vicious Forgotten Steed' },
  );
  data.set('data/wow/item/263001', {
    id: 263_001,
    name: 'Vicious Frost Ram',
    preview_item: { requirements: { faction: { value: { type: 'ALLIANCE' } } } },
  });
  data.set('data/wow/item/263002', { id: 263_002, name: 'Vicious Frost Ram' });
}

/** A mount a run stored before `itemId` existed. */
const OLD_LIVE: Omit<MountDocument, 'itemId' | 'itemCandidateIds'> = {
  id: 3050,
  type: 'vicious',
  name: 'Vicious Forgotten Steed',
  faction: 'HORDE',
  creatureDisplayId: null,
  image: null,
  seasonId: null,
  source: 'live',
  addedAt: new Date('2026-12-01T00:00:00Z'),
};

describe('Vicious mounts', () => {
  let harness: TestApp;
  let db: Db;

  const mounts = () =>
    db
      .collection<MountDocument>(MOUNTS_COLLECTION)
      .find({}, { projection: { _id: 0 } })
      .toArray();

  const sweep = async () => {
    expect(await harness.app.get(LeaderboardService).sweep()).not.toBeNull();
    await harness.settle();
  };

  beforeAll(async () => {
    harness = await bootTestApp(
      World.seed({ regions: ['us', 'eu'], players: 30, seed: 17, season: SEASON }),
      { SEASON_REWARDS_ENABLED: 'true' },
    );
    db = harness.app.get(MongoService).db;
    seedMounts(harness);
    await db.collection(MOUNTS_COLLECTION).insertOne({ ...OLD_LIVE });
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
  });

  it('holds the shipped mounts from the start, before any request', async () => {
    const stored = await mounts();

    const shipped = stored.filter((entry) => entry.source === 'static');

    expect(shipped).toHaveLength(STATIC_VICIOUS_MOUNTS.length);
    expect(shipped.every((entry) => entry.type === 'vicious')).toBe(true);
    expect(shipped.find((entry) => entry.id === 2794)?.itemId).toBe(257_504);
    expect(harness.blizzard.countMatching('data/wow/mount/')).toBe(0);
  });

  it("places Blizzard's new pairs, the running season's and the next, after a sweep", async () => {
    await sweep();
    const byId = new Map((await mounts()).map((entry) => [entry.id, entry]));

    expect(byId.get(3002)).toMatchObject({
      name: 'Vicious Lightbloom Boar',
      faction: 'ALLIANCE',
      creatureDisplayId: 144739,
      image: image(144739),
      // Two items of the name, neither with a side: not guessed, both kept.
      itemId: null,
      itemCandidateIds: [275_432, 275_433],
      seasonId: SEASON,
      source: 'live',
    });
    expect(byId.get(3003)).toMatchObject({
      faction: 'HORDE',
      itemId: null,
      itemCandidateIds: [275_432, 275_433],
      seasonId: SEASON,
      source: 'live',
    });
    // The next season's: the only item of its name that requires the Alliance…
    expect(byId.get(3200)).toMatchObject({
      faction: 'ALLIANCE',
      itemId: 263_001,
      itemCandidateIds: [],
      seasonId: SEASON + 1,
    });
    // …and the other one, once the Alliance one is taken.
    expect(byId.get(3201)).toMatchObject({
      faction: 'HORDE',
      itemId: 263_002,
      seasonId: SEASON + 1,
    });
    // No faction: kept, so it is not read again, but no season's. No item either.
    expect(byId.get(3100)).toMatchObject({
      faction: null,
      itemId: null,
      itemCandidateIds: [],
      seasonId: null,
      source: 'live',
    });
    // Stored before the field: its item looked up once, by the reins.
    expect(byId.get(OLD_LIVE.id)).toMatchObject({ itemId: 263_100, source: 'live' });
    // Not a Vicious mount.
    expect(byId.has(3101)).toBe(false);
    // The shipped seasons are untouched.
    expect(byId.get(2794)).toMatchObject({
      itemId: 257_504,
      itemCandidateIds: [],
      seasonId: 41,
      source: 'static',
    });
  });

  it('reads a mount only once: the next sweep finds nothing new', async () => {
    harness.blizzard.reset();
    await sweep();

    expect(harness.blizzard.countMatching('data/wow/mount/3')).toBe(0);
    expect(harness.blizzard.countMatching('data/wow/search/item')).toBe(0);
    expect(harness.blizzard.countMatching('data/wow/item/')).toBe(0);
    expect(await mounts()).toHaveLength(STATIC_VICIOUS_MOUNTS.length + 6);
  });
});
