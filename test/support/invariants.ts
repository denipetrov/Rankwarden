import { expect } from 'vitest';
import { BSON, type Db } from 'mongodb';
import { searchNameOf } from '@denipetrov/spirit-link/search';

import {
  EXCLUDED_BRACKETS,
  RATING_FAMILIES,
  classSpecOfBracket,
  isIngestableBracket,
  ratingFamilyOf,
} from '../../src/blizzard/blizzard.constants.js';
import { toSlug } from '../../src/representation/entities/spec-representation.entity.js';
import type { MplusWorld } from './mplus-world.js';
import type { World } from './world.js';
import {
  mplusCharacterKey,
  mplusNameKey,
} from '../../src/mplus/entities/mplus-character.entity.js';
import {
  ARCHIVE_ENTRIES_COLLECTION,
  BOSSES_COLLECTION,
  CHARACTERS_COLLECTION,
  GUILDS_COLLECTION,
  HIDDEN_ENTRIES_COLLECTION,
  ACCOUNT_LINKS_COLLECTION,
  MPLUS_AFFIXES_COLLECTION,
  MPLUS_ARCHIVE_CHARACTERS_COLLECTION,
  MPLUS_ARCHIVE_RUNS_COLLECTION,
  MPLUS_CHARACTERS_COLLECTION,
  MPLUS_DUNGEONS_COLLECTION,
  MPLUS_RUNS_COLLECTION,
  MPLUS_SEASONS_COLLECTION,
  MPLUS_SPEC_REPRESENTATION_COLLECTION,
  RAIDS_COLLECTION,
  RATING_COLLECTIONS,
  SPEC_REPRESENTATION_COLLECTION,
} from '../../src/database/collections.js';

/** The nine indexes `characters` must carry, whatever the bracket count. */
export const CHARACTER_INDEXES = [
  '_id_',
  'character_identity',
  'character_lookup',
  'character_search',
  'character_hidden',
  'character_account',
  'bracket_ratings',
  'enrichment_specs_staleness',
  'enrichment_profile_staleness',
];

/**
 * Properties that must hold after *any* sequence of operations.
 *
 * Called at the end of every integration scenario. These catch far more than
 * the per-case assertions do — a cleanup that removes the wrong thing shows up
 * here even in a test written about something else entirely.
 */
export async function expectInvariants(
  db: Db,
  world?: World,
  mplusWorld?: MplusWorld,
): Promise<void> {
  await expectRatingsMirrorBrackets(db);
  await expectNoExcludedBrackets(db);
  await expectNoOrphanRatingRows(db);
  await expectRowsInCorrectFamily(db);
  await expectRatingRowsLabelled(db);
  await expectPreviousValuesKept(db);
  await expectHiddenFollowsList(db);
  await expectAccountFollowsLinks(db);
  await expectIdentityUniqueness(db);
  await expectIndexInventory(db);
  await expectRepresentationCoherent(db);
  await expectEveryCharacterTyped(db);
  await expectMplusScoreMatchesRuns(db);
  await expectMplusRunsReferenceKnownAffixes(db);
  await expectNoAnonymisedMplusCharacters(db);
  await expectMplusCharacterKeysWellFormed(db);
  // The same three rules, held against the archive: an archived board that
  // does not add up is as wrong as a live one, and nothing re-reads it to notice.
  await expectMplusScoreMatchesRuns(db, MPLUS_ARCHIVE_CHARACTERS_COLLECTION);
  await expectMplusRunsReferenceKnownAffixes(db, MPLUS_ARCHIVE_RUNS_COLLECTION);
  await expectNoAnonymisedMplusCharacters(db, MPLUS_ARCHIVE_CHARACTERS_COLLECTION);
  await expectMplusArchiveMarkersMatchRows(db);
  await expectMplusSeasonsReferenceKnownDungeons(db);
  await expectMplusRepresentationCoherent(db);
  await expectMplusCutoffsWellFormed(db);
  await expectMplusRegionsCoherent(db);
  await expectMplusRegionsCoherent(db, {
    runs: MPLUS_ARCHIVE_RUNS_COLLECTION,
    characters: MPLUS_ARCHIVE_CHARACTERS_COLLECTION,
  });
  await expectMplusArchiveRowsOwned(db);
  await expectRaidBoardsResolve(db);
  await expectRaidBoardsWellFormed(db);
  await expectGuildsWhole(db);
  await expectRaidDocumentsWhole(db);
  await expectBossesWellFormed(db);
  await expectSearchNamesFolded(db);

  // Every check above is self-consistency: the data agreeing with itself. Pass
  // the world and I7 also checks it against what was actually served, which is
  // the only one of the ten that can catch a suite that is perfectly coherent
  // and uniformly wrong.
  if (world) await expectStoredMatchesWorld(db, world);
  // The same for the raid boards, and for the same reason: nineteen guilds in
  // order are a perfectly well-formed board of a raid that has ninety-seven.
  if (mplusWorld) await expectRaidBoardsMatchWorld(db, mplusWorld);
}

/** I1 — `ratings` is the indexed mirror of `brackets`; drift is invisible. */
export async function expectRatingsMirrorBrackets(db: Db): Promise<void> {
  const drifted = await db
    .collection(CHARACTERS_COLLECTION)
    .aggregate([
      {
        $project: {
          characterId: 1,
          bracketKeys: { $objectToArray: { $ifNull: ['$brackets', {}] } },
          ratingKeys: { $objectToArray: { $ifNull: ['$ratings', {}] } },
        },
      },
      {
        $project: {
          characterId: 1,
          mismatched: {
            $ne: [
              { $sortArray: { input: '$bracketKeys.k', sortBy: 1 } },
              { $sortArray: { input: '$ratingKeys.k', sortBy: 1 } },
            ],
          },
          ratingsWrong: {
            $anyElementTrue: {
              $map: {
                input: '$bracketKeys',
                in: {
                  $ne: [
                    '$$this.v.rating',
                    {
                      $getField: {
                        field: '$$this.k',
                        input: { $arrayToObject: '$ratingKeys' },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
      { $match: { $or: [{ mismatched: true }, { ratingsWrong: true }] } },
      { $limit: 5 },
    ])
    .toArray();

  expect(drifted, 'I1: ratings must mirror brackets exactly').toEqual([]);
}

/** I2 — no aggregate bracket anywhere, in any collection. */
export async function expectNoExcludedBrackets(db: Db): Promise<void> {
  for (const bracket of EXCLUDED_BRACKETS) {
    const onCharacters = await db
      .collection(CHARACTERS_COLLECTION)
      .countDocuments({ [`brackets.${bracket}`]: { $exists: true } });
    expect(onCharacters, `I2: ${bracket} must never be stored on characters`).toBe(0);

    for (const family of RATING_FAMILIES) {
      const rows = await db.collection(RATING_COLLECTIONS[family]).countDocuments({ bracket });
      expect(rows, `I2: ${bracket} must never reach ${RATING_COLLECTIONS[family]}`).toBe(0);
    }
  }
}

/** I3 — every rating row points at a character that exists. */
export async function expectNoOrphanRatingRows(db: Db): Promise<void> {
  const known = new Set(
    (
      await db
        .collection(CHARACTERS_COLLECTION)
        .find({}, { projection: { seasonId: 1, region: 1, characterId: 1 } })
        .toArray()
    ).map((doc) => `${doc.seasonId}:${doc.region}:${doc.characterId}`),
  );

  for (const family of RATING_FAMILIES) {
    const rows = await db
      .collection(RATING_COLLECTIONS[family])
      .find({}, { projection: { seasonId: 1, region: 1, characterId: 1 } })
      .toArray();

    const orphans = rows
      .map((row) => `${row.seasonId}:${row.region}:${row.characterId}`)
      .filter((key) => !known.has(key));

    expect(orphans.slice(0, 5), `I3: orphan rows in ${RATING_COLLECTIONS[family]}`).toEqual([]);
  }
}

/** I4 — a completed sweep leaves nobody ranked in nothing. */
export async function expectNoUnrankedCharacters(db: Db): Promise<void> {
  const unranked = await db.collection(CHARACTERS_COLLECTION).countDocuments({ brackets: {} });

  expect(unranked, 'I4: characters ranking in nothing must be deleted').toBe(0);
}

/** I5 — every row sits in the collection its bracket resolves to. */
export async function expectRowsInCorrectFamily(db: Db): Promise<void> {
  for (const family of RATING_FAMILIES) {
    const brackets = await db.collection(RATING_COLLECTIONS[family]).distinct('bracket');
    const misfiled = brackets.filter((bracket) => ratingFamilyOf(String(bracket)) !== family);

    expect(misfiled, `I5: wrong family in ${RATING_COLLECTIONS[family]}`).toEqual([]);
  }
}

/**
 * I32 — every rating row carries its class and spec, and they are right: on a
 * per-spec ladder the ones its name gives; on a single-rating ladder the ones
 * of the character's enriched profile, or null while it has none.
 */
export async function expectRatingRowsLabelled(db: Db): Promise<void> {
  const profiles = new Map(
    (
      await db
        .collection(CHARACTERS_COLLECTION)
        .find({}, { projection: { seasonId: 1, region: 1, characterId: 1, profile: 1 } })
        .toArray()
    ).map((character) => [
      `${character.seasonId}:${character.region}:${character.characterId}`,
      character.profile?.class
        ? {
            class: toSlug(character.profile.class.name),
            spec: character.profile.spec ? toSlug(character.profile.spec.name) : null,
          }
        : { class: null, spec: null },
    ]),
  );

  for (const family of RATING_FAMILIES) {
    const rows = await db.collection(RATING_COLLECTIONS[family]).find({}).toArray();
    const wrong = rows
      .filter((row) => {
        if (!('class' in row) || !('spec' in row)) return true;

        const expected = classSpecOfBracket(row.bracket) ??
          profiles.get(`${row.seasonId}:${row.region}:${row.characterId}`) ?? {
            class: null,
            spec: null,
          };

        return row.class !== expected.class || row.spec !== expected.spec;
      })
      .map((row) => `${row.bracket}/${row.characterId}: ${row.class}/${row.spec}`);

    expect(wrong.slice(0, 5), `I32: class and spec on ${RATING_COLLECTIONS[family]}`).toEqual([]);
  }
}

/**
 * I33 — every ladder entry carries the rating it held before its last write,
 * and every Mythic+ character the score: a number, or null on a first write.
 * A Mythic+ score never falls, so a previous score above the current one would
 * mean the two were written from different reads.
 */
export async function expectPreviousValuesKept(db: Db): Promise<void> {
  const characters = await db
    .collection(CHARACTERS_COLLECTION)
    .find({}, { projection: { characterId: 1, brackets: 1 } })
    .toArray();
  const missing = characters.flatMap((character) =>
    Object.entries((character.brackets ?? {}) as Record<string, { previousRating?: unknown }>)
      .filter(
        ([, stats]) => !(stats.previousRating === null || typeof stats.previousRating === 'number'),
      )
      .map(([bracket]) => `${character.characterId}/${bracket}`),
  );

  expect(missing.slice(0, 5), 'I33: every ladder entry has previousRating').toEqual([]);

  for (const collection of [MPLUS_CHARACTERS_COLLECTION, MPLUS_ARCHIVE_CHARACTERS_COLLECTION]) {
    const wrong = (
      await db
        .collection(collection)
        .find({}, { projection: { key: 1, mythicScore: 1, previousMythicScore: 1 } })
        .toArray()
    )
      .filter(
        (row) =>
          !(
            row.previousMythicScore === null ||
            (typeof row.previousMythicScore === 'number' &&
              row.previousMythicScore <= row.mythicScore)
          ),
      )
      .map((row) => `${row.key}: ${row.previousMythicScore} -> ${row.mythicScore}`);

    expect(wrong.slice(0, 5), `I33: previousMythicScore on ${collection}`).toEqual([]);
  }
}

/**
 * I34 — every character, Mythic+ character and guild says whether it is
 * hidden, and says what the hidden list says: hidden exactly when the list
 * names its player or guild. A document the list names but that reads visible
 * is a hidden player on a public board.
 */
export async function expectHiddenFollowsList(db: Db): Promise<void> {
  const entries = await db.collection(HIDDEN_ENTRIES_COLLECTION).find({}).toArray();
  const players = new Set(entries.filter((e) => e.kind === 'character').map((e) => e.key));
  const guilds = new Set(entries.filter((e) => e.kind === 'guild').map((e) => Number(e.key)));

  const characters = await db
    .collection(CHARACTERS_COLLECTION)
    .find({}, { projection: { region: 1, realmSlug: 1, characterName: 1, hidden: 1 } })
    .toArray();
  const mplus = await db
    .collection(MPLUS_CHARACTERS_COLLECTION)
    .find({}, { projection: { key: 1, hidden: 1 } })
    .toArray();
  const guildDocs = await db
    .collection(GUILDS_COLLECTION)
    .find({}, { projection: { id: 1, hidden: 1 } })
    .toArray();

  const wrong = [
    ...characters
      .map((doc) => ({
        id: mplusCharacterKey(doc.region, doc.realmSlug, doc.characterName),
        hidden: doc.hidden,
      }))
      .filter(({ id, hidden }) => hidden !== players.has(id))
      .map(({ id, hidden }) => `characters ${id}: ${hidden}`),
    ...mplus
      .filter((doc) => doc.hidden !== players.has(doc.key))
      .map((doc) => `mplus_characters ${doc.key}: ${doc.hidden}`),
    ...guildDocs
      .filter((doc) => doc.hidden !== guilds.has(doc.id))
      .map((doc) => `guilds ${doc.id}: ${doc.hidden}`),
  ];

  expect(wrong.slice(0, 5), 'I34: hidden follows the hidden list').toEqual([]);
}

/**
 * I35 — every character and Mythic+ character says which account it belongs
 * to, and says what `account_links` says: a PvP document by its Blizzard id, a
 * Mythic+ one by its name key. Null, never absent, when linked to none.
 */
export async function expectAccountFollowsLinks(db: Db): Promise<void> {
  const links = await db.collection(ACCOUNT_LINKS_COLLECTION).find({}).toArray();
  const byId = new Map(links.map((l) => [`${l.region}/${l.characterId}`, l.accountId]));
  const byKey = new Map(links.map((l) => [l.key, l.accountId]));

  const characters = await db
    .collection(CHARACTERS_COLLECTION)
    .find({}, { projection: { region: 1, characterId: 1, accountId: 1 } })
    .toArray();
  const mplus = await db
    .collection(MPLUS_CHARACTERS_COLLECTION)
    .find({}, { projection: { key: 1, accountId: 1 } })
    .toArray();

  const wrong = [
    ...characters
      .filter((doc) => doc.accountId !== (byId.get(`${doc.region}/${doc.characterId}`) ?? null))
      .map((doc) => `characters ${doc.region}/${doc.characterId}: ${doc.accountId}`),
    ...mplus
      .filter((doc) => doc.accountId !== (byKey.get(doc.key) ?? null))
      .map((doc) => `mplus_characters ${doc.key}: ${doc.accountId}`),
  ];

  expect(wrong.slice(0, 5), 'I35: accountId follows account_links').toEqual([]);
}

/** I6 — identity uniqueness, verified rather than trusted to the index. */
export async function expectIdentityUniqueness(db: Db): Promise<void> {
  const duplicateCharacters = await db
    .collection(CHARACTERS_COLLECTION)
    .aggregate([
      { $group: { _id: { s: '$seasonId', r: '$region', c: '$characterId' }, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
      { $limit: 5 },
    ])
    .toArray();

  expect(duplicateCharacters, 'I6: duplicate character identity').toEqual([]);

  for (const family of RATING_FAMILIES) {
    const duplicates = await db
      .collection(RATING_COLLECTIONS[family])
      .aggregate([
        {
          $group: {
            _id: { s: '$seasonId', r: '$region', b: '$bracket', c: '$characterId' },
            n: { $sum: 1 },
          },
        },
        { $match: { n: { $gt: 1 } } },
        { $limit: 5 },
      ])
      .toArray();

    expect(duplicates, `I6: duplicate rows in ${RATING_COLLECTIONS[family]}`).toEqual([]);
  }
}

/**
 * I7 — what is stored is what the fake served.
 *
 * The other nine invariants are self-consistency checks: the mirror agrees with
 * `brackets`, rows point at characters that exist, the snapshot arithmetic adds
 * up. All of them hold just as well over data that is uniformly wrong. This is
 * the only one that reaches back to the source of truth, so it is the one that
 * catches a mapper dropping a field or a prune removing the wrong bracket.
 *
 * Compared per bracket rather than in aggregate: a count that matches while the
 * membership differs is exactly the failure a total would hide.
 */
export async function expectStoredMatchesWorld(db: Db, world: World): Promise<void> {
  for (const region of world.regions) {
    const seasonId = world.season(region).id;

    for (const bracket of world.brackets(region).filter(isIngestableBracket)) {
      const family = ratingFamilyOf(bracket);
      if (!family) continue;

      const served = new Map(
        world
          .ladder(region, seasonId, bracket)
          .entries.map((entry) => [entry.character.id, entry.rating]),
      );

      const rows = await db
        .collection(RATING_COLLECTIONS[family])
        .find({ seasonId, region, bracket }, { projection: { characterId: 1, rating: 1 } })
        .toArray();

      const stored = new Map(rows.map((row) => [row.characterId as number, row.rating as number]));

      expect(
        [...stored.keys()].sort((a, b) => a - b),
        `I7: ${region}/${bracket} membership differs from the ladder served`,
      ).toEqual([...served.keys()].sort((a, b) => a - b));

      const wrong = [...served].filter(([id, rating]) => stored.get(id) !== rating);
      expect(
        wrong.slice(0, 5),
        `I7: ${region}/${bracket} ratings differ from those served`,
      ).toEqual([]);
    }
  }

  // The mirror on the character document has to agree with the same source, or
  // a board read from `ratings` disagrees with one read from the flat rows.
  const characters = await db
    .collection(CHARACTERS_COLLECTION)
    .find({}, { projection: { region: 1, characterId: 1, ratings: 1 } })
    .toArray();

  const mismatched = characters.filter((doc) => {
    const player = world.players.get(doc.characterId as number);
    if (!player || player.region !== doc.region) return false;

    return Object.entries((doc.ratings ?? {}) as Record<string, number>).some(
      ([bracket, rating]) => player.ratings.get(bracket) !== rating,
    );
  });

  expect(
    mismatched.slice(0, 5).map((doc) => doc.characterId),
    'I7: mirrored ratings differ from those served',
  ).toEqual([]);
}

/** I8 — the index inventory does not grow with the bracket count. */
export async function expectIndexInventory(db: Db): Promise<void> {
  const names = (await db.collection(CHARACTERS_COLLECTION).indexes())
    .map((index) => index.name)
    .sort();

  expect(names, 'I8: characters must hold exactly nine indexes').toEqual(
    [...CHARACTER_INDEXES].sort(),
  );
}

/** I9 — the arithmetic inside a representation snapshot is self-consistent. */
export async function expectRepresentationCoherent(db: Db): Promise<void> {
  const snapshots = await db.collection(SPEC_REPRESENTATION_COLLECTION).find({}).toArray();

  for (const snapshot of snapshots) {
    const specs = (snapshot.specs ?? []) as {
      count: number;
      share: number;
      heroTalentsClassified: number;
      heroTalents: { count: number; share: number }[];
    }[];
    const label = `I9: ${snapshot.family}/${snapshot.minRating} ${snapshot.region}`;

    expect(snapshot.classified, `${label} classified <= total`).toBeLessThanOrEqual(snapshot.total);

    const counted = specs.reduce((sum, spec) => sum + spec.count, 0);
    expect(counted, `${label} spec counts must sum to classified`).toBe(snapshot.classified);

    for (const spec of specs) {
      const heroes = spec.heroTalents.reduce((sum, tree) => sum + tree.count, 0);
      expect(heroes, `${label} hero counts must sum to heroTalentsClassified`).toBe(
        spec.heroTalentsClassified,
      );
      expect(spec.heroTalentsClassified, `${label} hero classified <= count`).toBeLessThanOrEqual(
        spec.count,
      );
    }

    if (specs.length > 0 && snapshot.classified > 0) {
      const shares = specs.reduce((sum, spec) => sum + spec.share, 0);
      // Shares are stored at 4dp, so ~40 specs can drift by about 0.002.
      expect(Math.abs(shares - 1), `${label} shares must sum to 1`).toBeLessThan(0.005);
    }
  }
}

/**
 * I11 — every character carries a type.
 *
 * Enrichment selects by type, so an untyped character is not an oddity but a
 * silent drop-out: it is never selected again and never counted as due.
 */
export async function expectEveryCharacterTyped(db: Db): Promise<void> {
  const untyped = await db
    .collection(CHARACTERS_COLLECTION)
    .find({ characterType: { $nin: ['PvP', 'M+'] } }, { projection: { characterId: 1 } })
    .limit(5)
    .toArray();

  expect(
    untyped.map((doc) => doc.characterId),
    'I11: every character must carry a characterType',
  ).toEqual([]);
}

/** I10 — archive rows read correctly with `characters` gone entirely. */
export async function expectArchiveSelfContained(db: Db): Promise<void> {
  const before = await db
    .collection(ARCHIVE_ENTRIES_COLLECTION)
    .find({})
    .sort({ _id: 1 })
    .toArray();
  const characters = await db.collection(CHARACTERS_COLLECTION).find({}).toArray();

  await db.collection(CHARACTERS_COLLECTION).deleteMany({});
  const after = await db.collection(ARCHIVE_ENTRIES_COLLECTION).find({}).sort({ _id: 1 }).toArray();

  if (characters.length > 0) await db.collection(CHARACTERS_COLLECTION).insertMany(characters);

  expect(after, 'I10: archive must not depend on characters').toEqual(before);
}

/**
 * I12 — a Mythic+ character's score is the sum of the runs stored on it, and
 * `isFullyCovered` says whether those runs cover every dungeon of its season.
 *
 * The stat the front end sorts on, recomputed from the document's own
 * `dungeonRuns`. It also catches the subtler error: two entries for the same
 * dungeon, which would double-count that dungeon's score and put a character
 * above people who actually out-performed them.
 */
export async function expectMplusScoreMatchesRuns(
  db: Db,
  collection: string = MPLUS_CHARACTERS_COLLECTION,
): Promise<void> {
  const characters = await db.collection(collection).find({}).toArray();
  const seasonDungeons = new Map(
    (await db.collection(MPLUS_SEASONS_COLLECTION).find({}).toArray()).map((season) => [
      season.slug as string,
      ((season.dungeonIds ?? []) as number[]).length,
    ]),
  );

  for (const character of characters) {
    const runs = (character.dungeonRuns ?? []) as { dungeon: { id: number }; score: number }[];
    const label = `I12: ${character.key}`;

    // Complete only against a known dungeon list, and exactly when the runs
    // cover all of it — the flag the front end filters a complete board by.
    const listed = seasonDungeons.get(character.season as string) ?? 0;
    expect(character.isFullyCovered, `${label} isFullyCovered agrees with its runs`).toBe(
      listed > 0 && runs.length >= listed,
    );

    const dungeonIds = runs.map((run) => run.dungeon.id);
    expect(new Set(dungeonIds).size, `${label} one entry per dungeon`).toBe(dungeonIds.length);

    expect(character.dungeonsCovered, `${label} dungeonsCovered counts the runs`).toBe(runs.length);

    const summed = Math.round(runs.reduce((sum, run) => sum + run.score, 0) * 10) / 10;
    expect(character.mythicScore, `${label} mythicScore sums the stored runs`).toBe(summed);
  }
}

/**
 * I13 — every affix a run references is stored.
 *
 * The whole point of keeping affix names out of the run documents is that the
 * id resolves. An id with no row is a run whose affixes cannot be rendered, and
 * nothing else in the system would notice.
 */
export async function expectMplusRunsReferenceKnownAffixes(
  db: Db,
  collection: string = MPLUS_RUNS_COLLECTION,
): Promise<void> {
  const referenced = (await db.collection(collection).distinct('affixIds')) as number[];

  if (referenced.length === 0) return;

  const known = new Set((await db.collection(MPLUS_AFFIXES_COLLECTION).distinct('id')) as number[]);
  const missing = referenced.filter((id) => !known.has(id));

  expect(missing, 'I13: every affix a run references must be stored').toEqual([]);
}

/**
 * I14 — no anonymised character reaches `mplus_characters`.
 *
 * Every anonymised character upstream carries `id: 0` and the placeholder realm
 * `anonymous`, so one that got through would not be one character but all of
 * them folded together, holding one player's runs under another's name. The run
 * roster is where they belong, and this asserts they are still there.
 */
export async function expectNoAnonymisedMplusCharacters(
  db: Db,
  collection: string = MPLUS_CHARACTERS_COLLECTION,
): Promise<void> {
  const leaked = await db
    .collection(collection)
    .find({ $or: [{ realmSlug: 'anonymous' }, { rioCharacterId: 0 }] }, { projection: { key: 1 } })
    .limit(5)
    .toArray();

  expect(
    leaked.map((doc) => doc.key),
    'I14: anonymised characters must stay out of mplus_characters',
  ).toEqual([]);
}

/**
 * I17 - a character's `key` is the one its own identity fields build.
 *
 * The key is the collection's identity, the join to `mplus_runs.rosterKeys`, and
 * what the orphan cleanup deletes by. A key that has drifted from the fields
 * beside it makes a character unreachable by lookup and, worse, invisible to the
 * cleanup - it would survive every pass forever.
 */
export async function expectMplusCharacterKeysWellFormed(db: Db): Promise<void> {
  const characters = await db.collection(MPLUS_CHARACTERS_COLLECTION).find({}).toArray();

  for (const character of characters) {
    expect(character.key, `I17: ${character.key} must match its identity fields`).toBe(
      mplusCharacterKey(character.region, character.realmSlug, character.characterName),
    );
    expect(character.nameKey, `I17: ${character.key} nameKey is the NFC, lowercased name`).toBe(
      mplusNameKey(character.characterName),
    );
  }
}

/**
 * I18 - every stored Mythic+ character is still named by a surviving run.
 *
 * The cleanup's postcondition. A character no run lists is one that has fallen
 * off the leaderboard entirely; left behind it would sit on the score board
 * forever, never refreshed and never removed, because nothing else would ever
 * look at it again.
 *
 * Deliberately NOT the converse: a character's `dungeonRuns` may reference a run
 * that has since been pruned, because a dungeon's best run is kept once earned
 * even after it drops out of the ingested window. That dangling reference is by
 * design - see `MplusCharacterDocument`.
 */
export async function expectNoOrphanMplusCharacters(db: Db): Promise<void> {
  const live = new Set(
    (await db.collection(MPLUS_RUNS_COLLECTION).distinct('rosterKeys')) as string[],
  );

  if (live.size === 0) return;

  const orphans = (await db.collection(MPLUS_CHARACTERS_COLLECTION).find({}).toArray())
    .filter((character) => !live.has(character.key as string))
    .map((character) => character.key);

  expect(orphans, 'I18: every mplus character must be named by a surviving run').toEqual([]);
}

/**
 * I15 — `mplus_runs` rows read correctly with `mplus_characters` gone.
 *
 * Self-contained for the same reason `archive_entries` is: a run is a
 * historical fact and must keep reading after the character is renamed,
 * transferred, or pruned off the board.
 */
export async function expectMplusRunsSelfContained(db: Db): Promise<void> {
  const before = await db.collection(MPLUS_RUNS_COLLECTION).find({}).sort({ _id: 1 }).toArray();
  const characters = await db.collection(MPLUS_CHARACTERS_COLLECTION).find({}).toArray();

  await db.collection(MPLUS_CHARACTERS_COLLECTION).deleteMany({});
  const after = await db.collection(MPLUS_RUNS_COLLECTION).find({}).sort({ _id: 1 }).toArray();

  if (characters.length > 0) {
    await db.collection(MPLUS_CHARACTERS_COLLECTION).insertMany(characters);
  }

  expect(after, 'I15: mplus_runs must not depend on mplus_characters').toEqual(before);
}

/**
 * I16 — a run's `rosterKeys` mirror its named roster members exactly.
 *
 * The flat mirror is what the `run_roster` index serves, so drift between it
 * and the roster it mirrors means a character lookup silently misses runs they
 * are in, or claims runs they are not.
 */
export async function expectMplusRosterKeysMirrorRoster(db: Db): Promise<void> {
  const runs = await db.collection(MPLUS_RUNS_COLLECTION).find({}).toArray();

  for (const run of runs) {
    const roster = (run.roster ?? []) as {
      region: string;
      realmSlug: string;
      characterName: string;
      anonymized: boolean;
    }[];
    const expected = roster
      .filter((member) => !member.anonymized)
      .map((member) => mplusCharacterKey(member.region, member.realmSlug, member.characterName));

    expect(run.rosterKeys, `I16: run ${run.keystoneRunId} rosterKeys mirror its roster`).toEqual(
      expected,
    );
  }
}

/**
 * I19 - a `complete` archive marker describes exactly the rows stored for it.
 *
 * The marker is what makes the archive run once, so a marker claiming more than
 * is stored makes the shortfall permanent: the season is never read again. The
 * rows are written before the marker for exactly this reason; this is what
 * catches the order being reversed.
 *
 * Checked per region, since each region's share is settled on its own, and
 * then for the season as a whole, so no run sits outside the regions recorded.
 *
 * Only `complete` markers. A `partial` or `incomplete` season still has a region
 * to read, whose rows the marker does not claim yet.
 */
export async function expectMplusArchiveMarkersMatchRows(db: Db): Promise<void> {
  const seasons = await db
    .collection(MPLUS_SEASONS_COLLECTION)
    .find({ 'archive.status': 'complete' })
    .toArray();

  for (const season of seasons) {
    const archive = season.archive as {
      runs: number;
      characters: number;
      regions?: Record<string, { runs: number; characters: number }>;
    };

    expect(archive.regions, `I19: ${season.slug} records its regions`).toBeDefined();

    for (const [region, entry] of Object.entries(archive.regions ?? {})) {
      const label = `I19: archive of ${season.slug} in ${region}`;
      const filter = { season: season.slug, region };

      expect(
        await db.collection(MPLUS_ARCHIVE_RUNS_COLLECTION).countDocuments(filter),
        `${label} runs`,
      ).toBe(entry.runs);
      expect(
        await db.collection(MPLUS_ARCHIVE_CHARACTERS_COLLECTION).countDocuments(filter),
        `${label} characters`,
      ).toBe(entry.characters);
    }

    expect(
      await db.collection(MPLUS_ARCHIVE_RUNS_COLLECTION).countDocuments({ season: season.slug }),
      `I19: ${season.slug} stores no run outside the regions it records`,
    ).toBe(archive.runs);
  }
}

/**
 * I20 - every dungeon a catalogued season lists is in the dungeon catalogue.
 *
 * Seasons reference dungeons by id so the details are stored once; an id with
 * no document is a season whose dungeons cannot be named.
 */
export async function expectMplusSeasonsReferenceKnownDungeons(db: Db): Promise<void> {
  const referenced = (await db
    .collection(MPLUS_SEASONS_COLLECTION)
    .distinct('dungeonIds')) as number[];

  if (referenced.length === 0) return;

  const known = new Set(
    (await db.collection(MPLUS_DUNGEONS_COLLECTION).distinct('id')) as number[],
  );

  expect(
    referenced.filter((id) => !known.has(id)),
    'I20: every dungeon a season lists must be catalogued',
  ).toEqual([]);
}

/**
 * I21 - the arithmetic inside Mythic+ spec representation is coherent.
 *
 * The Mythic+ counterpart of I9. Each document on its own: specs add up to the
 * classified slots and so do the roles, and the percentages add up to 100. And
 * each document against its neighbours: the per-dungeon documents of a region
 * add up to its all-dungeon one, and `all` adds up the regions.
 *
 * `slots` is counted rather than derived from runs: a roster is not always
 * five (§9.15), so nothing here multiplies by five.
 */
export async function expectMplusRepresentationCoherent(db: Db): Promise<void> {
  interface Doc {
    season: string;
    region: string;
    dungeonId: number | null;
    runs: number;
    slots: number;
    classified: number;
    roles: Record<string, number>;
    specs: { count: number; role: string; percent: number; rolePercent: number }[];
  }
  const docs = (await db
    .collection(MPLUS_SPEC_REPRESENTATION_COLLECTION)
    .find({})
    .toArray()) as unknown as Doc[];
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  // Stored at two decimals, so each spec can be off by half a hundredth.
  const within = (total: number, count: number) => Math.abs(total - 100) <= count * 0.005 + 1e-9;

  for (const doc of docs) {
    const label = `I21: ${doc.season} ${doc.region} dungeon ${doc.dungeonId ?? 'all'}`;

    expect(doc.classified, `${label} classified <= slots`).toBeLessThanOrEqual(doc.slots);
    expect(sum(doc.specs.map((spec) => spec.count)), `${label} specs sum to classified`).toBe(
      doc.classified,
    );
    expect(sum(Object.values(doc.roles)), `${label} roles sum to classified`).toBe(doc.classified);

    if (doc.classified > 0) {
      const percents = doc.specs.map((spec) => spec.percent);
      expect(within(sum(percents), percents.length), `${label} percent sums to 100`).toBe(true);

      for (const role of Object.keys(doc.roles)) {
        const inRole = doc.specs.filter((spec) => spec.role === role);
        expect(
          within(sum(inRole.map((spec) => spec.rolePercent)), inRole.length),
          `${label} rolePercent sums to 100 within ${role}`,
        ).toBe(true);
      }
    }
  }

  const totals = (group: Doc[]) => ({
    runs: sum(group.map((doc) => doc.runs)),
    slots: sum(group.map((doc) => doc.slots)),
    classified: sum(group.map((doc) => doc.classified)),
  });
  const pick = (doc: Doc | undefined) =>
    doc && { runs: doc.runs, slots: doc.slots, classified: doc.classified };

  for (const season of new Set(docs.map((doc) => doc.season))) {
    const ofSeason = docs.filter((doc) => doc.season === season);
    const regions = [...new Set(ofSeason.map((doc) => doc.region))].filter((r) => r !== 'all');

    for (const region of [...regions, 'all']) {
      const ofRegion = ofSeason.filter((doc) => doc.region === region);
      const whole = ofRegion.find((doc) => doc.dungeonId === null);
      const perDungeon = ofRegion.filter((doc) => doc.dungeonId !== null);

      if (perDungeon.length > 0) {
        expect(pick(whole), `I21: ${season} ${region} dungeons add up to the whole`).toEqual(
          totals(perDungeon),
        );
      }
    }

    if (regions.length === 0) continue;

    for (const dungeonId of new Set(ofSeason.map((doc) => doc.dungeonId))) {
      const all = ofSeason.find((doc) => doc.region === 'all' && doc.dungeonId === dungeonId);
      const parts = ofSeason.filter((doc) => doc.region !== 'all' && doc.dungeonId === dungeonId);

      expect(pick(all), `I21: ${season} all = the regions, dungeon ${dungeonId ?? 'all'}`).toEqual(
        totals(parts),
      );
    }
  }
}

/** A stored character's score per dungeon id, by key, for I22's `before`. */
export type MplusCharacterSnapshot = Map<string, Map<number, number>>;

/** Snapshot of `mplus_characters` for one season and region, taken before a pass. */
export async function snapshotMplusCharacters(
  db: Db,
  season: string,
  region: string,
): Promise<MplusCharacterSnapshot> {
  const rows = await db
    .collection(MPLUS_CHARACTERS_COLLECTION)
    .find({ season, region }, { projection: { key: 1, dungeonRuns: 1 } })
    .toArray();

  return new Map(
    rows.map((row) => [
      row.key as string,
      new Map(
        (row.dungeonRuns as { dungeon: { id: number }; score: number }[]).map((entry) => [
          entry.dungeon.id,
          entry.score,
        ]),
      ),
    ]),
  );
}

interface ServedRanking {
  score: number;
  run: {
    keystone_run_id: number;
    mythic_level: number;
    dungeon: { id: number };
    roster: {
      character: {
        id: number;
        name: string;
        realm: { slug: string };
        region: { slug: string };
        anonymized?: boolean;
      };
    }[];
  };
}

/**
 * I22 - what is stored for a (season, region) is what the fake served.
 *
 * The Mythic+ counterpart of I7, and the only Mythic+ invariant that looks
 * outward: I11-I21 all hold just as well over data that is consistently wrong.
 * A fold that picked the second-best run in every dungeon passes I12 perfectly.
 *
 * The window is what a pass reads: pages `0..maxPages-1`. Every run served in
 * it is stored, exactly, and no other. Every named member served has a
 * character whose score in each dungeon is the best it was served there,
 * unless `before` shows it already held a better one (the monotonic merge). A
 * dungeon stored that the window did not serve must be one `before` held.
 *
 * Opt-in, as I4 is: after a pass that stopped early it is legitimately false.
 * Omit `before` on a first pass, which makes every comparison exact.
 */
export async function expectMplusStoredMatchesServed(
  db: Db,
  world: { runsPage(season: string, region: string, page: number, dungeon?: string): unknown },
  scope: {
    season: string;
    region: string;
    /** Pages read per board. */
    maxPages: number;
    before?: MplusCharacterSnapshot;
    collections?: { runs: string; characters: string };
    /**
     * The boards the job read. The live pass reads each dungeon the season
     * lists, which is the default for the live collections; the archive reads
     * the all-dungeons board, the default for the archive's.
     */
    boards?: string[];
  },
): Promise<void> {
  const { season, region, maxPages } = scope;
  const before = scope.before ?? new Map<string, Map<number, number>>();
  const runsCollection = scope.collections?.runs ?? MPLUS_RUNS_COLLECTION;
  const charactersCollection = scope.collections?.characters ?? MPLUS_CHARACTERS_COLLECTION;
  const label = `I22: ${season} ${region}`;

  const boards = scope.boards ?? (scope.collections ? ['all'] : await liveBoardsOf(db, season));

  const served: ServedRanking[] = [];
  for (const board of boards) {
    for (let page = 0; page < maxPages; page += 1) {
      const { rankings } = world.runsPage(season, region, page, board) as {
        rankings: ServedRanking[];
      };
      if (rankings.length === 0) break;
      served.push(...rankings);
    }
  }

  // A run one clean pass missed stays for one more (`missedSince`), so it is
  // on its way out rather than stored as served.
  const stored = await db
    .collection(runsCollection)
    .find({ season, region, missedSince: { $exists: false } })
    .toArray();
  const storedById = new Map(stored.map((run) => [run.keystoneRunId as number, run]));
  const servedById = new Map(served.map((ranking) => [ranking.run.keystone_run_id, ranking]));

  expect(
    [...storedById.keys()].sort((a, b) => a - b),
    `${label} stores exactly the runs served`,
  ).toEqual([...servedById.keys()].sort((a, b) => a - b));

  const named = (ranking: ServedRanking) =>
    ranking.run.roster
      .map((slot) => slot.character)
      .filter((character) => !character.anonymized && character.id !== 0);
  const keyOf = (character: ReturnType<typeof named>[number]) =>
    mplusCharacterKey(character.region.slug, character.realm.slug, character.name);

  for (const [id, ranking] of servedById) {
    const run = storedById.get(id);
    if (!run) continue;

    expect(
      {
        score: run.score,
        level: run.mythicLevel,
        dungeon: run.dungeon.id,
        roster: [...(run.rosterKeys as string[])].sort(),
      },
      `${label} run ${id} is stored as served`,
    ).toEqual({
      score: ranking.score,
      level: ranking.run.mythic_level,
      dungeon: ranking.run.dungeon.id,
      roster: named(ranking).map(keyOf).sort(),
    });
  }

  // Each named member's best score per dungeon across the window.
  const best = new Map<string, Map<number, number>>();
  for (const ranking of served) {
    for (const character of named(ranking)) {
      const key = keyOf(character);
      const dungeons = best.get(key) ?? new Map<number, number>();
      const dungeonId = ranking.run.dungeon.id;
      dungeons.set(dungeonId, Math.max(dungeons.get(dungeonId) ?? -Infinity, ranking.score));
      best.set(key, dungeons);
    }
  }

  const characters = await db
    .collection(charactersCollection)
    .find({ season, key: { $in: [...best.keys()] } })
    .toArray();
  const byKey = new Map(characters.map((character) => [character.key as string, character]));

  for (const [key, dungeons] of best) {
    const character = byKey.get(key);
    expect(character, `${label} ${key} was served and must be stored`).toBeDefined();
    if (!character) continue;

    const storedScores = new Map(
      (character.dungeonRuns as { dungeon: { id: number }; score: number }[]).map((entry) => [
        entry.dungeon.id,
        entry.score,
      ]),
    );
    const held = before.get(key) ?? new Map<number, number>();

    for (const [dungeonId, score] of dungeons) {
      const heldScore = held.get(dungeonId);
      const expected = heldScore === undefined ? score : Math.max(score, heldScore);

      expect(
        storedScores.get(dungeonId),
        `${label} ${key} dungeon ${dungeonId} is the best served or held`,
      ).toBe(expected);
    }

    for (const dungeonId of storedScores.keys()) {
      if (dungeons.has(dungeonId)) continue;
      expect(
        held.has(dungeonId),
        `${label} ${key} dungeon ${dungeonId} was not served, so it must have been held before`,
      ).toBe(true);
    }
  }
}

/**
 * I23 - every cutoffs record is well formed.
 *
 * The status decides whether a region is asked again, so a record whose
 * attempts and status disagree is one that is either asked for ever or never.
 * Pass `regions` to also require every region recorded to be a configured one.
 */
export async function expectMplusCutoffsWellFormed(db: Db, regions?: string[]): Promise<void> {
  const seasons = await db
    .collection(MPLUS_SEASONS_COLLECTION)
    .find({ cutoffs: { $exists: true } })
    .toArray();

  for (const season of seasons) {
    expect(
      season.catalogueUpdatedAt,
      `I23: ${season.slug} has cutoffs, so it must be a catalogued season`,
    ).toBeInstanceOf(Date);

    const records = season.cutoffs as Record<
      string,
      {
        status: string;
        attempts: number;
        lastError?: string;
        keystones: Record<string, unknown>;
        quantiles: Record<string, unknown>;
      }
    >;

    for (const [region, record] of Object.entries(records)) {
      const label = `I23: ${season.slug} ${region}`;

      if (regions) expect(regions, `${label} is a configured region`).toContain(region);
      expect(['ok', 'missing', 'failed', 'unavailable'], `${label} status`).toContain(
        record.status,
      );

      if (record.status === 'ok') {
        expect(record.attempts, `${label} ok has no failed attempts`).toBe(0);
        expect(record.lastError, `${label} ok carries no error`).toBeUndefined();
        for (const [tier, cutoff] of Object.entries({ ...record.keystones, ...record.quantiles })) {
          expect(cutoff, `${label} ${tier} is stored only when awarded`).not.toBeNull();
        }
      } else {
        expect(record.lastError, `${label} ${record.status} says why`).toBeTruthy();
        expect(record.attempts, `${label} ${record.status} counts its attempt`).toBeGreaterThan(0);
      }

      if (record.status === 'failed') {
        expect(record.attempts, `${label} failed is below the cap`).toBeLessThan(3);
      }
      if (record.status === 'unavailable') {
        expect(record.attempts, `${label} unavailable reached the cap`).toBeGreaterThanOrEqual(3);
      }
    }
  }
}

/**
 * I24 - a character and its runs agree on the region.
 *
 * I17 assumes this. The fold files a character under the board's region but
 * builds its key from `character.region.slug`, so the two agree only as long as
 * Raider.io never puts another region's character on a board — and the sync
 * endpoint, which looks a character up by region, finds it by neither if they
 * ever do not.
 */
export async function expectMplusRegionsCoherent(
  db: Db,
  collections: { runs: string; characters: string } = {
    runs: MPLUS_RUNS_COLLECTION,
    characters: MPLUS_CHARACTERS_COLLECTION,
  },
): Promise<void> {
  const characters = await db
    .collection(collections.characters)
    .find({}, { projection: { key: 1, region: 1 } })
    .toArray();
  expect(
    characters
      .filter((character) => !String(character.key).startsWith(`${character.region}/`))
      .map((character) => `${character.region}: ${character.key}`),
    `I24: every character in ${collections.characters} is keyed in its own region`,
  ).toEqual([]);

  const runs = await db
    .collection(collections.runs)
    .find({}, { projection: { keystoneRunId: 1, region: 1, rosterKeys: 1 } })
    .toArray();
  expect(
    runs.flatMap((run) =>
      ((run.rosterKeys ?? []) as string[])
        .filter((key) => !key.startsWith(`${run.region}/`))
        .map((key) => `${run.region} run ${run.keystoneRunId}: ${key}`),
    ),
    `I24: every roster key in ${collections.runs} is in the run's region`,
  ).toEqual([]);
}

/**
 * I25 - no archived row without a marker that owns it.
 *
 * The reverse of I19, which checks only that a `complete` marker's rows are
 * there. Rows a marker does not name are rows nothing will ever read again, and
 * representation is never computed from them. A season with no marker at all
 * is allowed: that is rows written before a crash, awaiting adoption.
 */
export async function expectMplusArchiveRowsOwned(db: Db): Promise<void> {
  const pairs = new Set<string>();

  for (const collection of [MPLUS_ARCHIVE_RUNS_COLLECTION, MPLUS_ARCHIVE_CHARACTERS_COLLECTION]) {
    const rows = await db
      .collection(collection)
      .aggregate<{ _id: { season: string; region: string } }>([
        { $group: { _id: { season: '$season', region: '$region' } } },
      ])
      .toArray();
    for (const row of rows) pairs.add(`${row._id.season}|${row._id.region}`);
  }

  if (pairs.size === 0) return;

  const markers = new Map(
    (
      await db
        .collection(MPLUS_SEASONS_COLLECTION)
        .find({}, { projection: { slug: 1, archive: 1 } })
        .toArray()
    ).map((season) => [season.slug as string, season.archive as { regions?: object } | undefined]),
  );

  const unowned = [...pairs].filter((pair) => {
    const [season, region] = pair.split('|');
    const marker = markers.get(season);

    return marker !== undefined && !(region in (marker.regions ?? {}));
  });

  expect(unowned, 'I25: every archived (season, region) is named by its marker').toEqual([]);
}

interface StoredBoardEntry {
  rank: number;
  guildId: number;
  encountersPulled: { encounterId: number | null; slug: string }[];
  encountersDefeated: { encounterId: number | null; slug: string }[];
}

interface StoredRaid {
  slug: string;
  encounters: { id: number; slug: string }[];
  /** By region, then by difficulty. */
  guilds?: Record<string, Record<string, StoredBoardEntry[]>>;
  guildsUpdatedAt?: Record<string, Record<string, Date>>;
}

/** Every stored board of a raid, named `region/difficulty`. */
function boardsOf(raid: StoredRaid): [string, StoredBoardEntry[]][] {
  return Object.entries(raid.guilds ?? {}).flatMap(([region, byDifficulty]) =>
    Object.entries(byDifficulty).map(([difficulty, board]): [string, StoredBoardEntry[]] => [
      `${region}/${difficulty}`,
      board,
    ]),
  );
}

/**
 * I26 - every guild a raid's board names is a document in `guilds`.
 *
 * A board carries only the id; the name, faction and logo are read through it.
 * An id that resolves to nothing is a row on a ranking with nothing to show.
 */
export async function expectRaidBoardsResolve(db: Db): Promise<void> {
  const raids = await db
    .collection<StoredRaid>(RAIDS_COLLECTION)
    .find({ guilds: { $exists: true } }, { projection: { slug: 1, guilds: 1 } })
    .toArray();
  if (raids.length === 0) return;

  const known = new Set(
    (
      await db
        .collection(GUILDS_COLLECTION)
        .find({}, { projection: { id: 1 } })
        .toArray()
    ).map((guild) => guild.id as number),
  );
  const dangling = raids.flatMap((raid) =>
    boardsOf(raid).flatMap(([name, board]) =>
      board
        .filter((entry) => !known.has(entry.guildId))
        .map((entry) => `${raid.slug}/${name}#${entry.rank}:${entry.guildId}`),
    ),
  );

  expect(dangling, 'I26: every ranked guildId is a guild document').toEqual([]);
}

/**
 * I27 - a stored board is one a reader can trust without checking.
 *
 * Best first with no rank or guild twice, no longer than the top hundred,
 * stamped with when it was read, and every boss it names tied to the raid's own
 * encounter of that slug - or to none, never to another boss's.
 */
export async function expectRaidBoardsWellFormed(db: Db): Promise<void> {
  const raids = await db
    .collection<StoredRaid>(RAIDS_COLLECTION)
    .find(
      { $or: [{ guilds: { $exists: true } }, { guildsUpdatedAt: { $exists: true } }] },
      { projection: { slug: 1, encounters: 1, guilds: 1, guildsUpdatedAt: 1 } },
    )
    .toArray();

  for (const raid of raids) {
    const boards = boardsOf(raid);
    const idBySlug = new Map(raid.encounters.map((encounter) => [encounter.slug, encounter.id]));
    const stamped = Object.entries(raid.guildsUpdatedAt ?? {}).flatMap(([region, byDifficulty]) =>
      Object.keys(byDifficulty).map((difficulty) => `${region}/${difficulty}`),
    );

    expect(stamped.sort(), `I27: ${raid.slug} stamps exactly the boards it stores`).toEqual(
      boards.map(([name]) => name).sort(),
    );

    for (const [name, board] of boards) {
      const label = `I27: ${raid.slug}/${name}`;
      const ranks = board.map((entry) => entry.rank);

      expect(board.length, `${label} is at most the top hundred`).toBeLessThanOrEqual(100);
      expect(ranks, `${label} is stored best first`).toEqual([...ranks].sort((a, b) => a - b));
      expect(new Set(ranks).size, `${label} gives no rank twice`).toBe(ranks.length);
      expect(
        new Set(board.map((entry) => entry.guildId)).size,
        `${label} lists no guild twice`,
      ).toBe(board.length);

      const mislinked = board.flatMap((entry) =>
        [...entry.encountersPulled, ...entry.encountersDefeated]
          .filter((boss) => boss.encounterId !== (idBySlug.get(boss.slug) ?? null))
          .map((boss) => `#${entry.rank}:${boss.slug}`),
      );
      expect(mislinked, `${label} ties each boss to the raid's own encounter`).toEqual([]);
    }
  }
}

/**
 * I28 - a stored board has no hole a further page would fill.
 *
 * Opt-in, with the Raider.io world, and only meaningful straight after the
 * boards were read: every stored board of a listed raid holds exactly the
 * guilds the world serves for ranks 1 to 100 of it, in order. The
 * outward-looking check for boards, as I7 is for the ladders - self-consistency
 * cannot see a board cut short.
 */
export async function expectRaidBoardsMatchWorld(db: Db, world: MplusWorld): Promise<void> {
  const raids = await db
    .collection<StoredRaid & { unlistedAt?: Date }>(RAIDS_COLLECTION)
    .find(
      { guilds: { $exists: true }, unlistedAt: { $exists: false } },
      { projection: { slug: 1, guilds: 1 } },
    )
    .toArray();

  for (const raid of raids) {
    for (const [name, board] of boardsOf(raid)) {
      const [region, difficulty] = name.split('/');
      const served = world
        .rankedGuilds(raid.slug, region, difficulty)
        .filter((entry) => entry.rank <= 100 && entry.guild.notServed !== true)
        .map((entry) => [entry.rank, entry.guild.id]);

      expect(
        board.map((entry) => [entry.rank, entry.guildId]),
        `I28: ${raid.slug}/${name} holds every guild served for ranks 1-100`,
      ).toEqual(served);
    }
  }
}

/**
 * I31 - every searchable name carries its folded form, and it is the fold of
 * the name it sits beside. A document written without one cannot be found by
 * the search; one folded by a different rule is found by the wrong queries.
 */
export async function expectSearchNamesFolded(db: Db): Promise<void> {
  const searchable: [string, string][] = [
    [CHARACTERS_COLLECTION, 'characterName'],
    [MPLUS_CHARACTERS_COLLECTION, 'characterName'],
    [MPLUS_ARCHIVE_CHARACTERS_COLLECTION, 'characterName'],
    [GUILDS_COLLECTION, 'name'],
  ];

  for (const [collection, field] of searchable) {
    const documents = await db
      .collection(collection)
      .find({}, { projection: { [field]: 1, searchName: 1 } })
      .toArray();
    const wrong = documents
      .filter((document) => document.searchName !== searchNameOf(String(document[field])))
      .map((document) => `${String(document[field])} -> ${String(document.searchName)}`);

    expect(wrong, `I31: ${collection}.searchName is the fold of ${field}`).toEqual([]);
  }
}

/** I29 - a guild document is whole. */
export async function expectGuildsWhole(db: Db): Promise<void> {
  const guilds = await db.collection(GUILDS_COLLECTION).find({}).toArray();
  const broken = guilds
    .filter(
      (guild) =>
        !Number.isInteger(guild.id) ||
        typeof guild.name !== 'string' ||
        guild.name.length === 0 ||
        !(guild.region === null || ['us', 'eu', 'kr', 'tw', 'cn'].includes(guild.region)) ||
        !(guild.realm === null || (typeof guild.realm?.slug === 'string' && guild.realm.slug)) ||
        !(guild.updatedAt instanceof Date) ||
        !('faction' in guild) ||
        !('logo' in guild),
    )
    .map((guild) => guild.id);

  expect(broken, 'I29: every guild has an id, a name, a known region, a realm or null').toEqual([]);
  expect(new Set(guilds.map((guild) => guild.id)).size, 'I29: no guild id twice').toBe(
    guilds.length,
  );
}

/** Half of MongoDB's document limit: "with room to spare". */
const RAID_DOCUMENT_BUDGET_BYTES = 8 * 1024 * 1024;

/**
 * I30 - a raid document keeps both halves.
 *
 * The catalogue and the rankings write the same document field by field. A
 * write of one that replaced the document would lose the other, and the boards
 * are the one thing here that grows.
 */
export async function expectRaidDocumentsWhole(db: Db): Promise<void> {
  const raids = await db.collection(RAIDS_COLLECTION).find({}).toArray();

  for (const raid of raids) {
    const label = `I30: ${raid.slug ?? raid.id}`;

    expect(
      Number.isInteger(raid.id) &&
        typeof raid.slug === 'string' &&
        Array.isArray(raid.encounters) &&
        typeof raid.starts === 'object' &&
        typeof raid.ends === 'object' &&
        raid.catalogueUpdatedAt instanceof Date,
      `${label} still has its catalogue fields`,
    ).toBe(true);
    expect(BSON.calculateObjectSize(raid), `${label} is well under the 16 MB limit`).toBeLessThan(
      RAID_DOCUMENT_BUDGET_BYTES,
    );
  }
}

interface StoredBoss {
  id: number;
  raidId: number;
  raidSlug: string;
  slug: string;
  bossRankings?: Record<string, Record<string, { rank: number; guildId: number }[]>>;
  bossRankingsUpdatedAt?: Record<string, Record<string, Date>>;
}

/**
 * I32 - a boss belongs to its raid, and its boards are as trustworthy as one.
 *
 * Every boss names a stored raid, by id and by that raid's slug, that lists it
 * among its encounters under the same slug; every board is stamped, best first, no guild twice, at most fifty,
 * and every guild it names is a document in `guilds`.
 */
export async function expectBossesWellFormed(db: Db): Promise<void> {
  const bosses = await db.collection<StoredBoss>(BOSSES_COLLECTION).find({}).toArray();
  if (bosses.length === 0) return;

  const raids = new Map(
    (
      await db
        .collection<StoredRaid & { id: number }>(RAIDS_COLLECTION)
        .find({}, { projection: { id: 1, encounters: 1 } })
        .toArray()
    ).map((raid) => [raid.id, raid.encounters]),
  );
  const raidSlugs = new Map(
    (
      await db
        .collection<StoredRaid & { id: number }>(RAIDS_COLLECTION)
        .find({}, { projection: { id: 1, slug: 1 } })
        .toArray()
    ).map((raid) => [raid.id, raid.slug]),
  );
  const known = new Set(
    (
      await db
        .collection(GUILDS_COLLECTION)
        .find({}, { projection: { id: 1 } })
        .toArray()
    ).map((guild) => guild.id as number),
  );

  for (const boss of bosses) {
    const label = `I32: boss ${boss.id} (${boss.slug})`;
    const encounters = raids.get(boss.raidId);

    expect(encounters, `${label} names a stored raid`).toBeDefined();
    expect(boss.raidSlug, `${label} carries its raid's slug`).toBe(raidSlugs.get(boss.raidId));
    expect(
      encounters!.find((encounter) => encounter.id === boss.id)?.slug,
      `${label} is one of its raid's encounters, by id and slug`,
    ).toBe(boss.slug);

    const stamped = Object.entries(boss.bossRankingsUpdatedAt ?? {}).flatMap(
      ([region, byDifficulty]) => Object.keys(byDifficulty).map((d) => `${region}/${d}`),
    );
    const boards = Object.entries(boss.bossRankings ?? {}).flatMap(([region, byDifficulty]) =>
      Object.entries(byDifficulty).map(
        ([difficulty, board]): [string, { rank: number; guildId: number }[]] => [
          `${region}/${difficulty}`,
          board,
        ],
      ),
    );
    expect(stamped.sort(), `${label} stamps exactly the boards it stores`).toEqual(
      boards.map(([name]) => name).sort(),
    );

    for (const [name, board] of boards) {
      const ranks = board.map((entry) => entry.rank);

      expect(board.length, `${label} ${name} is at most fifty`).toBeLessThanOrEqual(50);
      expect(ranks, `${label} ${name} is best first`).toEqual([...ranks].sort((a, b) => a - b));
      expect(new Set(board.map((entry) => entry.guildId)).size, `${label} ${name}`).toBe(
        board.length,
      );
      expect(
        board.filter((entry) => !known.has(entry.guildId)).map((entry) => entry.guildId),
        `${label} ${name}: every guildId is a guild document`,
      ).toEqual([]);
    }
  }
}

/** The dungeon boards the live pass reads for a season: each dungeon it lists, by slug. */
async function liveBoardsOf(db: Db, season: string): Promise<string[]> {
  const entry = await db.collection(MPLUS_SEASONS_COLLECTION).findOne({ slug: season });
  const ids = (entry?.dungeonIds ?? []) as number[];
  const slugs = new Map(
    (
      await db
        .collection(MPLUS_DUNGEONS_COLLECTION)
        .find({ id: { $in: ids } })
        .toArray()
    ).map((dungeon) => [dungeon.id as number, dungeon.slug as string]),
  );

  return ids.length > 0 && ids.every((id) => slugs.has(id))
    ? ids.map((id) => slugs.get(id)!)
    : ['all'];
}
