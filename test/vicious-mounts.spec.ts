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
 * Blizzard's mount index as it stands once season 42's pair is out: the
 * shipped mounts, the new Alliance and Horde Lightbloom Boars, and a new
 * Vicious mount with no faction (a Trading Post one, say).
 */
function seedMounts(harness: TestApp): void {
  const data = harness.blizzard.staticData;
  data.set('data/wow/mount/index', {
    mounts: [
      ...STATIC_VICIOUS_MOUNTS.map(({ id, name }) => ({ id, name })),
      { id: 3002, name: 'Vicious Lightbloom Boar' },
      { id: 3003, name: 'Vicious Lightbloom Boar' },
      { id: 3100, name: 'Vicious Traded Wanderer' },
      { id: 3101, name: 'Swift Unrelated Steed' },
    ],
  });
  for (const [id, faction, display] of [
    [3002, 'ALLIANCE', 144739],
    [3003, 'HORDE', 144740],
    [3100, null, 150000],
  ] as const) {
    data.set(`data/wow/mount/${id}`, {
      id,
      name: 'Vicious Lightbloom Boar',
      creature_displays: [{ id: display }],
      ...(faction ? { faction: { type: faction, name: faction } } : {}),
    });
    data.set(`data/wow/media/creature-display/${display}`, {
      assets: [{ key: 'zoom', value: image(display) }],
    });
  }
}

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
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
  });

  it('holds the shipped mounts from the start, before any request', async () => {
    const stored = await mounts();

    expect(stored).toHaveLength(STATIC_VICIOUS_MOUNTS.length);
    expect(stored.every((entry) => entry.source === 'static' && entry.type === 'vicious')).toBe(
      true,
    );
    expect(harness.blizzard.countMatching('data/wow/mount/')).toBe(0);
  });

  it("places Blizzard's new pair in the running season after a sweep", async () => {
    await sweep();
    const byId = new Map((await mounts()).map((entry) => [entry.id, entry]));

    expect(byId.get(3002)).toMatchObject({
      name: 'Vicious Lightbloom Boar',
      faction: 'ALLIANCE',
      creatureDisplayId: 144739,
      image: image(144739),
      seasonId: SEASON,
      source: 'live',
    });
    expect(byId.get(3003)).toMatchObject({ faction: 'HORDE', seasonId: SEASON, source: 'live' });
    // No faction: kept, so it is not read again, but no season's.
    expect(byId.get(3100)).toMatchObject({ faction: null, seasonId: null, source: 'live' });
    // Not a Vicious mount.
    expect(byId.has(3101)).toBe(false);
    // The shipped seasons are untouched.
    expect(byId.get(2794)).toMatchObject({ seasonId: 41, source: 'static' });
  });

  it('reads a mount only once: the next sweep finds nothing new', async () => {
    harness.blizzard.reset();
    await sweep();

    expect(harness.blizzard.countMatching('data/wow/mount/3')).toBe(0);
    expect(await mounts()).toHaveLength(STATIC_VICIOUS_MOUNTS.length + 3);
  });
});
