import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import { AccountLinkRegistry } from '../src/account-link/account-link.registry.js';
import {
  ACCOUNT_LINKS_COLLECTION,
  CHARACTERS_COLLECTION,
  MPLUS_CHARACTERS_COLLECTION,
} from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service.js';
import { MplusService } from '../src/mplus/mplus.service.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { postJson } from './support/http.js';
import { expectInvariants } from './support/invariants.js';
import { MplusWorld } from './support/mplus-world.js';
import { World } from './support/world.js';

/** A Mythic+ character the world seeds, which a PvP player is renamed to match. */
const PLAYER = { region: 'us', realmSlug: 'stormrage', name: 'Tank0' } as const;
/** Two opaque account ids, 22 characters of `[A-Za-z0-9_-]`, as Soulseeker derives them. */
const ALICE = 'q7Xk2mP9vR4sT1wY8zB3cD';
const BOB = 'Zz_9-aaaaaaaaaaaaaaaaa';

/**
 * Linking characters to a player account: `POST /accounts/characters`.
 *
 * Soulseeker sends every character of a Battle.net account; the list replaces
 * the account's last one. `characters` follow the Blizzard id, `mplus_characters`
 * the name, and every write follows the list, so a document created after the
 * call carries the account too.
 */
describe('POST /accounts/characters', () => {
  let app: TestApp;
  let db: Db;
  let pvpId: number;
  let other: { id: number; realmSlug: string; name: string };
  const mplusWorld = new MplusWorld();

  const pvp = () => db.collection(CHARACTERS_COLLECTION).findOne({ characterId: pvpId });
  const mplus = () =>
    db.collection(MPLUS_CHARACTERS_COLLECTION).findOne({ key: 'us/stormrage/tank0' });
  const sweep = async () => {
    expect(await app.app.get(LeaderboardService).sweep()).not.toBeNull();
  };
  const send = (body: Record<string, unknown>) => postJson(app.url(), '/accounts/characters', body);
  const player = () => ({ ...PLAYER, characterId: pvpId });
  /** A character no ladder lists. */
  const stranger = { region: 'eu', realmSlug: 'tarren-mill', name: 'Nobody', characterId: 7 };

  beforeAll(async () => {
    mplusWorld.seed('us', 10);
    const world = World.seed({ regions: ['us'], players: 20, seed: 43 });
    const [first, second] = [...world.players.values()];
    first!.name = PLAYER.name;
    first!.realmSlug = PLAYER.realmSlug;
    pvpId = first!.id;
    other = { id: second!.id, realmSlug: second!.realmSlug, name: second!.name };

    app = await bootTestApp(world, { RAIDERIO_REGIONS: 'us' }, undefined, undefined, mplusWorld);
    db = app.app.get(MongoService).db;
    await app.settle();
    await sweep();
    await app.app.get(MplusService).sweep();
    await app.listen();
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await app?.close();
  });

  it('starts every character linked to no account', async () => {
    for (const name of [CHARACTERS_COLLECTION, MPLUS_CHARACTERS_COLLECTION]) {
      expect(await db.collection(name).countDocuments({ accountId: { $ne: null } }), name).toBe(0);
      expect(await db.collection(name).countDocuments({ accountId: { $exists: false } })).toBe(0);
    }
    await expectInvariants(db);
  });

  it('links an account in PvP and Mythic+ at once, and records a character not stored yet', async () => {
    const response = await send({
      accountId: ALICE,
      characters: [{ ...player(), name: 'TANK0' }, stranger],
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      accountId: ALICE,
      characters: 2,
      linked: { characters: 1, mplusCharacters: 1 },
      unlinked: { characters: 0, mplusCharacters: 0 },
    });
    expect((await pvp())!.accountId).toBe(ALICE);
    expect((await mplus())!.accountId).toBe(ALICE);
    expect(await db.collection(CHARACTERS_COLLECTION).countDocuments({ accountId: ALICE })).toBe(1);
    expect(await db.collection(ACCOUNT_LINKS_COLLECTION).countDocuments({ accountId: ALICE })).toBe(
      2,
    );
    expect(app.app.get(AccountLinkRegistry).accountOfKey('eu/tarren-mill/nobody')).toBe(ALICE);
    await expectInvariants(db);
  });

  it('keeps the account through the next sweep and Mythic+ pass, and on documents created later', async () => {
    await sweep();
    await app.app.get(MplusService).sweep();
    expect((await pvp())!.accountId).toBe(ALICE);
    expect((await mplus())!.accountId).toBe(ALICE);

    await db.collection(CHARACTERS_COLLECTION).deleteOne({ characterId: pvpId });
    await db.collection(MPLUS_CHARACTERS_COLLECTION).deleteOne({ key: 'us/stormrage/tank0' });
    await sweep();
    await app.app.get(MplusService).sweep();

    expect((await pvp())!.accountId).toBe(ALICE);
    expect((await mplus())!.accountId).toBe(ALICE);
    await expectInvariants(db);
  });

  it('is idempotent', async () => {
    const links = () =>
      db
        .collection(ACCOUNT_LINKS_COLLECTION)
        .find({}, { projection: { _id: 0 } })
        .sort({ key: 1 })
        .toArray();
    const before = await links();

    const again = await send({
      accountId: ALICE,
      characters: [{ ...player(), name: 'TANK0' }, stranger],
    });

    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ unlinked: { characters: 0, mplusCharacters: 0 } });
    expect(await links()).toEqual(before);
    await expectInvariants(db);
  });

  it('moves a character another account lists: the last login wins', async () => {
    const response = await send({ accountId: BOB, characters: [player()] });

    expect(response.body).toMatchObject({
      linked: { characters: 1, mplusCharacters: 1 },
      unlinked: { characters: 0, mplusCharacters: 0 },
    });
    expect((await pvp())!.accountId).toBe(BOB);
    expect((await mplus())!.accountId).toBe(BOB);
    // Alice keeps what Bob did not take.
    expect(app.app.get(AccountLinkRegistry).accountOfKey('eu/tarren-mill/nobody')).toBe(ALICE);
    await expectInvariants(db);
  });

  it('follows a rename by the Blizzard id, and unlinks the old name', async () => {
    const response = await send({
      accountId: BOB,
      characters: [{ ...player(), name: 'Renamed' }],
    });

    expect(response.status).toBe(200);
    // The PvP document is the same character, and stays linked; the Mythic+
    // document under the old name is no longer named by any link.
    expect((await pvp())!.accountId).toBe(BOB);
    expect((await mplus())!.accountId).toBeNull();
    expect(response.body).toMatchObject({ unlinked: { characters: 0, mplusCharacters: 1 } });
    expect(
      await db.collection(ACCOUNT_LINKS_COLLECTION).countDocuments({ characterId: pvpId }),
    ).toBe(1);
    await expectInvariants(db);
  });

  it('unlinks characters that leave the list, and everything on an empty list', async () => {
    const swapped = await send({
      accountId: BOB,
      characters: [{ region: 'us', ...other, characterId: other.id }],
    });

    expect(swapped.body).toMatchObject({
      linked: { characters: 1 },
      unlinked: { characters: 1, mplusCharacters: 0 },
    });
    expect((await pvp())!.accountId).toBeNull();

    const emptied = await send({ accountId: BOB, characters: [] });

    expect(emptied.status).toBe(200);
    expect(emptied.body).toEqual({
      accountId: BOB,
      characters: 0,
      linked: { characters: 0, mplusCharacters: 0 },
      unlinked: { characters: 1, mplusCharacters: 0 },
    });
    expect(await db.collection(CHARACTERS_COLLECTION).countDocuments({ accountId: BOB })).toBe(0);
    expect(await db.collection(ACCOUNT_LINKS_COLLECTION).countDocuments({ accountId: BOB })).toBe(
      0,
    );
    await expectInvariants(db);
  });

  it('400s on a body Soulseeker would not send', async () => {
    const valid = { region: 'eu', realmSlug: 'tarren-mill', name: 'Somename', characterId: 1 };
    const bad = [
      { characters: [valid] },
      { accountId: 'short', characters: [valid] },
      { accountId: `${ALICE}x`, characters: [valid] },
      { accountId: 'q7Xk2mP9vR4sT1wY8zB3c+', characters: [valid] },
      { accountId: ALICE },
      { accountId: ALICE, characters: [{ ...valid, region: 'cn' }] },
      { accountId: ALICE, characters: [{ ...valid, realmSlug: '  ' }] },
      { accountId: ALICE, characters: [{ ...valid, name: '' }] },
      { accountId: ALICE, characters: [{ ...valid, characterId: 0 }] },
      { accountId: ALICE, characters: [{ ...valid, characterId: 1.5 }] },
      { accountId: ALICE, characters: Array.from({ length: 1001 }, () => valid) },
    ];

    for (const body of bad) {
      expect((await send(body)).status, JSON.stringify(body).slice(0, 120)).toBe(400);
    }
  });

  it("answers an account's characters from the accountId indexes", async () => {
    for (const [name, index] of [
      [CHARACTERS_COLLECTION, 'character_account'],
      [MPLUS_CHARACTERS_COLLECTION, 'mplus_character_account'],
    ] as const) {
      const plan = await db.collection(name).find({ accountId: ALICE }).explain('queryPlanner');
      expect(JSON.stringify(plan.queryPlanner.winningPlan), name).toContain(index);
    }
  });

  it('defaults documents written before the field existed to no account, at boot', async () => {
    await send({ accountId: ALICE, characters: [player()] });
    for (const name of [CHARACTERS_COLLECTION, MPLUS_CHARACTERS_COLLECTION]) {
      await db.collection(name).updateMany({}, { $unset: { accountId: '' } });
    }

    await app.app.get(AccountLinkRegistry).onModuleInit();

    for (const name of [CHARACTERS_COLLECTION, MPLUS_CHARACTERS_COLLECTION]) {
      expect(await db.collection(name).countDocuments({ accountId: { $exists: false } })).toBe(0);
    }
    // The links survive the reload, and the next write puts the account back.
    expect(app.app.get(AccountLinkRegistry).accountOfCharacter('us', pvpId)).toBe(ALICE);
    expect((await pvp())!.accountId).toBeNull();
    await sweep();
    expect((await pvp())!.accountId).toBe(ALICE);
  });
});
