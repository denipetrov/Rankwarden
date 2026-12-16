import { describe, expect, it } from 'vitest';

import { STATIC_VICIOUS_MOUNTS } from './static-vicious-mounts.js';
import {
  assignViciousMounts,
  isMountItemName,
  isViciousMount,
  pickMountItem,
  type ViciousMountRef,
} from './vicious-mounts.js';

const A = 'ALLIANCE' as const;
const H = 'HORDE' as const;
const mount = (id: number, faction: typeof A | typeof H | null, seasonId: number | null = null) =>
  ({ id, faction, seasonId }) satisfies ViciousMountRef;

/** Season 41's Snaplizards, as shipped, and an older non-seasonal pair. */
const STORED = [mount(2793, H, 41), mount(2794, A, 41), mount(945, A), mount(946, H)];

describe('placing new Vicious mounts', () => {
  it('gives the current season its missing pair', () => {
    expect(assignViciousMounts(STORED, [mount(3002, A), mount(3003, H)], 42)).toEqual(
      new Map([
        [3002, 42],
        [3003, 42],
      ]),
    );
  });

  it("gives a new pair to the next season once the current one's is stored", () => {
    const stored = [...STORED, mount(3002, A, 42), mount(3003, H, 42)];

    expect(assignViciousMounts(stored, [mount(3200, H), mount(3201, A)], 42)).toEqual(
      new Map([
        [3201, 43],
        [3200, 43],
      ]),
    );
  });

  it('leaves a pair beyond the next season for a later run', () => {
    const stored = [...STORED, mount(3002, A, 42), mount(3003, H, 42)];
    const placed = assignViciousMounts(
      stored,
      [mount(3200, A), mount(3201, H), mount(3300, A), mount(3301, H)],
      42,
    );

    expect(placed).toEqual(
      new Map([
        [3200, 43],
        [3201, 43],
      ]),
    );
  });

  it('fills every season after the last stored one, each with the pair closest by id', () => {
    // Shipped data ending at 41; Blizzard has since added three pairs, listed
    // out of order, and season 44 is running.
    const placed = assignViciousMounts(
      STORED,
      [
        mount(3301, H),
        mount(3002, A),
        mount(3150, A),
        mount(3003, H),
        mount(3300, A),
        mount(3149, H),
      ],
      44,
    );

    expect(placed).toEqual(
      new Map([
        [3002, 42],
        [3003, 42],
        [3150, 43],
        [3149, 43],
        [3300, 44],
        [3301, 44],
      ]),
    );
  });

  it("takes each side's mount by its own closeness, not the pair's (Skyflayer is 2150 and 2211)", () => {
    const stored = [mount(2056, A, 37), mount(2057, H, 37)];

    expect(assignViciousMounts(stored, [mount(2211, A), mount(2150, H)], 38)).toEqual(
      new Map([
        [2211, 38],
        [2150, 38],
      ]),
    );
  });

  it('completes a season that has only one side', () => {
    const stored = [...STORED, mount(3002, A, 42)];

    // The Horde mount completes 42; with 42 full, the Alliance one is 43's.
    expect(assignViciousMounts(stored, [mount(3003, H), mount(3100, A)], 42)).toEqual(
      new Map([
        [3003, 42],
        [3100, 43],
      ]),
    );
  });

  it('marks a new mount with no faction as no season’s, and places the rest', () => {
    expect(
      assignViciousMounts(STORED, [mount(2845, null), mount(3002, A), mount(3003, H)], 42),
    ).toEqual(
      new Map([
        [2845, null],
        [3002, 42],
        [3003, 42],
      ]),
    );
  });

  it('places nothing with no season stored to measure from', () => {
    expect(assignViciousMounts([], [mount(3002, A), mount(3003, H)], 42)).toEqual(new Map());
  });

  it('knows a Vicious mount by its name', () => {
    expect(isViciousMount('Vicious Lightbloom Boar')).toBe(true);
    expect(isViciousMount("Venomous Gladiator's Goredrake")).toBe(false);
  });
});

describe("a Vicious mount's item", () => {
  const item = (itemId: number | null) => ({ itemId, itemCandidateIds: [] });

  it('is named as the mount, or for its reins', () => {
    expect(isMountItemName('Vicious War Fox', 'Vicious War Fox')).toBe(true);
    expect(isMountItemName('Vicious War Steed', 'Reins of the Vicious War Steed')).toBe(true);
    expect(isMountItemName('Vicious War Wolf', 'Horn of the Vicious War Wolf')).toBe(true);
    expect(isMountItemName('Vicious War Fox', "Vicious Gladiator's War Fox")).toBe(false);
    expect(isMountItemName('Vicious War Fox', 'Vicious War Fox Barding')).toBe(false);
  });

  it('is the only candidate, or none', () => {
    expect(pickMountItem(A, [{ id: 1, faction: null }])).toEqual(item(1));
    expect(pickMountItem(A, [])).toEqual(item(null));
  });

  it("is the one that requires the mount's side", () => {
    const pair = [
      { id: 1, faction: H },
      { id: 2, faction: A },
    ];

    expect(pickMountItem(A, pair)).toEqual(item(2));
    expect(pickMountItem(H, pair)).toEqual(item(1));
  });

  it('is the one that does not require the other side', () => {
    expect(
      pickMountItem(H, [
        { id: 1, faction: A },
        { id: 2, faction: null },
      ]),
    ).toEqual(item(2));
  });

  it('is not guessed when neither item requires a side (every pair from Dragonflight on): both are candidates', () => {
    expect(
      pickMountItem(A, [
        { id: 7, faction: null },
        { id: 3, faction: null },
      ]),
    ).toEqual({ itemId: null, itemCandidateIds: [3, 7] });
  });

  it("leaves the other side's item out of the candidates", () => {
    expect(
      pickMountItem(A, [
        { id: 1, faction: null },
        { id: 2, faction: null },
        { id: 3, faction: H },
      ]),
    ).toEqual({ itemId: null, itemCandidateIds: [1, 2] });
  });
});

describe('STATIC_VICIOUS_MOUNTS', () => {
  it('gives each season from 26 to 41 one Alliance and one Horde mount', () => {
    for (let seasonId = 26; seasonId <= 41; seasonId++) {
      const pair = STATIC_VICIOUS_MOUNTS.filter((entry) => entry.seasonId === seasonId);

      expect(pair.map((entry) => entry.faction).sort(), `season ${seasonId}`).toEqual([
        'ALLIANCE',
        'HORDE',
      ]);
    }
    expect(
      STATIC_VICIOUS_MOUNTS.filter((entry) => entry.seasonId !== null).every(
        (entry) => entry.seasonId! >= 26 && entry.seasonId! <= 41,
      ),
    ).toBe(true);
  });

  it('gives every mount its own item', () => {
    const items = STATIC_VICIOUS_MOUNTS.map((entry) => entry.itemId);

    expect(items.every((id) => typeof id === 'number')).toBe(true);
    expect(new Set(items).size).toBe(items.length);
    expect(STATIC_VICIOUS_MOUNTS.find((entry) => entry.id === 2793)?.itemId).toBe(257_502);
    expect(STATIC_VICIOUS_MOUNTS.find((entry) => entry.id === 2794)?.itemId).toBe(257_504);
  });

  it('lists each mount once, every one named Vicious and with its image', () => {
    const ids = STATIC_VICIOUS_MOUNTS.map((entry) => entry.id);

    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of STATIC_VICIOUS_MOUNTS) {
      expect(isViciousMount(entry.name), entry.name).toBe(true);
      expect(entry.image, entry.name).toMatch(/^https:\/\/render\.worldofwarcraft\.com\//);
    }
  });
});
