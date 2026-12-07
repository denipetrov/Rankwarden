import { describe, expect, it } from 'vitest';

import { LEGACY_PVP_SEASONS } from './legacy-pvp-seasons.js';

describe('LEGACY_PVP_SEASONS', () => {
  it('covers every season before the first Blizzard serves rewards for, once each', () => {
    expect(LEGACY_PVP_SEASONS.map((season) => season.seasonId)).toEqual(
      Array.from({ length: 26 }, (_, index) => index + 1),
    );
    expect(new Set(LEGACY_PVP_SEASONS.map((season) => season.label)).size).toBe(26);
  });

  it("gives every season a Gladiator title and the season's Gladiator mount", () => {
    for (const season of LEGACY_PVP_SEASONS) {
      const titles = season.achievements.map((achievement) => achievement.title);
      const mounts = season.achievements.flatMap((achievement) =>
        achievement.mount ? [achievement.mount.name] : [],
      );

      expect(
        titles.some((title) => title?.endsWith('Gladiator')),
        `season ${season.seasonId}`,
      ).toBe(true);
      expect(mounts.length, `season ${season.seasonId}`).toBeGreaterThan(0);
    }
  });

  it('never assigns one achievement to two seasons', () => {
    const ids = LEGACY_PVP_SEASONS.flatMap((season) =>
      season.achievements.flatMap((achievement) =>
        achievement.achievementId === null ? [] : [achievement.achievementId],
      ),
    );

    expect(new Set(ids).size).toBe(ids.length);
  });
});
