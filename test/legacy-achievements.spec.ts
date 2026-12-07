import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import { ArchiveRepository } from '../src/archive/archive.repository.js';
import type { ArchiveSeasonDocument } from '../src/archive/entities/archive.entity.js';
import { LegacyAchievementsSeeder } from '../src/archive/legacy-achievements.seeder.js';
import { ARCHIVE_SEASONS_COLLECTION } from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import { LEGACY_PVP_SEASONS } from '../src/rewards/legacy-pvp-seasons.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { World } from './support/world.js';

/**
 * The titles and mounts of the seasons Blizzard does not cover are written from
 * the data shipped with the service, at start, marked `static`; and a season
 * archived before achievements were kept is offered to the rewards pass again.
 */
describe('static achievements of the seasons Blizzard does not cover', () => {
  let harness: TestApp;
  let db: Db;

  const markers = () => db.collection<ArchiveSeasonDocument>(ARCHIVE_SEASONS_COLLECTION);
  const seed = () => harness.app.get(LegacyAchievementsSeeder).onApplicationBootstrap();

  beforeAll(async () => {
    const world = World.seed({ regions: ['us', 'eu'], players: 5, seed: 7, season: 42 });
    // Archiving on, as the static seasons are part of it; nothing sweeps, so
    // the archive's own tick never starts.
    harness = await bootTestApp(world, { ARCHIVE_ENABLED: 'true' });
    db = harness.app.get(MongoService).db;
    await harness.settle();
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
  });

  it('writes every such season in every region at start, marked static and unarchivable', async () => {
    for (const region of ['us', 'eu'] as const) {
      const stored = await markers()
        .find({ region, achievementsSource: 'static' })
        .sort({ seasonId: 1 })
        .toArray();

      expect(stored.map((marker) => marker.seasonId)).toEqual(
        LEGACY_PVP_SEASONS.map((season) => season.seasonId),
      );
      for (const marker of stored) {
        expect(marker.unarchivable).toBe(true);
        expect(marker.achievements).toEqual(
          LEGACY_PVP_SEASONS.find((season) => season.seasonId === marker.seasonId)!.achievements,
        );
      }
    }
  });

  it('keeps what the archive already recorded on a season, and changes nothing on a rerun', async () => {
    await markers().updateOne(
      { seasonId: 24, region: 'us' },
      { $set: { lastError: 'HTTP 403', archivedAt: new Date('2026-01-01T00:00:00.000Z') } },
    );

    const changed = await harness.app
      .get(ArchiveRepository)
      .recordStaticAchievements(LEGACY_PVP_SEASONS, ['us', 'eu']);
    expect(changed).toBe(0);

    const marker = await markers().findOne({ seasonId: 24, region: 'us' });
    expect(marker!.lastError).toBe('HTTP 403');
    expect(marker!.archivedAt).toEqual(new Date('2026-01-01T00:00:00.000Z'));
  });

  it('leaves a season whose achievements Blizzard served alone', async () => {
    await markers().updateOne(
      { seasonId: 26, region: 'eu' },
      { $set: { achievements: [], achievementsSource: 'live' } },
    );

    await seed();

    const marker = await markers().findOne({ seasonId: 26, region: 'eu' });
    expect(marker!.achievementsSource).toBe('live');
    expect(marker!.achievements).toEqual([]);
    expect(await markers().countDocuments({ seasonId: 26 })).toBe(2);
  });

  it('offers a season whose rewards were read before achievements were kept to the rewards pass', async () => {
    const archived = {
      startsAt: null,
      endsAt: null,
      brackets: 3,
      entries: 30,
      failedBrackets: [],
      archivedAt: new Date(),
      rewards: [],
      rewardsFetchedAt: new Date(),
    };
    await markers().insertMany([
      { seasonId: 30, region: 'us', ...archived },
      { seasonId: 31, region: 'us', ...archived, achievements: [], achievementsSource: 'live' },
    ]);

    const awaiting = await harness.app.get(ArchiveRepository).seasonsAwaitingRewards(['us']);

    expect(awaiting).toEqual([{ seasonId: 30, region: 'us' }]);
  });
});
