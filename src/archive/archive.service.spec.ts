import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BlizzardApiError } from '../blizzard/http/blizzard-api.error.js';
import { PvpApi } from '../blizzard/pvp.api.js';
import { IngestionCoordinator } from '../common/ingestion-coordinator.service.js';
import { QuotaBudget } from '../common/quota/quota-budget.service.js';
import { SeasonAchievementsService } from '../rewards/season-achievements.service.js';
import { SeasonRewardsService } from '../rewards/season-rewards.service.js';
import { SeasonService } from '../season/season.service.js';
import { ArchiveRepository } from './archive.repository.js';
import { ArchiveService } from './archive.service.js';

const env: Record<string, unknown> = {
  BLIZZARD_REGIONS: ['us', 'eu'],
  ARCHIVE_CONCURRENCY: 2,
  ARCHIVE_REQUESTS_PER_SECOND: 1000,
  ARCHIVE_MIN_SEASON: 0,
  ARCHIVE_MAX_SEASON: 0,
  ARCHIVE_MAX_ENTRIES_PER_BRACKET: 3,
  QUOTA_HOURLY_LIMIT: 36_000,
  QUOTA_UTILISATION: 0.9,
  QUOTA_ENRICHMENT_HEADROOM: 3,
  QUOTA_SWEEP_RESERVE: 1_000,
};

/** The live classes of the real spec ids used below. */
const SPECS: Record<number, { name: string; className: string }> = {
  72: { name: 'Fury', className: 'Warrior' },
  65: { name: 'Holy', className: 'Paladin' },
  257: { name: 'Holy', className: 'Priest' },
};

const GLADIATOR = {
  bracket: { id: 1, type: 'ARENA_3v3' },
  achievement: { id: 61180, name: 'Galactic Gladiator: Midnight Season 1' },
  rating_cutoff: 3134,
};

const legend = (specId: number, specName: string, cutoff: number) => ({
  bracket: { id: 6, type: 'SHUFFLE' },
  achievement: { id: 61179, name: 'Galactic Legend: Midnight Season 1' },
  rating_cutoff: cutoff,
  specialization: { id: specId, name: specName },
});

describe('ArchiveService', () => {
  const getSeasonIndex = vi.fn();
  const getBrackets = vi.fn();
  const getLeaderboard = vi.fn();
  const getSeason = vi.fn();
  const getSeasonRewards = vi.fn();
  const getSpecialization = vi.fn();
  const settledSeasons = vi.fn();
  const markedSeasons = vi.fn();
  const insertEntries = vi.fn();
  const recordSeason = vi.fn();
  const countEntries = vi.fn();
  const summariseStored = vi.fn();
  const markUnarchivable = vi.fn();
  const recordBracketFetch = vi.fn();
  const fetchedBrackets = vi.fn();
  const seasonsAwaitingRewards = vi.fn();
  const recordRewards = vi.fn();
  const recordRewardsFailure = vi.fn();
  const hasEnded = vi.fn();
  let coordinator: IngestionCoordinator;
  let budget: QuotaBudget;
  let service: ArchiveService;

  beforeEach(async () => {
    vi.clearAllMocks();
    getSeasonIndex.mockResolvedValue({
      seasons: [{ id: 40 }, { id: 41 }, { id: 42 }],
      current_season: { id: 42 },
    });
    getBrackets.mockResolvedValue(['3v3', 'shuffle-overall']);
    getLeaderboard.mockResolvedValue({
      season: { id: 41 },
      name: '3v3',
      bracket: { id: 2, type: 'ARENA_3v3' },
      entries: [
        {
          character: { id: 7, name: 'Warden', realm: { id: 60, slug: 'tarren-mill' } },
          faction: { type: 'HORDE' },
          rank: 1,
          rating: 3000,
          season_match_statistics: { played: 100, won: 70, lost: 30 },
        },
      ],
    });
    getSeason.mockResolvedValue({
      id: 41,
      name: 'Midnight Season 1',
      startsAt: new Date('2026-03-17T15:00:00.000Z'),
      endsAt: new Date('2026-08-11T05:00:00.000Z'),
    });
    getSeasonRewards.mockResolvedValue([GLADIATOR, legend(72, 'Fury', 3184)]);
    getSpecialization.mockImplementation(async (_region: string, specId: number) => {
      const spec = SPECS[specId];
      if (!spec) throw new BlizzardApiError(404, 'spec', 'Blizzard API 404: not found');

      return { id: specId, ...spec };
    });
    settledSeasons.mockResolvedValue(new Set<string>());
    // No markers at all by default, so the recovery probe is allowed to run.
    markedSeasons.mockResolvedValue(new Set<string>());
    countEntries.mockResolvedValue(1);
    // Nothing archived by default, so a season is fetched rather than adopted.
    summariseStored.mockResolvedValue({ brackets: [], entries: 0 });
    fetchedBrackets.mockResolvedValue([]);
    recordBracketFetch.mockResolvedValue(undefined);
    hasEnded.mockReturnValue(false);
    coordinator = new IngestionCoordinator();
    budget = new QuotaBudget({ get: (key: string) => env[key] } as never);

    const moduleRef = await Test.createTestingModule({
      providers: [
        ArchiveService,
        SeasonRewardsService,
        {
          provide: SeasonAchievementsService,
          useValue: { forPvpSeason: async () => ({ label: null, achievements: [] }) },
        },
        { provide: IngestionCoordinator, useValue: coordinator },
        { provide: QuotaBudget, useValue: budget },
        {
          provide: PvpApi,
          useValue: {
            getSeasonIndex,
            getBrackets,
            getLeaderboard,
            getSeason,
            getSeasonRewards,
            getSpecialization,
          },
        },
        { provide: SeasonService, useValue: { hasEnded } },
        {
          provide: ArchiveRepository,
          useValue: {
            // One read in the repository; the two sets are kept apart here so
            // each case can set just the one it is about.
            seasonMarkers: async () => ({
              settled: await settledSeasons(),
              marked: await markedSeasons(),
            }),
            insertEntries,
            recordSeason,
            countEntries,
            summariseStored,
            markUnarchivable,
            recordBracketFetch,
            fetchedBrackets,
            seasonsAwaitingRewards,
            recordRewards,
            recordRewardsFailure,
          },
        },
        { provide: ConfigService, useValue: { get: (key: string) => env[key] } },
      ],
    }).compile();

    service = moduleRef.get(ArchiveService);
  });

  it('offers the newest finished season first', async () => {
    // 42 is still running, so 41 is the most recent history worth having.
    await expect(service.nextPending()).resolves.toEqual({ seasonId: 41, region: 'us' });
  });

  it("reads each region's season index once for as long as the caller keeps the map", async () => {
    settledSeasons.mockResolvedValue(new Set(['41:us', '40:us']));
    const indexes = new Map();

    await expect(service.nextPending(new Set(), indexes)).resolves.toEqual({
      seasonId: 41,
      region: 'eu',
    });
    await expect(service.nextPending(new Set(['41:eu']), indexes)).resolves.toEqual({
      seasonId: 40,
      region: 'eu',
    });

    // us and eu, once each, across both calls.
    expect(getSeasonIndex).toHaveBeenCalledTimes(2);
    expect([...indexes.keys()]).toEqual(['us', 'eu']);
  });

  it('asks a region for its index only once every region before it has nothing left', async () => {
    await service.nextPending();

    expect(getSeasonIndex).toHaveBeenCalledTimes(1);
    expect(getSeasonIndex).toHaveBeenCalledWith('us');
  });

  it('never offers the active season while it is still running', async () => {
    settledSeasons.mockResolvedValue(new Set(['41:us', '40:us', '41:eu', '40:eu']));

    await expect(service.nextPending()).resolves.toBeNull();
  });

  it('offers the active season once it has ended', async () => {
    settledSeasons.mockResolvedValue(new Set(['41:us', '40:us', '41:eu', '40:eu']));
    hasEnded.mockReturnValue(true);

    await expect(service.nextPending()).resolves.toEqual({ seasonId: 42, region: 'us' });
  });

  it('asks whether the season the index calls current has ended, not whichever is cached', async () => {
    // Right after a rollover the cached season is the finished one. Only the
    // id from the index says which season the question is about.
    settledSeasons.mockResolvedValue(new Set(['41:us', '40:us', '41:eu', '40:eu']));
    hasEnded.mockImplementation((_region: string, seasonId?: number) => seasonId === 41);

    await expect(service.nextPending()).resolves.toBeNull();
    expect(hasEnded).toHaveBeenCalledWith('us', 42);
    expect(hasEnded).toHaveBeenCalledWith('eu', 42);
  });

  it('honours a season range so one season can be targeted', async () => {
    env.ARCHIVE_MIN_SEASON = 40;
    env.ARCHIVE_MAX_SEASON = 40;
    const bounded = await Test.createTestingModule({
      providers: [
        ArchiveService,
        SeasonRewardsService,
        {
          provide: SeasonAchievementsService,
          useValue: { forPvpSeason: async () => ({ label: null, achievements: [] }) },
        },
        { provide: IngestionCoordinator, useValue: coordinator },
        { provide: QuotaBudget, useValue: budget },
        {
          provide: PvpApi,
          useValue: {
            getSeasonIndex,
            getBrackets,
            getLeaderboard,
            getSeason,
            getSeasonRewards,
            getSpecialization,
          },
        },
        { provide: SeasonService, useValue: { hasEnded } },
        {
          provide: ArchiveRepository,
          useValue: {
            // One read in the repository; the two sets are kept apart here so
            // each case can set just the one it is about.
            seasonMarkers: async () => ({
              settled: await settledSeasons(),
              marked: await markedSeasons(),
            }),
            insertEntries,
            recordSeason,
            countEntries,
            summariseStored,
            markUnarchivable,
            recordBracketFetch,
            fetchedBrackets,
            seasonsAwaitingRewards,
            recordRewards,
            recordRewardsFailure,
          },
        },
        { provide: ConfigService, useValue: { get: (key: string) => env[key] } },
      ],
    }).compile();
    env.ARCHIVE_MIN_SEASON = 0;
    env.ARCHIVE_MAX_SEASON = 0;

    // 41 is newer and unarchived, but out of range.
    await expect(bounded.get(ArchiveService).nextPending()).resolves.toEqual({
      seasonId: 40,
      region: 'us',
    });
  });

  it('does not re-fetch a season that is already archived', async () => {
    settledSeasons.mockResolvedValue(new Set(['41:us']));

    await expect(service.nextPending()).resolves.toEqual({ seasonId: 40, region: 'us' });
  });

  it('skips a season whose rows are already stored, even with no marker', async () => {
    // A crash mid-season, or a dropped markers collection: the data is there and
    // historical data never changes, so re-fetching it is pure waste. Only
    // "3v3" counts as complete here — the aggregate bracket is never stored.
    summariseStored.mockResolvedValue({ brackets: ['3v3'], entries: 297119 });

    await expect(service.nextPending()).resolves.toBeNull();
    expect(getLeaderboard).not.toHaveBeenCalled();
  });

  it('writes back the missing marker so the next startup is cheaper still', async () => {
    summariseStored.mockResolvedValue({ brackets: ['3v3'], entries: 297119 });

    await service.nextPending();

    expect(recordSeason).toHaveBeenCalledWith(
      expect.objectContaining({
        seasonId: 41,
        region: 'us',
        brackets: 1,
        entries: 297119,
        failedBrackets: [],
      }),
    );
  });

  it('does not mistake a season stored in part for a complete one', async () => {
    // A process killed partway leaves rows with no marker. Adopting on the mere
    // presence of rows would write a marker claiming nothing is outstanding, and
    // the missing brackets would never be fetched again.
    getBrackets.mockResolvedValue(['2v2', '3v3', 'rbg', 'shuffle-overall']);
    summariseStored.mockResolvedValue({ brackets: ['3v3'], entries: 4000 });

    await expect(service.nextPending()).resolves.toEqual({ seasonId: 41, region: 'us' });
  });

  it('records what is outstanding on a partly stored season', async () => {
    getBrackets.mockResolvedValue(['2v2', '3v3', 'rbg']);
    summariseStored.mockResolvedValue({ brackets: ['3v3'], entries: 4000 });

    await service.nextPending();

    expect(recordSeason).toHaveBeenCalledWith(
      expect.objectContaining({ seasonId: 41, region: 'us', failedBrackets: ['2v2', 'rbg'] }),
    );
  });

  it('fetches when nothing is stored for the season', async () => {
    summariseStored.mockResolvedValue({ brackets: [], entries: 0 });

    await expect(service.nextPending()).resolves.toEqual({ seasonId: 41, region: 'us' });
    expect(recordSeason).not.toHaveBeenCalled();
  });

  it('retries only the brackets still outstanding', async () => {
    // Two failed brackets out of three used to cost all three requests per
    // retry, per region, on every attempt.
    getBrackets.mockResolvedValue(['2v2', '3v3', 'rbg']);
    summariseStored.mockResolvedValue({ brackets: ['3v3'], entries: 4000 });

    await service.archiveSeason(41, 'us');

    const fetched = getLeaderboard.mock.calls.map((call) => call[2]);
    expect(fetched).toEqual(['2v2', 'rbg']);
  });

  it('stores only leaderboard fields, with no profile lookup', async () => {
    await service.archiveSeason(41, 'us');

    expect(insertEntries).toHaveBeenCalledWith([
      {
        seasonId: 41,
        region: 'us',
        bracket: '3v3',
        characterId: 7,
        characterName: 'Warden',
        realmId: 60,
        realmSlug: 'tarren-mill',
        faction: 'HORDE',
        rank: 1,
        rating: 3000,
        played: 100,
        won: 70,
        lost: 30,
      },
    ]);
  });

  it('skips the aggregate brackets the live sweep skips too', async () => {
    await service.archiveSeason(41, 'us');

    expect(getLeaderboard).toHaveBeenCalledOnce();
    expect(getLeaderboard).toHaveBeenCalledWith('us', 41, '3v3');
  });

  it('records a season so it is not archived twice', async () => {
    await service.archiveSeason(41, 'us');

    expect(recordSeason).toHaveBeenCalledWith(
      expect.objectContaining({ seasonId: 41, region: 'us', brackets: 1, failedBrackets: [] }),
    );
  });

  it('leaves a season incomplete when a bracket fails, so it is retried', async () => {
    getLeaderboard.mockRejectedValue(new Error('502 Bad Gateway'));

    const result = await service.archiveSeason(41, 'us');

    expect(result.failedBrackets).toEqual(['3v3']);
    expect(recordSeason).toHaveBeenCalledWith(expect.objectContaining({ failedBrackets: ['3v3'] }));
  });

  it('keeps the highest rated entries when a bracket exceeds the cap', async () => {
    const entry = (id: number, rating: number) => ({
      character: { id, name: `C${id}`, realm: { id: 1, slug: 'realm' } },
      rank: id,
      rating,
      season_match_statistics: { played: 1, won: 1, lost: 0 },
    });
    // Deliberately out of order, to prove it sorts rather than trusting rank.
    getLeaderboard.mockResolvedValue({
      season: { id: 41 },
      name: '3v3',
      bracket: { id: 2, type: 'ARENA_3v3' },
      entries: [entry(1, 1500), entry(2, 2900), entry(3, 1800), entry(4, 2500), entry(5, 2100)],
    });

    await service.archiveSeason(41, 'us');

    const [documents] = insertEntries.mock.calls[0];
    expect(documents.map((d: { rating: number }) => d.rating)).toEqual([2900, 2500, 2100]);
  });

  it('yields to a running sweep instead of competing for the quota', async () => {
    await coordinator.duringSweep(async () => {
      const result = await service.archiveSeason(41, 'us');

      expect(getLeaderboard).not.toHaveBeenCalled();
      // Marked failed, so the season stays pending and is picked up later.
      expect(result.failedBrackets).toEqual(['3v3']);
    });
  });

  it('yields to profile enrichment as well, not only to sweeps', async () => {
    await coordinator.duringEnrichment(async () => {
      const result = await service.archiveSeason(41, 'us');

      expect(getLeaderboard).not.toHaveBeenCalled();
      expect(result.failedBrackets).toEqual(['3v3']);
    });
  });

  describe('season rewards', () => {
    const refused = (status: number) =>
      new BlizzardApiError(status, 'rewards', `Blizzard API ${status} for rewards`);

    beforeEach(() => {
      seasonsAwaitingRewards.mockResolvedValue([{ seasonId: 41, region: 'us' }]);
      // The archive's own view of the season's ladders, which rewards are
      // placed against — no bracket list is fetched for them.
      summariseStored.mockResolvedValue({ brackets: ['3v3', 'shuffle-warrior-fury'], entries: 9 });
    });

    it('are never fetched while archiving a season', async () => {
      // Only once the standings are in `archive_seasons` in full does a season
      // qualify, so a season Blizzard will not serve never costs a request.
      await service.archiveSeason(41, 'us');

      expect(getSeasonRewards).not.toHaveBeenCalled();
      expect(recordSeason.mock.calls[0][0]).not.toHaveProperty('rewards');
    });

    it('are asked for only the seasons the archive holds, in the configured regions', async () => {
      await service.archivePendingRewards();

      expect(seasonsAwaitingRewards).toHaveBeenCalledWith(['us', 'eu']);
      expect(getSeasonRewards.mock.calls).toEqual([['us', 41]]);
      // One request per season: no season index, bracket list or season record.
      expect(getSeasonIndex).not.toHaveBeenCalled();
      expect(getBrackets).not.toHaveBeenCalled();
      expect(getSeason).not.toHaveBeenCalled();
    });

    it('records the cutoffs and titles on the season', async () => {
      const result = await service.archivePendingRewards();

      expect(result).toEqual({ seasons: 1, fetched: 1, failed: 0, pending: 0 });
      expect(recordRewards).toHaveBeenCalledWith(
        41,
        'us',
        [
          expect.objectContaining({
            bracket: '3v3',
            ratingCutoff: 3134,
            title: 'Galactic Gladiator: Midnight Season 1',
          }),
          expect.objectContaining({
            bracket: 'shuffle-warrior-fury',
            ratingCutoff: 3184,
            title: 'Galactic Legend: Midnight Season 1',
          }),
        ],
        // The season's achievement rewards, read with the titles (mocked empty here).
        [],
        expect.any(Date),
      );
    });

    it('looks each spec up once, not once per season', async () => {
      seasonsAwaitingRewards.mockResolvedValue([
        { seasonId: 41, region: 'us' },
        { seasonId: 40, region: 'eu' },
      ]);

      await service.archivePendingRewards();

      expect(getSeasonRewards).toHaveBeenCalledTimes(2);
      expect(getSpecialization).toHaveBeenCalledOnce();
      expect(getSpecialization).toHaveBeenCalledWith('us', 72);
    });

    it('tells two specs with the same name apart by their class', async () => {
      summariseStored.mockResolvedValue({
        brackets: ['shuffle-paladin-holy', 'shuffle-priest-holy'],
        entries: 9,
      });
      getSeasonRewards.mockResolvedValue([legend(65, 'Holy', 2400), legend(257, 'Holy', 2600)]);

      await service.archivePendingRewards();

      const [, , rewards] = recordRewards.mock.calls[0];
      expect(
        rewards.map((reward: { bracket: string; ratingCutoff: number }) => [
          reward.bracket,
          reward.ratingCutoff,
        ]),
      ).toEqual([
        ['shuffle-paladin-holy', 2400],
        ['shuffle-priest-holy', 2600],
      ]);
    });

    it.each([403, 404])(
      'records a %i as failed, so the season is never asked again',
      async (status) => {
        getSeasonRewards.mockRejectedValue(refused(status));

        const result = await service.archivePendingRewards();

        expect(result).toEqual({ seasons: 1, fetched: 0, failed: 1, pending: 0 });
        expect(recordRewardsFailure).toHaveBeenCalledWith(41, 'us', {
          statusCode: status,
          reason: expect.stringContaining(String(status)),
          at: expect.any(Date),
        });
        expect(recordRewards).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a 5xx', refused(503)],
      ['a timeout', new Error('Timeout awaiting request for 10000ms')],
    ])('leaves the season pending after %s, to be retried', async (_label, error) => {
      getSeasonRewards.mockRejectedValue(error);

      const result = await service.archivePendingRewards();

      expect(result).toEqual({ seasons: 1, fetched: 0, failed: 0, pending: 1 });
      expect(recordRewards).not.toHaveBeenCalled();
      expect(recordRewardsFailure).not.toHaveBeenCalled();
    });

    it('asks each season once per pass however it fails', async () => {
      seasonsAwaitingRewards.mockResolvedValue([
        { seasonId: 41, region: 'us' },
        { seasonId: 40, region: 'us' },
      ]);
      getSeasonRewards.mockRejectedValue(refused(503));

      await service.archivePendingRewards();

      expect(getSeasonRewards.mock.calls).toEqual([
        ['us', 41],
        ['us', 40],
      ]);
    });

    it('does not record rewards with their ladders missing when a spec lookup fails', async () => {
      // Recorded without the class, the Fury reward would be dropped for good.
      getSpecialization.mockRejectedValue(new Error('socket hang up'));

      const result = await service.archivePendingRewards();

      expect(result.pending).toBe(1);
      expect(recordRewards).not.toHaveBeenCalled();
      expect(recordRewardsFailure).not.toHaveBeenCalled();
    });

    it('keeps the rest when Blizzard does not recognise one spec', async () => {
      getSeasonRewards.mockResolvedValue([GLADIATOR, legend(9999, 'Mystery', 2000)]);

      await service.archivePendingRewards();

      const [, , rewards] = recordRewards.mock.calls[0];
      expect(rewards.map((reward: { bracket: string }) => reward.bracket)).toEqual(['3v3']);
    });

    it('yields to live ingestion, leaving every season pending', async () => {
      await coordinator.duringSweep(async () => {
        const result = await service.archivePendingRewards();

        expect(result).toEqual({ seasons: 1, fetched: 0, failed: 0, pending: 1 });
        expect(getSeasonRewards).not.toHaveBeenCalled();
      });
    });
  });
});
