import { describe, expect, it } from 'vitest';

import { labelOfSeasonName, seasonExpansions } from './season-expansions.js';

describe('seasonExpansions', () => {
  it("takes a season's known expansion, else the one its label's expansion name has", () => {
    const expansions = seasonExpansions(
      [
        { seasonId: 26, label: 'Battle for Azeroth Season 1' },
        // No Mythic+ season was matched to 27-31: their labels place them.
        { seasonId: 27, label: 'Battle for Azeroth Season 2' },
        { seasonId: 30, label: 'Shadowlands Season 1' },
        { seasonId: 32, label: 'Shadowlands Season 3' },
        // A new season, before its Mythic+ season is matched.
        { seasonId: 43, label: 'Midnight Season 3' },
        { seasonId: 42, label: 'Midnight Season 2' },
      ],
      new Map([
        [26, 7],
        [32, 8],
        [42, 11],
      ]),
    );

    expect(Object.fromEntries(expansions)).toEqual({
      26: 7,
      27: 7,
      30: 8,
      32: 8,
      42: 11,
      43: 11,
    });
  });

  it('leaves a season null when nothing says, and a name two expansions claim unmatched', () => {
    const expansions = seasonExpansions(
      [
        { seasonId: 50, label: null },
        { seasonId: 51, label: 'Unknown Season 1' },
        { seasonId: 60, label: 'Twin Season 1' },
        { seasonId: 61, label: 'Twin Season 2' },
        { seasonId: 62, label: 'Twin Season 3' },
      ],
      new Map([
        [60, 12],
        [61, 13],
      ]),
    );

    expect(Object.fromEntries(expansions)).toEqual({
      50: null,
      51: null,
      60: 12,
      61: 13,
      62: null,
    });
  });

  it("reads the label in Blizzard's season name", () => {
    expect(labelOfSeasonName('Player vs. Player (Midnight Season 2)')).toBe('Midnight Season 2');
    expect(labelOfSeasonName('Player vs. Player')).toBeNull();
    expect(labelOfSeasonName(null)).toBeNull();
  });
});
