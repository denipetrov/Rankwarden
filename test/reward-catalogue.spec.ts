import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import {
  MPLUS_SEASON_REWARDS_COLLECTION,
  PVP_SEASON_REWARDS_COLLECTION,
} from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service.js';
import mplusFile from '../src/reward-catalogue/data/mplus-season-rewards.json' with { type: 'json' };
import pvpFile from '../src/reward-catalogue/data/pvp-season-rewards.json' with { type: 'json' };
import type {
  MplusSeasonRewardsDocument,
  PvpSeasonRewardsDocument,
} from '../src/reward-catalogue/reward-catalogue.entity.js';
import { RewardCatalogueRepository } from '../src/reward-catalogue/reward-catalogue.repository.js';
import {
  RewardCatalogueService,
  type RewardCatalogueRefresh,
} from '../src/reward-catalogue/reward-catalogue.service.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { FakeWago } from './support/fake-wago.js';
import { getJson, postJson } from './support/http.js';
import { World } from './support/world.js';

const ELITE = 3859;

/** The game tables as they would stand once Midnight's third season is in the client. */
function seedNextSeason(wago: FakeWago): void {
  wago.tables.set('Mount', [
    {
      ID: 2822,
      Name_lang: "Twilight Gladiator's Goredrake",
      SourceText_lang:
        '|cFFFFD200Achievement:|r Gladiator: Midnight Season 3|n|cFFFFD200Category:|r Player vs. Player',
      SourceSpellID: 1266216,
    },
    {
      ID: 3100,
      Name_lang: 'Vicious Duskmane',
      SourceText_lang: '|cFFFFD200PvP:|r Midnight: Season 3|nRated Arena and Rated Battleground',
      SourceSpellID: 1300100,
    },
    {
      ID: 3101,
      Name_lang: 'Vicious Duskmane',
      SourceText_lang: '|cFFFFD200PvP:|r Midnight: Season 3|nRated Arena and Rated Battleground',
      SourceSpellID: 1300101,
    },
  ]);
  wago.tables.set('Achievement', [
    { ID: 64000, Title_lang: 'Gladiator: Midnight Season 3', Reward_lang: 'Title' },
  ]);
  wago.tables.set('TransmogSet', [
    {
      ID: 6001,
      Name_lang: "Twilight Gladiator's Plate Armor",
      ClassMask: 1,
      ItemNameDescriptionID: ELITE,
    },
    {
      ID: 6002,
      Name_lang: "Twilight Gladiator's Silk Armor",
      ClassMask: 128,
      ItemNameDescriptionID: ELITE,
    },
  ]);
  wago.tables.set('TransmogSetItem', [
    { TransmogSetID: 6001, ItemModifiedAppearanceID: 1, Flags: 1 },
    { TransmogSetID: 6002, ItemModifiedAppearanceID: 2, Flags: 1 },
  ]);
  wago.tables.set('ItemModifiedAppearance', [
    { ID: 1, ItemID: 280001, ItemAppearanceID: 140001 },
    { ID: 2, ItemID: 280002, ItemAppearanceID: 140002 },
  ]);
  wago.tables.set('ItemAppearance', [
    { ID: 140001, DisplayType: 3, ItemDisplayInfoID: 790001, DefaultIconFileDataID: 8000001 },
    { ID: 140002, DisplayType: 0, ItemDisplayInfoID: 790002, DefaultIconFileDataID: 8000002 },
  ]);
}

/**
 * The season reward catalogue end to end: the checked-in seasons loaded at
 * boot, and a season they do not have — Midnight's third, PvP season 43 —
 * built at runtime from a fake wago.tools over real HTTP and the fake Blizzard.
 */
describe('Season reward catalogue', () => {
  let harness: TestApp;
  let db: Db;
  const wago = new FakeWago();
  const world = World.seed({ regions: ['us'], players: 5, season: 43 });
  world.season('us').name = 'Player vs. Player (Midnight Season 3)';

  const pvp = () => db.collection<PvpSeasonRewardsDocument>(PVP_SEASON_REWARDS_COLLECTION);
  const mplus = () => db.collection<MplusSeasonRewardsDocument>(MPLUS_SEASON_REWARDS_COLLECTION);

  beforeAll(async () => {
    seedNextSeason(wago);
    const url = await wago.start();
    harness = await bootTestApp(world, {
      REWARD_CATALOGUE_ENABLED: 'true',
      // Settled on the first pass after a season ends, so the suite need not wait.
      REWARD_CATALOGUE_SETTLE_MS: '0',
      WAGO_BASE_URL: url,
    });
    harness.blizzard.gameData.set('data/wow/mount/2822', {
      id: 2822,
      name: "Twilight Gladiator's Goredrake",
      creature_displays: [{ id: 150000 }],
    });
    for (const [id, faction] of [
      [3100, 'ALLIANCE'],
      [3101, 'HORDE'],
    ] as const) {
      harness.blizzard.gameData.set(`data/wow/mount/${id}`, {
        id,
        name: 'Vicious Duskmane',
        creature_displays: [],
        faction: { type: faction, name: faction },
      });
    }
    harness.blizzard.gameData.set('data/wow/media/creature-display/150000', {
      id: 150000,
      assets: [{ key: 'zoom', value: 'https://render.example/creature-display-150000.jpg' }],
    });
    db = harness.app.get(MongoService).db;
    await harness.settle();
    await harness.listen();
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
    await wago.stop();
  });

  it('loads every checked-in season at boot, without the review notes', async () => {
    expect(await pvp().countDocuments({ source: 'catalogue' })).toBe(pvpFile.seasons.length);
    expect(await mplus().countDocuments({ source: 'catalogue' })).toBe(mplusFile.seasons.length);

    const cataclysm = await pvp().findOne({ seasonId: 9 }, { projection: { _id: 0 } });
    expect(cataclysm).toMatchObject({
      name: 'Cataclysm Season 1',
      prefix: 'Vicious',
      gladiatorMount: { name: "Vicious Gladiator's Twilight Drake" },
    });
    expect(cataclysm).not.toHaveProperty('notes');
    expect(await pvp().indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'pvp_season_rewards_season', unique: true }),
      ]),
    );
  });

  it('rewrites nothing on a later start when the files have not changed', async () => {
    const before = await pvp().findOne({ seasonId: 42 });

    expect(await harness.app.get(RewardCatalogueService).loadCatalogue()).toEqual({
      pvp: 0,
      mplus: 0,
    });
    expect((await pvp().findOne({ seasonId: 42 }))?.updatedAt).toEqual(before?.updatedAt);
  });

  it('reads nothing upstream before the current seasons are known', () => {
    expect(wago.requests).toEqual([]);
    expect(harness.blizzard.countMatching('data/wow/mount/')).toBe(0);
  });

  it('builds the current season the files lack once the first sweep is done', async () => {
    expect(await harness.app.get(LeaderboardService).sweep()).not.toBeNull();
    await harness.settle();

    expect(await pvp().findOne({ seasonId: 43 }, { projection: { _id: 0, updatedAt: 0 } })).toEqual(
      {
        seasonId: 43,
        expansion: 'Midnight',
        expansionSeason: 3,
        name: 'Midnight Season 3',
        prefix: 'Twilight',
        gladiatorMount: {
          mountId: 2822,
          name: "Twilight Gladiator's Goredrake",
          spellId: 1266216,
          faction: null,
          achievementId: 64000,
          achievementName: 'Gladiator: Midnight Season 3',
          creatureDisplayId: 150000,
          image: 'https://render.example/creature-display-150000.jpg',
        },
        viciousMounts: [
          expect.objectContaining({ mountId: 3100, faction: 'ALLIANCE' }),
          expect.objectContaining({ mountId: 3101, faction: 'HORDE' }),
        ],
        sets: [
          {
            transmogSetId: 6001,
            name: "Twilight Gladiator's Plate Armor",
            elite: true,
            classes: [{ id: 1, name: 'Warrior' }],
            pieces: [
              {
                slot: 'CHEST',
                appearanceId: 140001,
                displayId: 790001,
                icon: 'https://render.worldofwarcraft.com/us/icons/56/8000001.jpg',
                itemIds: [280001],
              },
            ],
          },
          {
            transmogSetId: 6002,
            name: "Twilight Gladiator's Silk Armor",
            elite: true,
            classes: [{ id: 8, name: 'Mage' }],
            pieces: [expect.objectContaining({ slot: 'HEAD', displayId: 790002 })],
          },
        ],
        source: 'runtime',
        endedSeenAt: null,
        settledAt: null,
      },
    );
    expect(new Set(wago.requests)).toEqual(
      new Set([
        'Mount',
        'Achievement',
        'TransmogSet',
        'TransmogSetItem',
        'ItemModifiedAppearance',
        'ItemAppearance',
      ]),
    );
    // Static data, in the static namespace.
    expect(
      harness.blizzard.requests
        .filter((request) => request.path.startsWith('data/wow/mount/'))
        .map((request) => request.namespace),
    ).toEqual(['static-us', 'static-us', 'static-us']);
  });

  it('rebuilds a running season on the next pass, picking up what changed', async () => {
    wago.tables.get('TransmogSet')!.push({
      ID: 6003,
      Name_lang: "Twilight Gladiator's Chain Armor",
      ClassMask: 4,
      ItemNameDescriptionID: ELITE,
    });

    const result = await postJson<RewardCatalogueRefresh>(harness.url(), '/admin/reward-catalogue');

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      pvpMissing: [43],
      pvpBuilt: [43],
      pvpIncomplete: [],
      error: null,
    });
    expect((await pvp().findOne({ seasonId: 43 }))?.sets.map((set) => set.transmogSetId)).toEqual([
      6001, 6003, 6002,
    ]);
  });

  it('never lets a runtime build replace a checked-in season', async () => {
    const repository = harness.app.get(RewardCatalogueRepository);
    const stored = await pvp().findOne({ seasonId: 42 }, { projection: { _id: 0 } });

    expect(
      await repository.savePvpBuild(
        { ...stored!, prefix: 'Overwritten', name: 'x' } as PvpSeasonRewardsDocument,
        { endedSeenAt: null, settledAt: null },
        new Date(),
      ),
    ).toBe(false);
    expect(await pvp().findOne({ seasonId: 42 })).toMatchObject({
      prefix: 'Venomous',
      source: 'catalogue',
    });
  });

  it('keeps the last build when wago.tools fails, and says so on readiness', async () => {
    wago.faults.set('Mount', 503);

    const result = await postJson<RewardCatalogueRefresh>(harness.url(), '/admin/reward-catalogue');
    wago.faults.clear();

    expect(result.body).toMatchObject({ pvpMissing: [43], pvpBuilt: [] });
    expect(result.body.error).toMatch(/503/);
    expect(await pvp().findOne({ seasonId: 43 })).toMatchObject({
      prefix: 'Twilight',
      source: 'runtime',
    });

    const ready = await getJson<{
      dependencies: Record<string, { status: string }>;
      jobs: { rewardCatalogue: { running: boolean; lastRun: RewardCatalogueRefresh | null } };
    }>(harness.url(), '/health/ready');

    expect(ready.body.dependencies.wago?.status).not.toBe('ok');
    expect(ready.body.jobs.rewardCatalogue).toMatchObject({
      running: false,
      lastRun: { pvpMissing: [43], error: expect.stringMatching(/503/) },
    });
  });

  it('settles a season once it is over, and never reads upstream for it again', async () => {
    world.endSeason('us', new Date(Date.now() - 60_000));
    await harness.app.get(LeaderboardService).sweep();
    await harness.settle();

    const settling = await postJson<RewardCatalogueRefresh>(
      harness.url(),
      '/admin/reward-catalogue',
    );
    expect(settling.body).toMatchObject({ pvpBuilt: [43], pvpSettled: [43], error: null });
    expect(await pvp().findOne({ seasonId: 43 })).toMatchObject({
      source: 'runtime',
      endedSeenAt: expect.any(Date),
      settledAt: expect.any(Date),
    });

    wago.requests.length = 0;
    const idle = await postJson<RewardCatalogueRefresh>(harness.url(), '/admin/reward-catalogue');
    expect(idle.body).toMatchObject({ pvpMissing: [], pvpBuilt: [] });
    expect(wago.requests).toEqual([]);
  });

  it('finds a season that opened and closed while it was not looking', async () => {
    // Season 44 runs and ends between two passes; 45 is live but not in the game data yet.
    world.rollover('us', 44, new Date(Date.now() - 30 * 86_400_000));
    world.season('us').name = 'Player vs. Player (Midnight Season 4)';
    world.rollover('us', 45, new Date(Date.now() - 86_400_000));
    world.season('us').name = 'Player vs. Player (Midnight Season 5)';
    wago.tables.get('Mount')!.push({
      ID: 2900,
      Name_lang: "Dusk Gladiator's Goredrake",
      SourceText_lang:
        '|cFFFFD200Achievement:|r Gladiator: Midnight Season 4|n|cFFFFD200Category:|r Player vs. Player',
      SourceSpellID: 1270000,
    });
    harness.blizzard.gameData.set('data/wow/mount/2900', {
      id: 2900,
      name: "Dusk Gladiator's Goredrake",
      creature_displays: [],
    });
    await harness.app.get(LeaderboardService).sweep();
    await harness.settle();

    const result = await postJson<RewardCatalogueRefresh>(harness.url(), '/admin/reward-catalogue');

    expect(result.body).toMatchObject({
      pvpMissing: [44, 45],
      pvpBuilt: [44],
      pvpSettled: [44],
      error: null,
    });
    expect(await pvp().findOne({ seasonId: 44 })).toMatchObject({
      name: 'Midnight Season 4',
      prefix: 'Dusk',
      gladiatorMount: { mountId: 2900 },
      source: 'runtime',
      settledAt: expect.any(Date),
    });
    expect(await pvp().findOne({ seasonId: 45 })).toBeNull();
  });
});
