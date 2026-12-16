import { describe, expect, it } from 'vitest';

import {
  journalInstancesFor,
  mountOfItem,
  namesMatch,
  namesRaid,
  raidFeats,
  raidHasEnded,
} from './raid-rewards.js';

describe('matching Raider.io names to Blizzard’s', () => {
  it('takes the same name, whatever its case or apostrophe', () => {
    expect(namesMatch("Ula'tek", 'ula’tek')).toBe(true);
  });

  it('takes a re-release by its own prefix', () => {
    expect(namesMatch('Fated Castle Nathria', 'Castle Nathria')).toBe(true);
    expect(namesMatch('Awakened Eranog', 'Eranog')).toBe(true);
  });

  it('takes a boss without the epithet Blizzard adds after a comma', () => {
    expect(namesMatch('Dimensius', 'Dimensius, the All-Devouring')).toBe(true);
  });

  it('refuses a name that only shares a word', () => {
    expect(namesMatch('Castle Nathria', 'Nathria')).toBe(true);
    expect(namesMatch('Nathria', 'Castle Nathria')).toBe(false);
    expect(namesMatch('Abyssal Castle', 'Castle Nathria')).toBe(false);
  });
});

describe("a raid's Adventure Guide raids", () => {
  const instances = [
    { id: 1, name: 'The Voidspire', encounters: [{ name: 'Crown of the Cosmos' }] },
    { id: 2, name: 'The Dreamrift', encounters: [{ name: 'Chimaerus, the Undreamt God' }] },
    { id: 3, name: 'Midnight', encounters: [{ name: 'A World Boss' }] },
    { id: 4, name: 'Castle Nathria', encounters: [{ name: 'Sire Denathrius' }] },
  ];

  it('are those its name matches', () => {
    expect(
      journalInstancesFor({ name: 'Fated Castle Nathria', encounters: [] }, instances),
    ).toEqual([4]);
  });

  it('are, for a tier listed as one raid, those whose bosses are all its own', () => {
    expect(
      journalInstancesFor(
        {
          name: 'MN Tier 1 (VS / DR)',
          encounters: [{ name: 'Crown of the Cosmos' }, { name: 'Chimaerus' }],
        },
        instances,
      ),
    ).toEqual([1, 2]);
  });

  it('are none when nothing matches', () => {
    expect(
      journalInstancesFor({ name: 'Unknown', encounters: [{ name: 'Nobody' }] }, instances),
    ).toEqual([]);
  });
});

describe("a raid's achievements", () => {
  it('name the raid in their name or description, with or without "The"', () => {
    expect(
      namesRaid({ name: "Mythic: Ula'tek", description: "Defeat Ula'tek in the Venomous Abyss." }, [
        'The Venomous Abyss',
      ]),
    ).toBe(true);
    expect(
      namesRaid({ name: 'Mythic: Liberation of Undermine' }, ['Liberation of Undermine']),
    ).toBe(true);
    expect(
      namesRaid({ name: 'Mythic: Crown of the Cosmos', description: 'in The Voidspire' }, [
        'The Venomous Abyss',
      ]),
    ).toBe(false);
  });

  it("include its Ahead of the Curve and Cutting Edge, by its bosses' exact names", () => {
    const index = [
      { id: 3, name: "Cutting Edge: Ula'tek" },
      { id: 2, name: "Ahead of the Curve: Ula'tek" },
      { id: 4, name: 'Ahead of the Curve: The Jailer' },
      { id: 5, name: "Mythic: Ula'tek" },
    ];

    expect(raidFeats(index, ["Ula'tek", 'The Eye of the Jailer'])).toEqual([
      {
        achievementId: 2,
        name: "Ahead of the Curve: Ula'tek",
        kind: 'ahead-of-the-curve',
        encounterName: "Ula'tek",
      },
      {
        achievementId: 3,
        name: "Cutting Edge: Ula'tek",
        kind: 'cutting-edge',
        encounterName: "Ula'tek",
      },
    ]);
  });
});

describe('the mount an item teaches', () => {
  const mounts = [
    { id: 1, name: 'Felblaze Infernal' },
    { id: 2, name: 'Zereth Overseer' },
    { id: 3, name: 'Vicious War Bear' },
    { id: 4, name: 'Vicious War Bear' },
  ];

  it('is the one named as its Use spell', () => {
    expect(
      mountOfItem({ name: 'Living Infernal Core', spellNames: ['Felblaze Infernal'] }, mounts),
    ).toBe(1);
  });

  it('is, failing that, the one the item is named as or for', () => {
    expect(
      mountOfItem({ name: 'Fractal Cypher of the Zereth Overseer', spellNames: [] }, mounts),
    ).toBe(2);
  });

  it('is none when two mounts share the name', () => {
    expect(
      mountOfItem({ name: 'Vicious War Bear', spellNames: ['Vicious War Bear'] }, mounts),
    ).toBeNull();
  });
});

describe('a raid that has ended', () => {
  const now = new Date('2026-12-11T00:00:00Z');

  it('has closed in every region', () => {
    expect(raidHasEnded({ us: new Date('2025-01-01'), eu: new Date('2025-01-02') }, now)).toBe(
      true,
    );
    expect(raidHasEnded({ us: new Date('2025-01-01'), eu: new Date('2030-01-01') }, now)).toBe(
      false,
    );
  });

  it('has an end at all', () => {
    expect(raidHasEnded({}, now)).toBe(false);
  });
});
