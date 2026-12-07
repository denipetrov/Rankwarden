import type { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GameDataApi } from '../blizzard/game-data.api.js';
import type { PvpApi } from '../blizzard/pvp.api.js';
import type { MplusSeasonService } from '../mplus-season/mplus-season.service.js';
import type { SeasonService } from '../season/season.service.js';
import type {
  ListedMplusSeason,
  RewardCatalogueRepository,
  RuntimeBuildState,
} from './reward-catalogue.repository.js';
import { RewardCatalogueService } from './reward-catalogue.service.js';
import type * as GameTables from './game-tables.js';
import type * as Builder from './reward-catalogue.builder.js';
import type { WagoApi } from './wago.api.js';

vi.mock('./game-tables.js', async (original) => ({
  ...(await original<typeof GameTables>()),
  buildGameTables: () => ({ mounts: [], transmogSets: [], piecesBySet: new Map() }),
}));

const built = vi.hoisted(() => ({ mplus: [] as unknown[] }));
vi.mock('./reward-catalogue.builder.js', async (original) => ({
  ...(await original<typeof Builder>()),
  buildMplusSeasons: () => Promise.resolve(built.mplus),
}));

const DAY = 86_400_000;
const NOW = new Date('2027-06-01T00:00:00Z');

/**
 * The Mythic+ half of the runtime pass, with the upstreams and storage
 * mocked: which seasons it builds, and when a build becomes final.
 */
describe('RewardCatalogueService (Mythic+ seasons at runtime)', () => {
  let listed: ListedMplusSeason[];
  let states: Map<string, RuntimeBuildState>;
  let saved: { slug: string; rewards: unknown[]; state: RuntimeBuildState }[];
  let wagoCalls: number;
  let service: RewardCatalogueService;

  beforeEach(() => {
    listed = [];
    states = new Map();
    saved = [];
    wagoCalls = 0;
    built.mplus = [];

    const repository = {
      pvpRuntimeStates: () => Promise.resolve(new Map()),
      mplusRuntimeStates: () => Promise.resolve(states),
      listedMplusSeasons: () => Promise.resolve(listed),
      saveMplusBuild: (season: { slug: string; rewards: unknown[] }, state: RuntimeBuildState) => {
        saved.push({ slug: season.slug, rewards: season.rewards, state });
        return Promise.resolve(true);
      },
    } as unknown as RewardCatalogueRepository;
    const env: Record<string, unknown> = {
      BLIZZARD_REGIONS: ['us'],
      RAIDERIO_REGIONS: ['us'],
      REWARD_CATALOGUE_SETTLE_MS: 14 * DAY,
    };
    const wago = {
      table: () => {
        wagoCalls++;
        return Promise.resolve('');
      },
    } as unknown as WagoApi;

    service = new RewardCatalogueService(
      { get: (key: string) => env[key] } as unknown as ConfigService<never, true>,
      repository,
      {} as GameDataApi,
      {} as PvpApi,
      wago,
      { getObserved: () => undefined } as unknown as SeasonService,
      { getObserved: () => undefined } as unknown as MplusSeasonService,
    );
  });

  it('reads nothing when every listed season is checked in or cannot have rewards', async () => {
    listed = [
      { slug: 'season-mn-1', ends: [new Date('2026-01-01')] },
      { slug: 'season-7.3.0', ends: [new Date('2018-01-01')] },
      { slug: 'season-bfa-2', ends: [new Date('2019-06-01')] },
    ];

    const result = await service.refresh(NOW);

    expect(result.mplusMissing).toEqual([]);
    expect(wagoCalls).toBe(0);
  });

  it('builds a running season, and keeps rebuilding it', async () => {
    listed = [{ slug: 'season-mn-3', ends: [new Date('2030-01-01')] }];
    built.mplus = [{ slug: 'season-mn-3', rewards: [{ tier: 'master' }], notes: [] }];

    const result = await service.refresh(NOW);

    expect(result.mplusBuilt).toEqual(['season-mn-3']);
    expect(saved).toEqual([
      expect.objectContaining({ state: { endedSeenAt: null, settledAt: null } }),
    ]);
  });

  it('stores nothing for a running season with no rewards yet', async () => {
    listed = [{ slug: 'season-mn-3', ends: [new Date('2030-01-01')] }];

    const result = await service.refresh(NOW);

    expect(result.mplusMissing).toEqual(['season-mn-3']);
    expect(saved).toEqual([]);
  });

  it('stores a finished season with no rewards empty, so that it can settle', async () => {
    listed = [{ slug: 'season-mn-3', ends: [new Date('2027-05-01')] }];

    await service.refresh(NOW);

    expect(saved).toEqual([
      { slug: 'season-mn-3', rewards: [], state: { endedSeenAt: NOW, settledAt: null } },
    ]);
  });

  it('settles a season once it has been over for the settle period', async () => {
    listed = [{ slug: 'season-mn-3', ends: [new Date('2027-05-01')] }];
    states.set('season-mn-3', { endedSeenAt: new Date(NOW.getTime() - 15 * DAY), settledAt: null });

    const result = await service.refresh(NOW);

    expect(result.mplusSettled).toEqual(['season-mn-3']);
    expect(saved[0]?.state).toEqual({
      endedSeenAt: new Date(NOW.getTime() - 15 * DAY),
      settledAt: NOW,
    });
  });

  it('never reads a settled season again', async () => {
    listed = [{ slug: 'season-mn-3', ends: [new Date('2027-05-01')] }];
    states.set('season-mn-3', { endedSeenAt: new Date('2027-05-02'), settledAt: NOW });

    const result = await service.refresh(NOW);

    expect(result.mplusMissing).toEqual([]);
    expect(wagoCalls).toBe(0);
  });
});
