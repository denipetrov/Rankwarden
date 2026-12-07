import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import { MongoService } from '../src/database/mongo.service.js';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service.js';
import { RewardCatalogueService } from '../src/reward-catalogue/reward-catalogue.service.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { FakeWago } from './support/fake-wago.js';
import { World } from './support/world.js';

/** With every current season in the files, a pass reads nothing upstream at all. */
describe('Season reward catalogue, nothing missing', () => {
  let harness: TestApp;
  let db: Db;
  const wago = new FakeWago();

  beforeAll(async () => {
    const url = await wago.start();
    harness = await bootTestApp(World.seed({ regions: ['us'], players: 5, season: 42 }), {
      REWARD_CATALOGUE_ENABLED: 'true',
      WAGO_BASE_URL: url,
    });
    db = harness.app.get(MongoService).db;
    await harness.settle();
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
    await wago.stop();
  });

  it('makes no request when the current season is checked in', async () => {
    expect(await harness.app.get(LeaderboardService).sweep()).not.toBeNull();
    await harness.settle();

    expect(harness.app.get(RewardCatalogueService).lastStatus.lastRun).toMatchObject({
      pvpMissing: [],
      mplusMissing: [],
      error: null,
    });
    expect(wago.requests).toEqual([]);
    expect(harness.blizzard.countMatching('data/wow/mount/')).toBe(0);
  });
});
