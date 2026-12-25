import { Injectable, Logger } from '@nestjs/common';
import { MongoBulkWriteError, type AnyBulkWriteOperation, type Filter } from 'mongodb';
import { searchNameOf } from '@denipetrov/spirit-link/search';

import { type Bracket, type Region } from '../blizzard/blizzard.constants.js';
import { MongoService } from '../database/mongo.service.js';
import { AccountLinkRegistry } from '../account-link/account-link.registry.js';
import { HiddenRegistry } from '../hidden/hidden.registry.js';
import { type CharacterDocument, type CharacterProfile } from './entities/character.entity.js';

/** Profile fields owned by the character summary endpoint. */
export const PROFILE_SUMMARY_KEYS = [
  'race',
  'class',
  'level',
  'gender',
  'guild',
  'realmName',
  'title',
  'averageItemLevel',
  'equippedItemLevel',
  'lastLoginAt',
] as const satisfies readonly (keyof CharacterProfile)[];

/** Profile fields owned by the specializations endpoint. */
export const PROFILE_SPEC_KEYS = [
  'spec',
  'heroTalentTree',
  'talentLoadouts',
] as const satisfies readonly (keyof CharacterProfile)[];

export type ProfileSummaryFields = Pick<CharacterProfile, (typeof PROFILE_SUMMARY_KEYS)[number]>;
export type ProfileSpecFields = Pick<CharacterProfile, (typeof PROFILE_SPEC_KEYS)[number]>;
import type { CharacterBracketUpdate } from './leaderboard.mapper.js';
import { CHARACTERS_COLLECTION } from '../database/collections.js';

const BULK_CHUNK_SIZE = 1_000;
const DUPLICATE_KEY = 11000;

/**
 * The characters enrichment serves at all. Only ladder characters need it:
 * every other type arrives with its profile already bundled in.
 */
const ENRICHABLE = { characterType: 'PvP' } as const satisfies Filter<CharacterDocument>;

/**
 * The characters enrichment would pick, shared by selection and by the demand
 * count so the two can never disagree about which set they mean.
 *
 * Exported so the integration suite can explain it against a real query plan.
 */
export function enrichmentFilter(
  summaryStaleBefore: Date,
  specsStaleBefore: Date,
  onlyNew: boolean,
): Filter<CharacterDocument> {
  if (onlyNew) return { ...ENRICHABLE, profileFetchedAt: { $exists: false } };

  return {
    ...ENRICHABLE,
    $or: [
      { profileFetchedAt: { $exists: false } },
      { profileFetchedAt: { $lt: summaryStaleBefore } },
      { specsFetchedAt: { $exists: false } },
      { specsFetchedAt: { $lt: specsStaleBefore } },
    ],
  };
}

@Injectable()
export class CharacterRepository {
  private readonly logger = new Logger(CharacterRepository.name);

  constructor(
    private readonly mongo: MongoService,
    private readonly hidden: HiddenRegistry,
    private readonly accounts: AccountLinkRegistry,
  ) {}

  private get collection() {
    return this.mongo.collection<CharacterDocument>(CHARACTERS_COLLECTION);
  }

  /**
   * Merges a bracket's results into each character's document, creating the
   * document on first sight. Identity fields are refreshed on every sweep so
   * renames and faction changes follow along.
   *
   * A character the sweep creates is `PvP`. The type is set on insert only: the
   * sweep reclassifying a document some other source created would put it in
   * the enrichment queue and spend quota on a profile that source already has.
   *
   * Written as an update pipeline, so each ladder's stored rating becomes its
   * `previousRating` in the same write that replaces it — no read first. Every
   * value is wrapped in `$literal`: inside a pipeline a string beginning with
   * `$` would otherwise be read as a field path.
   */
  async upsertBracketEntries(updates: readonly CharacterBracketUpdate[]): Promise<number> {
    let written = 0;

    for (let offset = 0; offset < updates.length; offset += BULK_CHUNK_SIZE) {
      const chunk = updates.slice(offset, offset + BULK_CHUNK_SIZE);
      const operations = chunk.map<AnyBulkWriteOperation<CharacterDocument>>((update) => ({
        updateOne: {
          filter: {
            seasonId: update.seasonId,
            region: update.region,
            characterId: update.characterId,
          },
          // On insert the filter's fields are set first, so the identity needs
          // nothing here; a pipeline has no $setOnInsert, so the type is kept
          // when present and `PvP` only when the document is new.
          update: [
            {
              $set: {
                characterName: { $literal: update.characterName },
                searchName: { $literal: searchNameOf(update.characterName) },
                realmId: { $literal: update.realmId },
                realmSlug: { $literal: update.realmSlug },
                faction: { $literal: update.faction },
                hidden: {
                  $literal: this.hidden.isCharacterHidden(
                    update.region,
                    update.realmSlug,
                    update.characterName,
                  ),
                },
                accountId: {
                  $literal: this.accounts.accountOfCharacter(update.region, update.characterId),
                },
                updatedAt: { $literal: update.stats.fetchedAt },
                characterType: { $ifNull: ['$characterType', 'PvP'] },
                [`brackets.${update.bracket}`]: {
                  $mergeObjects: [
                    { $literal: update.stats },
                    {
                      previousRating: {
                        $ifNull: [`$brackets.${update.bracket}.rating`, null],
                      },
                    },
                  ],
                },
                [`ratings.${update.bracket}`]: { $literal: update.stats.rating },
              },
            },
          ],
          upsert: true,
        },
      }));

      written += await this.writeChunk(operations);
    }

    return written;
  }

  /**
   * Two brackets of the same region are swept concurrently and now land on the
   * same character document, so an upsert can lose the race on the identity
   * index. The document exists by the time the error comes back, so replaying
   * just the losing operations settles them as plain updates.
   */
  private async writeChunk(
    operations: AnyBulkWriteOperation<CharacterDocument>[],
    replayDuplicates = true,
  ): Promise<number> {
    try {
      const result = await this.collection.bulkWrite(operations, { ordered: false });
      return result.upsertedCount + result.modifiedCount;
    } catch (error) {
      if (!(error instanceof MongoBulkWriteError) || !replayDuplicates) {
        throw error;
      }

      const writeErrors = Array.isArray(error.writeErrors)
        ? error.writeErrors
        : [error.writeErrors];
      const duplicates = writeErrors.filter((writeError) => writeError.code === DUPLICATE_KEY);

      // Anything other than a lost upsert race is a real failure.
      if (duplicates.length !== writeErrors.length) {
        throw error;
      }

      this.logger.debug(`Replaying ${duplicates.length} upserts that raced on character identity`);
      const replayed = duplicates.map((writeError) => operations[writeError.index]);

      return (
        error.result.upsertedCount +
        error.result.modifiedCount +
        (await this.writeChunk(replayed, false))
      );
    }
  }

  /**
   * The next characters due for profile enrichment. `onlyNew` restricts the
   * batch to characters a sweep has just discovered; otherwise never-enriched
   * characters still come first, because the absent field sorts ahead of dates.
   */
  async findProfilesToEnrich(
    summaryStaleBefore: Date,
    specsStaleBefore: Date,
    limit: number,
    onlyNew = false,
  ): Promise<CharacterDocument[]> {
    const filter = enrichmentFilter(summaryStaleBefore, specsStaleBefore, onlyNew);

    // Specs have the shorter TTL, so their timestamp is the one that paces the
    // queue: anything due for a summary refresh is necessarily due for specs too.
    return this.collection.find(filter).sort({ specsFetchedAt: 1 }).limit(limit).toArray();
  }

  /**
   * How much enrichment work is due: characters, and the requests they need.
   *
   * Uses the same filter selection does, deliberately — a batch sized from a
   * count of a different set would buy the wrong number of characters. A
   * character due for both halves costs two requests, one due for specs alone
   * costs one, so the request total is the two half-counts added rather than
   * the character count doubled.
   */
  async countEnrichmentDemand(
    summaryStaleBefore: Date,
    specsStaleBefore: Date,
    onlyNew = false,
  ): Promise<{ characters: number; requests: number }> {
    const base = enrichmentFilter(summaryStaleBefore, specsStaleBefore, onlyNew);
    const summaryStale: Filter<CharacterDocument> = {
      $or: [
        { profileFetchedAt: { $exists: false } },
        { profileFetchedAt: { $lt: summaryStaleBefore } },
      ],
    };
    const specsStale: Filter<CharacterDocument> = {
      $or: [{ specsFetchedAt: { $exists: false } }, { specsFetchedAt: { $lt: specsStaleBefore } }],
    };

    const [characters, summaryDue, specsDue] = await Promise.all([
      this.collection.countDocuments(base),
      this.collection.countDocuments({ $and: [base, summaryStale] }),
      this.collection.countDocuments({ $and: [base, specsStale] }),
    ]);

    return { characters, requests: summaryDue + specsDue };
  }

  /**
   * Characters enrichment serves. A real count rather than collection metadata
   * now that characters needing no enrichment share the collection. It is
   * answered from the prefix of the staleness index, so it stays cheap.
   */
  population(): Promise<number> {
    return this.collection.countDocuments(ENRICHABLE);
  }

  /**
   * The stalest spec refresh among characters that have had one, or null.
   * Never-enriched characters are excluded: a backlog on first fill is not the
   * same thing as a queue that has stopped keeping up.
   */
  async oldestSpecsRefresh(): Promise<Date | null> {
    const oldest = await this.collection
      .find(
        { ...ENRICHABLE, specsFetchedAt: { $exists: true } },
        { projection: { specsFetchedAt: 1 } },
      )
      .sort({ specsFetchedAt: 1 })
      .limit(1)
      .next();

    return oldest?.specsFetchedAt ?? null;
  }

  /** How many enrichable characters have never had a profile fetched. */
  countUnenriched(): Promise<number> {
    return this.collection.countDocuments({ ...ENRICHABLE, profileFetchedAt: { $exists: false } });
  }

  /**
   * Writes the summary half of a profile. Field-level so it cannot clobber the
   * spec half, which is refreshed on a different schedule.
   */
  async saveProfileSummary(
    seasonId: number,
    region: Region,
    characterId: number,
    summary: ProfileSummaryFields,
    fetchedAt: Date,
  ): Promise<void> {
    await this.collection.updateOne(
      { seasonId, region, characterId },
      {
        $set: {
          'profile.race': summary.race,
          'profile.class': summary.class,
          'profile.level': summary.level,
          'profile.gender': summary.gender,
          'profile.guild': summary.guild,
          'profile.realmName': summary.realmName,
          'profile.title': summary.title,
          'profile.averageItemLevel': summary.averageItemLevel,
          'profile.equippedItemLevel': summary.equippedItemLevel,
          'profile.lastLoginAt': summary.lastLoginAt,
          profileStatus: 'ok',
          profileFetchedAt: fetchedAt,
        },
      },
    );
  }

  /** Writes the spec half: active specialisation and hero talent tree. */
  async saveProfileSpecs(
    seasonId: number,
    region: Region,
    characterId: number,
    specs: ProfileSpecFields,
    fetchedAt: Date,
  ): Promise<void> {
    await this.collection.updateOne(
      { seasonId, region, characterId },
      {
        $set: {
          'profile.spec': specs.spec,
          'profile.heroTalentTree': specs.heroTalentTree,
          'profile.talentLoadouts': specs.talentLoadouts,
          specsFetchedAt: fetchedAt,
        },
      },
    );
  }

  /**
   * Records that Blizzard has no such character. The timestamp still moves so
   * the TTL keeps it out of the queue until it is worth re-checking.
   */
  async markProfileMissing(
    seasonId: number,
    region: Region,
    characterId: number,
    fetchedAt: Date,
  ): Promise<void> {
    await this.collection.updateOne(
      { seasonId, region, characterId },
      {
        $set: { profileStatus: 'missing', profileFetchedAt: fetchedAt, specsFetchedAt: fetchedAt },
        $unset: { profile: '' },
      },
    );
  }

  /**
   * Records that one half of a character's profile could not be read, and
   * stamps that half so the character yields its place in the queue.
   *
   * The stamp is the whole point. Selection sorts by the fetch timestamps
   * ascending and an absent field sorts before every date, so a character that
   * fails without being stamped is re-selected on every pass forever. Once
   * enough of them accumulate to fill a batch, nothing else is ever enriched
   * again — and the job goes on reporting successful runs while it happens.
   *
   * Whatever profile data is already stored is left alone: unlike a 404, the
   * character still exists, and stale-but-real data beats no data.
   */
  async markProfileUnreadable(
    seasonId: number,
    region: Region,
    characterId: number,
    half: 'summary' | 'specs',
    retryAfter: Date,
    permanent: boolean,
  ): Promise<void> {
    const field = half === 'summary' ? 'profileFetchedAt' : 'specsFetchedAt';

    await this.collection.updateOne(
      { seasonId, region, characterId },
      {
        $set: {
          [field]: retryAfter,
          // Only a schema failure is worth flagging on the document; a timeout
          // says nothing about the character and would just churn the field.
          ...(permanent ? { profileStatus: 'unparseable' as const } : {}),
        },
      },
    );
  }

  /**
   * What each of a character's ladders holds now: the rank the sweep last
   * recorded, which a sync carries none of and so keeps, and the rating, which
   * a sync's write turns into `previousRating`. Empty for an unknown character.
   */
  async storedLadders(
    seasonId: number,
    region: Region,
    characterId: number,
  ): Promise<Record<string, { rank: number | null; rating: number }>> {
    const document = await this.collection.findOne(
      { seasonId, region, characterId },
      { projection: { _id: 0, brackets: 1 } },
    );

    return Object.fromEntries(
      Object.entries(document?.brackets ?? {}).flatMap(([bracket, stats]) =>
        stats ? [[bracket, { rank: stats.rank ?? null, rating: stats.rating }]] : [],
      ),
    );
  }

  /**
   * Updates an existing character from the sync endpoint. Never inserts: a
   * character absent here holds no rating we care about, and creating one would
   * fill the collection with players no ladder lists.
   *
   * Ladder data is authoritative for every bracket at once, so `brackets` and
   * `ratings` are set wholesale. The profile is merged field by field instead —
   * a caller that knows a character's race must not blank their spec by omitting
   * it — and only the halves actually supplied get their enrichment timestamp
   * stamped, so the worker still fills in whatever was left out.
   */
  async updateCharacter(
    // No `characterType`: this never inserts, so the type is whatever the
    // document was created with.
    // No `hidden` either: it follows the name and realm, from the hidden list.
    // Nor `accountId`: it follows the character id, from the account links.
    document: Omit<
      CharacterDocument,
      | 'characterType'
      | 'profile'
      | 'profileStatus'
      | 'profileFetchedAt'
      | 'specsFetchedAt'
      | 'hidden'
      | 'accountId'
    >,
    profile?: Partial<CharacterProfile>,
  ): Promise<{ matched: boolean }> {
    const { seasonId, region, characterId, ...fields } = document;
    const update: Record<string, unknown> = {
      ...fields,
      hidden: this.hidden.isCharacterHidden(region, fields.realmSlug, fields.characterName),
      accountId: this.accounts.accountOfCharacter(region, characterId),
    };

    if (profile) {
      const supplied = (keys: readonly (keyof CharacterProfile)[]) =>
        keys.some((key) => profile[key] !== undefined);

      for (const [key, value] of Object.entries(profile)) {
        if (value !== undefined) update[`profile.${key}`] = value;
      }

      if (supplied(PROFILE_SUMMARY_KEYS)) {
        update.profileStatus = 'ok';
        update.profileFetchedAt = document.updatedAt;
      }
      if (supplied(PROFILE_SPEC_KEYS)) {
        update.specsFetchedAt = document.updatedAt;
      }
    }

    const result = await this.collection.updateOne(
      { seasonId, region, characterId },
      { $set: update },
    );

    return { matched: result.matchedCount > 0 };
  }

  /**
   * Clears a bracket result this sweep did not refresh — the character fell off
   * that ladder. Both the payload and its mirrored rating go.
   *
   * `ratings.<bracket>` is always written and removed with `brackets.<bracket>`,
   * so asking for it narrows the scan to that ladder's characters through
   * `bracket_ratings`. Without it the only usable index was the identity one's
   * `seasonId, region` prefix: every sweep read a whole region once per ladder
   * (332 times, ~9 s each in production on 25 Dec 2026), which held MongoDB at
   * 1.8 cores for the length of the sweep. The hint keeps the planner from
   * racing its way back to the identity index.
   */
  async pruneBracket(
    seasonId: number,
    region: Region,
    bracket: Bracket,
    before: Date,
  ): Promise<number> {
    const dropped = await this.collection.updateMany(
      {
        seasonId,
        region,
        [`ratings.${bracket}`]: { $exists: true },
        [`brackets.${bracket}.fetchedAt`]: { $lt: before },
      },
      { $unset: { [`brackets.${bracket}`]: '', [`ratings.${bracket}`]: '' } },
      { hint: 'bracket_ratings' },
    );

    return dropped.modifiedCount;
  }

  /**
   * Clears brackets Blizzard no longer publishes.
   *
   * `pruneBracket` only runs for brackets the sweep visited, and a retired
   * ladder is by definition not visited — so without this its results stay on
   * the document, its rating stays queryable through the `bracket_ratings`
   * wildcard index, and a character who ranked only in retired brackets never
   * reaches `brackets: {}` for `removeUnranked` to delete.
   */
  async removeRetiredBrackets(
    seasonId: number,
    region: Region,
    liveBrackets: readonly Bracket[],
  ): Promise<number> {
    // An empty list means the sweep failed for this region, not that every
    // bracket retired. Unsetting on that basis would strip the whole region.
    if (liveBrackets.length === 0) return 0;

    const live = new Set(liveBrackets);
    const stored = await this.storedBrackets(seasonId, region);
    const retired = stored.filter((bracket) => !live.has(bracket));

    if (retired.length === 0) return 0;

    const unset: Record<string, ''> = {};
    for (const bracket of retired) {
      unset[`brackets.${bracket}`] = '';
      unset[`ratings.${bracket}`] = '';
    }

    const cleared = await this.collection.updateMany(
      {
        seasonId,
        region,
        $or: retired.map((bracket) => ({ [`brackets.${bracket}`]: { $exists: true } })),
      },
      { $unset: unset },
    );

    if (cleared.modifiedCount > 0) {
      this.logger.log(
        `Cleared ${retired.length} retired bracket(s) from ${cleared.modifiedCount} ` +
          `characters in ${region}: ${retired.join(', ')}`,
      );
    }

    return cleared.modifiedCount;
  }

  /**
   * Every bracket key actually present on a region's documents. Read from
   * `ratings` rather than `brackets` because it is the smaller of the two
   * mirrored maps, and they always carry the same keys.
   */
  private async storedBrackets(seasonId: number, region: Region): Promise<Bracket[]> {
    const rows = await this.collection
      .aggregate<{ _id: string }>(
        [
          { $match: { seasonId, region } },
          { $project: { ratings: { $objectToArray: '$ratings' } } },
          { $unwind: '$ratings' },
          { $group: { _id: '$ratings.k' } },
        ],
        { allowDiskUse: true },
      )
      .toArray();

    return rows.map((row) => row._id);
  }

  /**
   * Deletes characters left ranking in nothing, and returns their ids. Runs
   * once per region at the end of a sweep rather than per bracket — with 85
   * brackets that is 85 collection scans saved.
   *
   * The ids are what lets the caller delete exactly those characters' rating
   * rows, instead of comparing every row in the region against every character
   * to find out which ones went.
   */
  async removeUnranked(seasonId: number, region: Region): Promise<number[]> {
    const unranked = await this.collection
      .find({ seasonId, region, brackets: {} }, { projection: { _id: 0, characterId: 1 } })
      .map((character) => character.characterId)
      .toArray();
    const removed: number[] = [];

    for (let offset = 0; offset < unranked.length; offset += BULK_CHUNK_SIZE) {
      const chunk = unranked.slice(offset, offset + BULK_CHUNK_SIZE);
      // Still filtered on the empty map: a character re-ranked since the read
      // above, by a single-character sync, must be kept.
      const result = await this.collection.deleteMany({
        seasonId,
        region,
        characterId: { $in: chunk },
        brackets: {},
      });

      if (result.deletedCount === chunk.length) {
        removed.push(...chunk);
        continue;
      }

      // Some survived. Only the ones really gone may be reported, because the
      // caller deletes rating rows on the strength of this list.
      const survivors = new Set(
        await this.collection.distinct('characterId', {
          seasonId,
          region,
          characterId: { $in: chunk },
        }),
      );
      removed.push(...chunk.filter((characterId) => !survivors.has(characterId)));
    }

    return removed;
  }
}
