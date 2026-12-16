import type { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BlizzardApiError } from '../blizzard/http/blizzard-api.error.js';
import type { PvpApi } from '../blizzard/pvp.api.js';
import type { SeasonAchievementsService } from '../rewards/season-achievements.service.js';
import type { MplusSeasonRewards } from './entities/mplus-rewards.entity.js';
import type { MplusSeasonDocument } from './entities/mplus-season.entity.js';
import type { MplusCatalogueRepository } from './mplus-catalogue.repository.js';
import { MplusRewardsService } from './mplus-rewards.service.js';

const DAY = 86_400_000;

/** PvP seasons as Blizzard serves them: id and start. 26 is refused, as Blizzard refuses it. */
const PVP_STARTS: Record<number, string> = {
  29: '2020-01-21T15:00:00Z',
  34: '2022-12-13T15:00:00Z',
  42: '2026-08-18T15:00:00Z',
};

const season = (slug: string, start: string, rewards?: MplusSeasonRewards) =>
  ({ slug, starts: { us: new Date(start) }, ends: {}, rewards }) as unknown as MplusSeasonDocument;

/**
 * How a Mythic+ season finds its titles and mounts: through the PvP season
 * that opened with it, all from Blizzard.
 */
describe('MplusRewardsService', () => {
  let recorded: { slug: string; rewards: MplusSeasonRewards }[];
  let getSeason: ReturnType<typeof vi.fn>;
  let forMplusSeason: ReturnType<typeof vi.fn>;
  let service: MplusRewardsService;

  beforeEach(() => {
    recorded = [];
    getSeason = vi.fn(async (_region: string, id: number) => {
      if (!PVP_STARTS[id]) throw new BlizzardApiError(403, `pvp-season/${id}`, 'refused');
      return { id, startsAt: new Date(PVP_STARTS[id]), endsAt: null };
    });
    forMplusSeason = vi.fn(async () => [
      {
        achievementId: 62447,
        name: 'Midnight Keystone Master: Season 2',
        reward: 'Mount: Thing',
        title: null,
        mount: { id: 1, name: 'Thing', creatureDisplayId: null, image: null },
        item: { id: 2, name: 'Thing' },
      },
    ]);
    const env: Record<string, unknown> = {
      BLIZZARD_REGIONS: ['us', 'eu'],
      RAIDERIO_REGIONS: ['us', 'eu'],
      MPLUS_REWARDS_PVP_START_TOLERANCE_MS: 30 * DAY,
    };

    service = new MplusRewardsService(
      { get: (key: string) => env[key] } as unknown as ConfigService<never, true>,
      {
        getSeasonIndex: async () => ({
          seasons: [{ id: 26 }, { id: 29 }, { id: 34 }, { id: 42 }],
          current_season: { id: 42 },
        }),
        getSeason,
      } as unknown as PvpApi,
      {
        pvpSeasonLabel: async (_region: string, id: number) =>
          ({
            29: 'Battle for Azeroth Season 4',
            34: 'Dragonflight Season 1',
            42: 'Midnight Season 2',
          })[id] ?? null,
        forMplusSeason,
      } as unknown as SeasonAchievementsService,
      {
        recordRewards: async (slug: string, rewards: MplusSeasonRewards) => {
          recorded.push({ slug, rewards });
        },
      } as unknown as MplusCatalogueRepository,
    );
  });

  it('matches the PvP season that opened with it and reads its label', async () => {
    await service.recordSeason(season('season-mn-2', '2026-08-18T15:00:00Z'));

    expect(recorded[0]).toMatchObject({
      slug: 'season-mn-2',
      rewards: {
        status: 'ok',
        pvpSeasonId: 42,
        label: 'Midnight Season 2',
        finalised: true,
        achievements: [expect.objectContaining({ achievementId: 62447 })],
      },
    });
    expect(forMplusSeason).toHaveBeenCalledWith('us', 'Midnight Season 2');
  });

  it('accepts a start some days off, as Dragonflight 1 was', async () => {
    await service.recordSeason(season('season-df-1', '2022-11-28T15:00:00Z'));

    expect(recorded[0]?.rewards).toMatchObject({ pvpSeasonId: 34, label: 'Dragonflight Season 1' });
  });

  it('records a season no PvP season opened with as missing, and settles it', async () => {
    await service.recordSeason(season('season-7.3.0', '2017-08-29T15:00:00Z'));

    expect(recorded[0]?.rewards).toMatchObject({
      status: 'missing',
      pvpSeasonId: null,
      achievements: [],
      finalised: true,
    });
  });

  it('asks a refused PvP season only once per process', async () => {
    // A season older than every readable one walks down to the refused ones.
    await service.recordSeason(season('season-7.3.0', '2017-08-29T15:00:00Z'));
    await service.recordSeason(season('season-7.2.0', '2017-03-28T15:00:00Z'));

    expect(getSeason.mock.calls.filter(([, id]) => id === 26)).toHaveLength(1);
  });

  it('reads PvP seasons newest first, and stops at the first that starts before the window', async () => {
    await service.recordSeason(season('season-mn-2', '2026-08-18T15:00:00Z'));
    expect(getSeason.mock.calls.map(([, id]) => id)).toEqual([42, 34]);

    getSeason.mockClear();
    await service.recordSeason(season('season-df-1', '2022-11-28T15:00:00Z'));
    // 42 starts after the window, 34 is the match, 29 starts before: stop.
    expect(getSeason.mock.calls.map(([, id]) => id)).toEqual([42, 34, 29]);
  });

  it('never reads a settled season again', async () => {
    const settled = { status: 'ok', finalised: true } as MplusSeasonRewards;

    expect(await service.recordSeason(season('season-mn-1', '2026-03-24', settled))).toBe(false);
    expect(recorded).toEqual([]);
  });

  it('keeps what was read when a read fails, and gives up after three final tries', async () => {
    forMplusSeason.mockRejectedValue(new Error('timeout'));
    let stored: MplusSeasonRewards | undefined = {
      status: 'ok',
      pvpSeasonId: 42,
      label: 'Midnight Season 2',
      achievements: [],
      fetchedAt: new Date(),
      finalised: true,
      attempts: 0,
    };

    for (let attempt = 1; attempt <= 3; attempt++) {
      stored = { ...stored!, status: 'failed' };
      await service.recordSeason(season('season-mn-2', '2026-08-18T15:00:00Z', stored));
      stored = recorded.at(-1)?.rewards;
    }

    expect(stored).toMatchObject({
      status: 'unavailable',
      attempts: 3,
      label: 'Midnight Season 2',
      lastError: expect.stringMatching(/timeout/),
    });
  });
});
