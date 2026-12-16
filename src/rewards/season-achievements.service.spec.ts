import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';

import type { AchievementApi } from '../blizzard/achievement.api.js';
import type { PvpApi } from '../blizzard/pvp.api.js';
import type { Env } from '../config/env.schema.js';
import { SeasonAchievementsService } from './season-achievements.service.js';

function serviceWith(rewardNames: string[], ttlMs = 60_000) {
  const getSeasonRewards = vi.fn(async () =>
    rewardNames.map((name, i) => ({ achievement: { id: i + 1, name } })),
  );
  const service = new SeasonAchievementsService(
    { get: () => ttlMs } as unknown as ConfigService<Env, true>,
    {} as AchievementApi,
    { getSeasonRewards } as unknown as PvpApi,
  );

  return { service, getSeasonRewards };
}

describe('SeasonAchievementsService.pvpSeasonLabel', () => {
  it('reads the reward index once per season and keeps the label', async () => {
    const { service, getSeasonRewards } = serviceWith([
      'Gladiator: Midnight Season 1',
      'Legend: Midnight Season 1',
    ]);

    expect(await service.pvpSeasonLabel('us', 41)).toBe('Midnight Season 1');
    expect(await service.pvpSeasonLabel('eu', 41)).toBe('Midnight Season 1');
    expect(getSeasonRewards).toHaveBeenCalledTimes(1);
  });

  it('keeps a season with no label as null, without asking again', async () => {
    const { service, getSeasonRewards } = serviceWith(['Hero of the Horde: Venomous']);

    expect(await service.pvpSeasonLabel('us', 12)).toBeNull();
    expect(await service.pvpSeasonLabel('us', 12)).toBeNull();
    expect(getSeasonRewards).toHaveBeenCalledTimes(1);
  });

  it('asks again when the cache is off', async () => {
    const { service, getSeasonRewards } = serviceWith(['Gladiator: Midnight Season 1'], 0);

    await service.pvpSeasonLabel('us', 41);
    await service.pvpSeasonLabel('us', 41);
    expect(getSeasonRewards).toHaveBeenCalledTimes(2);
  });
});
