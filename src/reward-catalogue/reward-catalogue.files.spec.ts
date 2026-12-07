import { describe, expect, it } from 'vitest';

import mplusFile from './data/mplus-season-rewards.json' with { type: 'json' };
import pvpFile from './data/pvp-season-rewards.json' with { type: 'json' };
import { KNOWN_PVP_SEASONS } from './pvp-seasons.js';
import { mplusCatalogueFileSchema, pvpCatalogueFileSchema } from './reward-catalogue.schema.js';

/**
 * The checked-in catalogue, as the service will load it. A hand edit that
 * breaks the shape fails here before it can fail a start.
 */
describe('checked-in reward catalogue', () => {
  const pvp = pvpCatalogueFileSchema.parse(pvpFile).seasons;
  const mplus = mplusCatalogueFileSchema.parse(mplusFile).seasons;

  it('has every PvP season from the first, with no gaps, as the known list names them', () => {
    expect(pvp.map((season) => season.seasonId)).toEqual(
      Array.from({ length: pvp.length }, (_, index) => index + 1),
    );
    for (const season of pvp) {
      const known = KNOWN_PVP_SEASONS.find((entry) => entry.seasonId === season.seasonId);
      expect(season, `season ${season.seasonId}`).toMatchObject({
        expansion: known?.expansion,
        expansionSeason: known?.expansionSeason,
        prefix: known?.prefix,
      });
    }
  });

  it("names a Gladiator mount for every PvP season, and a Vicious pair from Shadowlands'", () => {
    for (const season of pvp) {
      expect(season.gladiatorMount, `season ${season.seasonId}`).not.toBeNull();
      if (season.seasonId >= 30) {
        expect(
          season.viciousMounts.map((mount) => mount.faction).sort(),
          `season ${season.seasonId}`,
        ).toEqual(['ALLIANCE', 'HORDE']);
      }
    }
  });

  it('gives every set at least one class and its pieces, each with a display id', () => {
    for (const season of pvp) {
      for (const set of season.sets) {
        expect(set.classes.length, `${season.seasonId} ${set.name}`).toBeGreaterThan(0);
        expect(set.pieces.length, `${season.seasonId} ${set.name}`).toBeGreaterThan(0);
        expect(
          set.pieces.every((piece) => piece.displayId > 0),
          `${season.seasonId} ${set.name}`,
        ).toBe(true);
      }
    }
  });

  it('keeps one entry per Mythic+ season, each with a title or a mount', () => {
    expect(new Set(mplus.map((season) => season.slug)).size).toBe(mplus.length);
    for (const season of mplus) {
      expect(
        season.rewards.some((reward) => reward.title !== null || reward.mount !== null),
        season.slug,
      ).toBe(true);
    }
  });
});
