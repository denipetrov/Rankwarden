import { describe, expect, it } from 'vitest';

import {
  descriptionLabels,
  gearType,
  gladiatorPrefix,
  gladiatorSet,
  gladiatorSetSeasons,
  placeGladiatorSets,
  seasonLookup,
  useTextPrefixes,
} from './gladiator-sets.js';

/**
 * Seasons 1, 12 and 13 (no label in their achievements' names), Legion
 * seasons 21-25 and Midnight Season 2, as their stored achievements read.
 */
const SEASONS = [
  { seasonId: 1, titles: ['Gladiator'], names: ['Gladiator'] },
  {
    seasonId: 12,
    titles: ['Malevolent Gladiator'],
    names: ['Malevolent Gladiator', 'Duelist'],
  },
  {
    seasonId: 13,
    titles: ['Tyrannical Gladiator'],
    names: ['Tyrannical Gladiator', 'Duelist'],
  },
  ...[
    [21, 'Cruel', 3],
    [22, 'Ferocious', 4],
    [23, 'Fierce', 5],
    [24, 'Dominant', 6],
    [25, 'Demonic', 7],
  ].map(([seasonId, prefix, season]) => ({
    seasonId: seasonId as number,
    titles: [`${prefix} Gladiator`, 'Gladiator', 'Duelist'],
    names: [
      `${prefix} Gladiator: Legion Season ${season}`,
      `Gladiator: Legion Season ${season}`,
      `${prefix} Combatant`,
    ],
  })),
  {
    seasonId: 42,
    titles: ['Venomous Gladiator', 'Hero of the Horde'],
    names: ['Venomous Gladiator: Midnight Season 2', 'Hero of the Horde: Venomous'],
  },
];

describe('Gladiator sets', () => {
  it('knows a Gladiator or Elite set by its name, and reads its season prefix', () => {
    expect(gladiatorSet("Ensemble: Elite Cruel Gladiator's Satin Armor")).toEqual({
      kind: 'armor',
      elite: true,
      prefix: 'Cruel',
    });
    expect(gladiatorSet("Ensemble: Cruel Gladiator's Satin Armor")).toEqual({
      kind: 'armor',
      elite: false,
      prefix: 'Cruel',
    });
    expect(gladiatorSet("Ensemble: Elite Venomous Gladiator's Warrior Armor")?.prefix).toBe(
      'Venomous',
    );
    expect(gladiatorSet("Ensemble: Gladiator's Plate Armor")).toEqual({
      kind: 'armor',
      elite: false,
      prefix: null,
    });

    // Honor sets, and everything else.
    expect(gladiatorSet("Ensemble: Cruel Combatant's Satin Armor")).toBeNull();
    expect(gladiatorSet("Ensemble: Venomous Aspirant's Warrior Armor")).toBeNull();
    expect(gladiatorSet('Ensemble: Regalia of the Burning Scroll')).toBeNull();
    expect(gladiatorSet('Ensemble: Cloaks of the Lost Gladiator')).toBeNull();
  });

  it('knows an arsenal the same way, and types each kind', () => {
    const elite = gladiatorSet("Arsenal: Elite Crimson Gladiator's Weapons");
    const plain = gladiatorSet("Arsenal: Gladiator's Weapons");
    const sinful = gladiatorSet("Arsenal: Sinful Gladiator's Revendreth Weapons");

    expect(elite).toEqual({ kind: 'weapons', elite: true, prefix: 'Crimson' });
    expect(plain).toEqual({ kind: 'weapons', elite: false, prefix: null });
    expect(sinful).toEqual({ kind: 'weapons', elite: false, prefix: 'Sinful' });
    expect(gearType(elite!)).toBe('elite-weapons');
    expect(gearType(plain!)).toBe('gladiator-weapons');
    expect(gearType(gladiatorSet("Ensemble: Cruel Gladiator's Satin Armor")!)).toBe(
      'gladiator-set',
    );
    expect(gearType(gladiatorSet("Ensemble: Elite Cruel Gladiator's Satin Armor")!)).toBe(
      'elite-set',
    );

    expect(gladiatorSet("Arsenal: Venomous Aspirant's Weapons")).toBeNull();
    expect(gladiatorSet("Arsenal: Venomous Warmonger's Weapons")).toBeNull();
    expect(gladiatorSet('Arsenal: Hellbloom Sword')).toBeNull();
  });

  it("reads a season's prefix from its prefixed Gladiator title only", () => {
    expect(gladiatorPrefix('Cruel Gladiator')).toBe('Cruel');
    expect(gladiatorPrefix('Gladiator')).toBeNull();
    expect(gladiatorPrefix('Hero of the Horde')).toBeNull();
    expect(gladiatorPrefix('Venomous Legend')).toBeNull();
  });

  it('reads every season a description names, in the forms Blizzard writes', () => {
    expect(descriptionLabels('Legion Season 1 & 2 Elite')).toEqual([
      'Legion Season 1',
      'Legion Season 2',
    ]);
    expect(descriptionLabels('Legion Season 5, 6, & 7 Elite')).toEqual([
      'Legion Season 5',
      'Legion Season 6',
      'Legion Season 7',
    ]);
    expect(descriptionLabels('Midnight Season 2')).toEqual(['Midnight Season 2']);
    expect(descriptionLabels('The War Within Season 3')).toEqual(['The War Within Season 3']);
    expect(descriptionLabels('Season 13')).toEqual(['Season 13']);
    expect(descriptionLabels('Shadowlands Season 3 & 4')).toEqual([
      'Shadowlands Season 3',
      'Shadowlands Season 4',
    ]);
    expect(descriptionLabels('Gladiator Elite')).toEqual([]);
  });

  it('places a Legion set in every season it served, and a later one in its own', () => {
    const lookup = seasonLookup(SEASONS);

    expect(
      gladiatorSetSeasons(
        {
          name: "Ensemble: Elite Fierce Gladiator's Satin Armor",
          description: 'Legion Season 5, 6, & 7 Elite',
        },
        lookup,
      ),
    ).toEqual([23, 24, 25]);
    expect(
      gladiatorSetSeasons(
        {
          name: "Ensemble: Elite Cruel Gladiator's Satin Armor",
          description: 'Legion Season 3 & 4 Elite',
        },
        lookup,
      ),
    ).toEqual([21, 22]);
    expect(
      gladiatorSetSeasons(
        {
          name: "Ensemble: Elite Venomous Gladiator's Warrior Armor",
          description: 'Midnight Season 2',
        },
        lookup,
      ),
    ).toEqual([42]);
  });

  it('reads the sets a Use text names', () => {
    expect(
      useTextPrefixes(
        "Use: Collect the appearances of the Gladiator's and Merciless Gladiator's weapons sets.",
      ),
    ).toEqual(['', 'Merciless']);
    expect(
      useTextPrefixes("Use: Collect the appearances of the Ruthless  Gladiator's weapons set."),
    ).toEqual(['Ruthless']);
    expect(
      useTextPrefixes(
        "Use: Collect the appearances of the Elite Vindictive Gladiator's Plate armor set.",
      ),
    ).toEqual(['Vindictive']);
    expect(
      useTextPrefixes(
        "Use: Collect the appearances of the Sinful Gladiator's Revendreth weapon set.",
      ),
    ).toEqual(['Sinful']);
    // Names no set, and an honor set.
    expect(
      useTextPrefixes("Use: Collect the appearances of the Gladiator's Ragged Armor."),
    ).toEqual([]);
    expect(
      useTextPrefixes("Use: Collect the appearances of the Aspiring Aspirant's Regalia armor set."),
    ).toEqual([]);
  });

  it('gives the plain prefix to the one season whose only Gladiator title is plain', () => {
    const lookup = seasonLookup(SEASONS);
    expect(lookup.byPrefix.get('')).toBe(1);

    // The first season's arsenal: no prefix, no description, its Use text names
    // seasons 1 and 2 (2 is not stored here).
    expect(
      gladiatorSetSeasons(
        {
          name: "Arsenal: Gladiator's Weapons",
          description: null,
          useText:
            "Use: Collect the appearances of the Gladiator's and Merciless Gladiator's weapons sets.",
        },
        lookup,
      ),
    ).toEqual([1]);
    expect(
      gladiatorSetSeasons(
        {
          name: "Ensemble: Gladiator's Ragged Armor",
          description: null,
          useText: "Use: Collect the appearances of the Gladiator's Ragged Armor.",
        },
        lookup,
      ),
    ).toEqual([]);
    // Two seasons with only the plain title: neither gets it.
    expect(
      seasonLookup([
        { seasonId: 1, titles: ['Gladiator'], names: [] },
        { seasonId: 2, titles: ['Gladiator'], names: [] },
      ]).byPrefix.has(''),
    ).toBe(false);
  });

  it("places a set that names no season by its prefix's other sets", () => {
    const placed = placeGladiatorSets(
      [
        // Season 12's prefix is no title, and its arsenal has no description.
        {
          id: 1,
          name: "Ensemble: Dreadful Gladiator's Plate Armor",
          description: 'Season 12',
        },
        { id: 2, name: "Arsenal: Dreadful Gladiator's Weapons", description: null },
        // An unknown prefix with no description anywhere stays unplaced.
        { id: 3, name: "Arsenal: Unknown Gladiator's Weapons", description: null },
        // No prefix: never borrows.
        { id: 4, name: "Ensemble: Gladiator's Ragged Armor", description: null },
        // A set that places itself keeps its own seasons.
        {
          id: 5,
          name: "Ensemble: Cruel Gladiator's Satin Armor",
          description: 'Legion Season 3 & 4',
        },
      ],
      seasonLookup(SEASONS),
    );

    expect(Object.fromEntries(placed)).toEqual({
      1: [12],
      2: [12],
      3: [],
      4: [],
      5: [21, 22],
    });
  });

  it('places the seasons before Warlords by prefix and overall number', () => {
    const lookup = seasonLookup(SEASONS);

    // Season 1 has no prefix: its description alone places it.
    expect(
      gladiatorSetSeasons(
        { name: "Ensemble: Gladiator's Plate Armor", description: 'Season 1' },
        lookup,
      ),
    ).toEqual([1]);
    // Dreadful is season 12's set, though no title of it says "Dreadful".
    expect(
      gladiatorSetSeasons(
        { name: "Ensemble: Dreadful Gladiator's Plate Armor", description: 'Season 12' },
        lookup,
      ),
    ).toEqual([12]);
    expect(
      gladiatorSetSeasons(
        { name: "Ensemble: Tyrannical Gladiator's Plate Armor", description: 'Season 13' },
        lookup,
      ),
    ).toEqual([13]);
    // An overall number not stored, and a set that names no season.
    expect(
      gladiatorSetSeasons(
        { name: "Ensemble: Gladiator's Plate Armor", description: 'Season 9' },
        lookup,
      ),
    ).toEqual([]);
    expect(
      gladiatorSetSeasons(
        { name: "Ensemble: Gladiator's Ragged Armor", description: null },
        lookup,
      ),
    ).toEqual([]);
  });

  it('falls back to the prefix alone, and to nothing when no season is stored', () => {
    const lookup = seasonLookup(SEASONS);

    expect(
      gladiatorSetSeasons(
        { name: "Ensemble: Elite Cruel Gladiator's Satin Armor", description: null },
        lookup,
      ),
    ).toEqual([21]);
    expect(
      gladiatorSetSeasons(
        {
          name: "Ensemble: Elite Twilight Gladiator's Mage Armor",
          description: 'Midnight Season 3',
        },
        lookup,
      ),
    ).toEqual([]);
  });

  it('leaves out a prefix or label two seasons claim rather than guess', () => {
    const lookup = seasonLookup([
      { seasonId: 50, titles: ['Twin Gladiator'], names: ['Twin Gladiator: Test Season 1'] },
      { seasonId: 51, titles: ['Twin Gladiator'], names: ['Twin Gladiator: Test Season 1'] },
    ]);

    expect(lookup.byPrefix.has('Twin')).toBe(false);
    expect(lookup.byLabel.has('Test Season 1')).toBe(false);
  });
});
