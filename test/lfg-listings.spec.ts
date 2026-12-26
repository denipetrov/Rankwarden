import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Collection, Db } from 'mongodb';

import { LFG_LISTINGS_COLLECTION } from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { deleteJson, postJson, putJson } from './support/http.js';
import { World } from './support/world.js';

/** Opaque account ids, 22 characters of `[A-Za-z0-9_-]`, as Soulseeker derives them. */
const POSTER = 'q7Xk2mP9vR4sT1wY8zB3cD';
const STABBY = 'Zz_9-aaaaaaaaaaaaaaaaa';
const HEALZ = 'Hh_1-bbbbbbbbbbbbbbbbb';

const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

const card = (characterName: string) => ({
  region: 'eu',
  realmSlug: 'tarren-mill',
  realmName: 'Tarren Mill',
  characterName,
  class: 'priest',
  spec: 'discipline',
  role: 'healer',
  level: 90,
  faction: 'horde',
  race: 'Undead',
  gender: 'female',
  itemLevel: 712,
  guild: { name: 'Example Guild', realmSlug: 'tarren-mill' },
  pvpRating: 2210,
  mplusScore: 2750.5,
  mplusScoreColor: '#a335ee',
  raidProgress: { raid: 'the-venomous-abyss', summary: '6/8 H' },
  fetchedAt: '2026-12-26T10:00:00.000Z',
});

let nextRequest = 0;
const joinRequest = (accountId: string, decided = false) => ({
  id: `Rq${String((nextRequest += 1)).padStart(10, '0')}`,
  accountId,
  battletag: 'Stabby#2222',
  character: card('Stabby'),
  note: 'hi',
  requestedAt: '2026-12-26T10:01:00.000Z',
  decidedAt: decided ? '2026-12-26T10:02:00.000Z' : null,
});

let nextListing = 0;
/** A 3v3 listing that ends in two hours, nobody asked to join. */
function pvpListing(overrides: Record<string, unknown> = {}) {
  return {
    id: `Xq3k9PzA${String((nextListing += 1)).padStart(4, '0')}`,
    type: 'pvp',
    region: 'eu',
    createdAt: '2026-12-26T10:00:00.000Z',
    updatedAt: '2026-12-26T10:00:00.000Z',
    expiresAt: iso(2 * HOUR),
    owner: { accountId: POSTER, battletag: 'Poster#1111', character: card('Healz') },
    language: 'en',
    faction: 'horde',
    roles: ['healer'],
    specs: [{ class: 'mage', spec: 'fire' }],
    message: 'LF a healer',
    discordUrl: null,
    capacity: 2,
    details: { bracket: '3v3', minRating: 1800 },
    slots: [{ start: iso(HOUR), end: iso(2 * HOUR) }],
    pending: [] as unknown[],
    approved: [] as unknown[],
    rejected: [] as unknown[],
    ...overrides,
  };
}

/**
 * Soulseeker's Looking for group listings: `POST`, `PUT` and `DELETE
 * /lfg/listings`, against the checklist in Soulseeker's
 * `docs/rankwarden-lfg-listings.md`.
 */
describe('/lfg/listings', () => {
  let app: TestApp;
  let db: Db;
  let listings: Collection<Record<string, unknown>>;

  const create = (listing: unknown) => postJson(app.url(), '/lfg/listings', { listing });
  const replace = (id: string, version: number, listing: unknown) =>
    putJson(app.url(), `/lfg/listings/${id}`, { version, listing });
  const remove = (id: string) => deleteJson(app.url(), `/lfg/listings/${id}`);
  const stored = (id: string) => listings.findOne({ _id: id as never });
  /** Creates a listing and answers it at version 1. */
  const created = async (overrides: Record<string, unknown> = {}) => {
    const listing = pvpListing(overrides);
    expect((await create(listing)).status).toBe(200);
    return listing;
  };

  beforeAll(async () => {
    app = await bootTestApp(World.seed({ regions: ['us'], players: 1, seed: 7 }));
    db = app.app.get(MongoService).db;
    listings = db.collection(LFG_LISTINGS_COLLECTION);
    await app.listen();
  });

  beforeEach(async () => {
    await listings.deleteMany({});
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await app?.close();
  });

  describe('the collection', () => {
    it('has all five indexes by name, lfg_expiry a TTL of 0', async () => {
      const indexes = new Map((await listings.indexes()).map((index) => [index.name, index]));

      expect(indexes.get('lfg_newest')?.key).toEqual({ createdAt: -1 });
      expect(indexes.get('lfg_type_newest')?.key).toEqual({ type: 1, createdAt: -1 });
      expect(indexes.get('lfg_owner')?.key).toEqual({ 'owner.accountId': 1, expiresAt: 1 });
      expect(indexes.get('lfg_requester')?.key).toEqual({ requesterIds: 1, expiresAt: 1 });
      expect(indexes.get('lfg_expiry')?.key).toEqual({ expiresAt: 1 });
      expect(indexes.get('lfg_expiry')?.expireAfterSeconds).toBe(0);
      expect(indexes.get('lfg_newest')?.expireAfterSeconds).toBeUndefined();
    });
  });

  describe('POST', () => {
    it('stores _id, version 1, BSON dates and no requesters, and answers ISO dates', async () => {
      const listing = pvpListing();
      const response = await create(listing);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        listing: { ...listing, version: 1, expiresAt: new Date(listing.expiresAt).toISOString() },
      });

      const document = await stored(listing.id);
      expect(document).toMatchObject({
        _id: listing.id,
        version: 1,
        requesterIds: [],
        message: 'LF a healer',
        details: { bracket: '3v3', minRating: 1800 },
      });
      expect(document?.id).toBeUndefined();
      for (const field of ['createdAt', 'updatedAt', 'expiresAt']) {
        expect(document?.[field], field).toBeInstanceOf(Date);
      }
      // Nested times are Soulseeker's and stay strings.
      expect((document?.slots as { start: unknown }[])[0]!.start).toBe(listing.slots[0]!.start);
    });

    it('stores a guild listing with no slots, and its requesters', async () => {
      const listing = pvpListing({
        type: 'guild',
        capacity: 50,
        details: {
          guildName: 'Example Guild',
          realmSlug: 'tarren-mill',
          days: ['monday', 'thursday'],
          hours: { start: '18:30', end: '22:00' },
          timeZone: 'Europe/Berlin',
        },
        slots: null,
        pending: [joinRequest(STABBY)],
        approved: [joinRequest(HEALZ, true), joinRequest(STABBY, true)],
      });

      expect((await create(listing)).status).toBe(200);
      expect((await stored(listing.id))?.requesterIds).toEqual([STABBY, HEALZ]);
    });

    it('accepts a body over Expressâ€™s default 100 KB', async () => {
      const listing = pvpListing({
        type: 'guild',
        capacity: 50,
        details: {
          guildName: 'Example Guild',
          realmSlug: 'tarren-mill',
          days: ['monday'],
          hours: { start: '18:30', end: '22:00' },
          timeZone: 'Europe/Berlin',
        },
        slots: null,
        pending: Array.from({ length: 50 }, () => joinRequest(STABBY)),
        approved: Array.from({ length: 50 }, () => joinRequest(HEALZ, true)),
        rejected: Array.from({ length: 80 }, () => joinRequest(STABBY, true)),
      });
      expect(JSON.stringify({ listing }).length).toBeGreaterThan(100 * 1024);

      expect((await create(listing)).status).toBe(200);
    });

    it('answers 409 for an id already taken, and keeps the first listing', async () => {
      const listing = await created();
      const response = await create({ ...listing, message: 'second' });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ message: `Listing ${listing.id} exists` });
      expect((await stored(listing.id))?.message).toBe('LF a healer');
    });

    it('answers 400 for a body that fails the schema, naming the fields', async () => {
      const response = await create(pvpListing({ id: 'short', capacity: 0 }));

      expect(response.status).toBe(400);
      const paths = (response.body as { issues: { path: string }[] }).issues.map((i) => i.path);
      expect(paths).toEqual(expect.arrayContaining(['listing.id', 'listing.capacity']));
      expect(await listings.countDocuments()).toBe(0);
    });

    it('answers 400 for a pvp listing without slots, or a guild listing with them', async () => {
      expect((await create(pvpListing({ slots: [] }))).status).toBe(400);
      expect((await create(pvpListing({ type: 'guild' }))).status).toBe(400);
    });

    it('answers 400 for an end in the past', async () => {
      const response = await create(pvpListing({ expiresAt: iso(-1000) }));

      expect(response.status).toBe(400);
      expect(await listings.countDocuments()).toBe(0);
    });
  });

  describe('PUT', () => {
    it('replaces at the stored version, answering version + 1 with requesters recomputed', async () => {
      const listing = await created();
      const asked = { ...listing, pending: [joinRequest(STABBY)], updatedAt: iso(0) };

      const first = await replace(listing.id, 1, asked);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ listing: { id: listing.id, version: 2 } });
      expect(await stored(listing.id)).toMatchObject({ version: 2, requesterIds: [STABBY] });

      // Rejected: the requester stays.
      const rejected = { ...asked, pending: [], rejected: [joinRequest(STABBY, true)] };
      expect((await replace(listing.id, 2, rejected)).status).toBe(200);
      expect(await stored(listing.id)).toMatchObject({ version: 3, requesterIds: [STABBY] });

      // Withdrawn: the requester is gone.
      expect((await replace(listing.id, 3, { ...asked, pending: [] })).status).toBe(200);
      expect(await stored(listing.id)).toMatchObject({ version: 4, requesterIds: [] });
    });

    it('answers 412 with the stored version at an older one, and changes nothing', async () => {
      const listing = await created();
      expect((await replace(listing.id, 1, { ...listing, message: 'v2' })).status).toBe(200);

      const response = await replace(listing.id, 1, { ...listing, message: 'stale' });

      expect(response.status).toBe(412);
      expect(response.body).toEqual({ message: 'The listing has changed', version: 2 });
      expect(await stored(listing.id)).toMatchObject({ version: 2, message: 'v2' });
    });

    it('lets exactly one of two replaces at the same version through', async () => {
      const listing = await created();
      const responses = await Promise.all([
        replace(listing.id, 1, { ...listing, message: 'a' }),
        replace(listing.id, 1, { ...listing, message: 'b' }),
      ]);

      expect(responses.map((r) => r.status).sort()).toEqual([200, 412]);
      const winner = responses.find((r) => r.status === 200)!.body as {
        listing: { message: string };
      };
      expect(await stored(listing.id)).toMatchObject({
        version: 2,
        message: winner.listing.message,
      });
    });

    it('answers 404 for an unknown listing', async () => {
      const listing = pvpListing();

      const response = await replace(listing.id, 1, listing);
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ message: `No listing ${listing.id}` });
    });

    it('answers 404 for one that has ended but is not removed yet', async () => {
      const listing = await created();
      await listings.updateOne(
        { _id: listing.id as never },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );

      expect((await replace(listing.id, 1, listing)).status).toBe(404);
      expect((await remove(listing.id)).status).toBe(404);
    });

    it('answers 400 when a fixed field changes, or the id differs from the path', async () => {
      const listing = await created();
      const other = pvpListing();

      for (const changed of [
        { type: 'mplus', details: { season: 'season-mn-2', dungeons: [], minKeyLevel: null } },
        { region: 'us' },
        { createdAt: '2026-12-26T09:00:00.000Z' },
        { owner: { ...listing.owner, accountId: STABBY } },
      ]) {
        const response = await replace(listing.id, 1, { ...listing, ...changed });
        expect(response.status, JSON.stringify(changed)).toBe(400);
      }
      expect((await replace(listing.id, 1, { ...listing, id: other.id })).status).toBe(400);
      expect(await stored(listing.id)).toMatchObject({ version: 1 });
    });

    it('takes createdAt in another offset as the same instant', async () => {
      const listing = await created();

      const response = await replace(listing.id, 1, {
        ...listing,
        createdAt: '2026-12-26T11:00:00.000+01:00',
      });
      expect(response.status).toBe(200);
    });

    it('stores a later or an earlier expiresAt', async () => {
      const listing = await created();
      const later = iso(5 * HOUR);
      const earlier = iso(HOUR);

      expect((await replace(listing.id, 1, { ...listing, expiresAt: later })).status).toBe(200);
      expect((await stored(listing.id))?.expiresAt).toEqual(new Date(later));

      expect((await replace(listing.id, 2, { ...listing, expiresAt: earlier })).status).toBe(200);
      expect((await stored(listing.id))?.expiresAt).toEqual(new Date(earlier));
    });

    it('answers 400 for an end in the past', async () => {
      const listing = await created();

      expect((await replace(listing.id, 1, { ...listing, expiresAt: iso(-1000) })).status).toBe(
        400,
      );
      expect(await stored(listing.id)).toMatchObject({ version: 1 });
    });
  });

  describe('DELETE', () => {
    it('removes a live listing, then answers 404', async () => {
      const listing = await created();

      const response = await remove(listing.id);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ deleted: true });
      expect(await stored(listing.id)).toBeNull();

      expect((await remove(listing.id)).status).toBe(404);
    });
  });
});
