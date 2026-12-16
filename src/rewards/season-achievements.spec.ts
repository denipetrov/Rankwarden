import { describe, expect, it } from 'vitest';

import {
  distinctRewards,
  mplusSeasonCandidates,
  parseSeasonLabel,
  pvpSeasonAchievements,
  seasonLabelOf,
  titleIn,
  toSeasonAchievement,
} from './season-achievements.js';

const ref = (id: number, name: string) => ({ id, name });

describe('season labels', () => {
  it("reads the label most of a season's title achievements carry", () => {
    expect(
      seasonLabelOf([
        'Venomous Legend: Midnight Season 2',
        'Venomous Gladiator: Midnight Season 2',
        'Hero of the Alliance: Venomous',
        'Hero of the Horde: Venomous',
        'Venomous Marshal: Midnight Season 2',
      ]),
    ).toBe('Midnight Season 2');
    expect(seasonLabelOf(['Corrupted Gladiator: Battle for Azeroth Season 4'])).toBe(
      'Battle for Azeroth Season 4',
    );
  });

  it('has none when no title carries one', () => {
    expect(seasonLabelOf(['Hero of the Horde: Venomous'])).toBeNull();
    expect(seasonLabelOf([])).toBeNull();
  });

  it('parses a label into expansion and season', () => {
    expect(parseSeasonLabel('The War Within Season 3')).toEqual({
      expansion: 'The War Within',
      season: 3,
    });
    expect(parseSeasonLabel('Venomous')).toBeNull();
  });
});

describe('PvP season achievements', () => {
  it("keeps the category's achievements with the season's label, and the titles", () => {
    const category = [
      ref(62930, 'Gladiator: Midnight Season 2'),
      ref(62922, 'Venomous Gladiator: Midnight Season 2'),
      ref(61000, 'Gladiator: Midnight Season 1'),
      ref(62950, 'Strategist: Midnight Season 2'),
      ref(5000, 'Arena Master'),
    ];
    const titles = [
      ref(62922, 'Venomous Gladiator: Midnight Season 2'),
      ref(62954, 'Hero of the Horde: Venomous'),
    ];

    expect(
      pvpSeasonAchievements(category, 'Midnight Season 2', titles).map((entry) => entry.id),
    ).toEqual([62922, 62930, 62950, 62954]);
  });
});

describe('Mythic+ season candidates', () => {
  const index = [
    ref(13079, 'Battle for Azeroth Keystone Conqueror: Season One'),
    ref(13080, 'Battle for Azeroth Keystone Master: Season One'),
    ref(13448, 'Battle for Azeroth Keystone Conqueror: Season Two'),
    ref(13780, 'Battle for Azeroth Keystone Conqueror: Season Three'),
    ref(14145, 'Battle for Azeroth Keystone Master: Season Four'),
    ref(14144, 'Battle for Azeroth Keystone Conqueror: Season Four'),
    ref(62445, 'Midnight Keystone Explorer: Season 2'),
    ref(62447, 'Midnight Keystone Master: Season 2'),
    ref(61256, 'Midnight Keystone Master: Season 1'),
    ref(63690, 'Midnight Keystone Myth: Season 2'),
    ref(62436, 'Venomous Hero: Midnight Season 2'),
    ref(62930, 'Gladiator: Midnight Season 2'),
    ref(62437, 'Keystone Hero: The Blinding Vale'),
  ];

  it('ranks a spelled-out season by the order Blizzard added it, not by the word', () => {
    expect(
      mplusSeasonCandidates(index, 'Battle for Azeroth Season 4').keystone.map((e) => e.id),
    ).toEqual([14144, 14145]);
  });

  it('reads a numbered season from its name, so a one-off keystone achievement moves nothing', () => {
    const withOneOff = [
      ...index,
      // Added between the two seasons, as an event or a Remix would be.
      ref(61900, 'Midnight Keystone Master: Season Remix'),
      ref(61901, 'Midnight Keystone Hero: Legion Remix'),
    ];

    expect(
      mplusSeasonCandidates(withOneOff, 'Midnight Season 1').keystone.map((e) => e.id),
    ).toEqual([61256]);
    expect(
      mplusSeasonCandidates(withOneOff, 'Midnight Season 2').keystone.map((e) => e.id),
    ).toEqual([62445, 62447, 63690]);
  });

  it('ranks only spelled-out seasons, so a numbered one-off takes no place among them', () => {
    const withNumbered = [...index, ref(13200, 'Battle for Azeroth Keystone Master: Season 9')];

    expect(
      mplusSeasonCandidates(withNumbered, 'Battle for Azeroth Season 2').keystone.map((e) => e.id),
    ).toEqual([13448]);
  });

  it('picks a numbered season, and lists what else ends in the label', () => {
    const { keystone, labelled } = mplusSeasonCandidates(index, 'Midnight Season 2');

    expect(keystone.map((entry) => entry.id)).toEqual([62445, 62447, 63690]);
    // The PvP one is listed too; the caller keeps only the keystone category's.
    expect(labelled.map((entry) => entry.id)).toEqual([62436, 62930]);
  });

  it('finds nothing for an expansion with no keystone achievements', () => {
    expect(mplusSeasonCandidates(index, 'Legion Season 3')).toEqual({ keystone: [], labelled: [] });
  });
});

describe('reading an achievement', () => {
  const mounts = new Map([["Venomous Gladiator's Goredrake", 2821]]);

  it('names the title and resolves a mount through the mount index', () => {
    expect(
      toSeasonAchievement(
        {
          id: 62930,
          name: 'Gladiator: Midnight Season 2',
          reward_description: 'Seasonal Character Title: Gladiator',
          reward_item: { id: 275302, name: "Venomous Gladiator's Goredrake" },
        },
        mounts,
      ),
    ).toEqual({
      achievementId: 62930,
      name: 'Gladiator: Midnight Season 2',
      reward: 'Seasonal Character Title: Gladiator',
      title: 'Gladiator',
      // Model and image come from the mount's own record, read by the service.
      mount: {
        id: 2821,
        name: "Venomous Gladiator's Goredrake",
        creatureDisplayId: null,
        image: null,
      },
      item: { id: 275302, name: "Venomous Gladiator's Goredrake" },
    });
  });

  it('keeps an item that is not a mount as an item only', () => {
    expect(
      toSeasonAchievement(
        {
          id: 62911,
          name: 'Rival II: Midnight Season 2',
          reward_description: 'Weapon Illusion: Venomous',
          reward_item: { id: 275062, name: 'Illusion: Venomcoil' },
        },
        mounts,
      ),
    ).toMatchObject({ title: null, mount: null, item: { id: 275062 } });
  });

  it('drops an achievement that awards nothing', () => {
    expect(toSeasonAchievement({ id: 1, name: 'Combatant II: Midnight Season 2' }, mounts)).toBe(
      null,
    );
  });

  it('reads only a title the reward text names', () => {
    expect(titleIn('Character Title: Venomous Legend')).toBe('Venomous Legend');
    expect(titleIn('Reward: Pennant & Seasonal Character Title')).toBeNull();
  });
});

describe('one entry per reward', () => {
  const combatant = (achievementId: number) => ({
    achievementId,
    name: 'Fearless Combatant',
    reward: 'Mount Reward: Vicious Saddle',
    title: null,
    mount: null,
    item: { id: 103533, name: 'Vicious Saddle' },
  });
  const hero = (achievementId: number, faction: string) => ({
    achievementId,
    name: `Hero of the ${faction}: Fearless`,
    reward: null,
    title: `Hero of the ${faction}`,
    mount: null,
    item: null,
  });

  it("keeps the first of a faction's copies that award the same", () => {
    expect(distinctRewards([combatant(11003), combatant(11004)])).toEqual([combatant(11003)]);
  });

  it('keeps achievements that differ in name', () => {
    const heroes = [hero(11030, 'Alliance'), hero(11029, 'Horde')];
    expect(distinctRewards(heroes)).toEqual(heroes);
  });
});
