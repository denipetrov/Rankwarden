import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import {
  ARCHIVE_SEASONS_COLLECTION,
  MPLUS_SEASONS_COLLECTION,
  SEASON_STATE_COLLECTION,
} from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import { SeasonExpansionsService } from '../src/season/season-expansions.service.js';
import { SeasonStateRepository } from '../src/season/season-state.repository.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { World } from './support/world.js';

const titled = (label: string) => [
  {
    achievementId: 1,
    name: `Gladiator: ${label}`,
    reward: null,
    title: 'Gladiator',
    mount: null,
    item: null,
  },
];

describe('Season expansions', () => {
  let harness: TestApp;
  let db: Db;

  const expansionOf = async (collection: string, seasonId: number, region = 'us') =>
    (await db.collection(collection).findOne({ seasonId, region }))?.expansionId;

  beforeAll(async () => {
    harness = await bootTestApp(World.seed({ regions: ['us'], players: 10, seed: 31 }));
    db = harness.app.get(MongoService).db;

    await db.collection(ARCHIVE_SEASONS_COLLECTION).insertMany([
      // Shipped: its expansion is in the shipped data.
      { seasonId: 14, region: 'us', achievements: titled('Season 14') },
      { seasonId: 14, region: 'eu', achievements: titled('Season 14') },
      // Shipped too, Battle for Azeroth's first, which names 27's expansion.
      { seasonId: 26, region: 'us', achievements: titled('Battle for Azeroth Season 1') },
      // No Mythic+ season matched: its label places it.
      { seasonId: 27, region: 'us', achievements: titled('Battle for Azeroth Season 2') },
      // A Mythic+ season matched.
      { seasonId: 41, region: 'us', achievements: titled('Midnight Season 1') },
    ]);
    // The running season: only Blizzard's season name says its label yet.
    await db.collection(SEASON_STATE_COLLECTION).insertOne({
      region: 'us',
      seasonId: 42,
      name: 'Player vs. Player (Midnight Season 2)',
    });
    await db.collection(MPLUS_SEASONS_COLLECTION).insertOne({
      slug: 'season-mn-1',
      expansionId: 11,
      rewards: { pvpSeasonId: 41 },
    });
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
  });

  it('gives every finished and running season document its expansion, in every region', async () => {
    const changed = await harness.app.get(SeasonExpansionsService).refresh();

    expect(changed).toBe(6);
    expect(await expansionOf(ARCHIVE_SEASONS_COLLECTION, 14)).toBe(4);
    expect(await expansionOf(ARCHIVE_SEASONS_COLLECTION, 14, 'eu')).toBe(4);
    expect(await expansionOf(ARCHIVE_SEASONS_COLLECTION, 26)).toBe(7);
    expect(await expansionOf(ARCHIVE_SEASONS_COLLECTION, 27)).toBe(7);
    expect(await expansionOf(ARCHIVE_SEASONS_COLLECTION, 41)).toBe(11);
    expect(await expansionOf(SEASON_STATE_COLLECTION, 42)).toBe(11);

    // Nothing changed since: nothing written.
    expect(await harness.app.get(SeasonExpansionsService).refresh()).toBe(0);
  });

  it("clears the running season's expansion on a rollover", async () => {
    await harness.app.get(SeasonStateRepository).save({
      region: 'us',
      seasonId: 43,
      name: 'Player vs. Player (Midnight Season 3)',
      startsAt: new Date('2027-01-01T00:00:00Z'),
      endsAt: null,
      lastCompletedSeasonId: 42,
      observedAt: new Date(),
    });
    expect(await expansionOf(SEASON_STATE_COLLECTION, 43)).toBeUndefined();

    await harness.app.get(SeasonExpansionsService).refresh();
    expect(await expansionOf(SEASON_STATE_COLLECTION, 43)).toBe(11);
  });
});
