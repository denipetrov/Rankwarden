import { Injectable } from '@nestjs/common';
import { type AnyBulkWriteOperation, MongoBulkWriteError } from 'mongodb';

import type { Bracket, Region } from '../blizzard/blizzard.constants.js';
import { MongoService } from '../database/mongo.service.js';
import type { SeasonAchievement } from '../rewards/season-achievement.entity.js';
import {
  type ArchiveBracketDocument,
  type ArchiveEntryDocument,
  type ArchiveSeasonDocument,
  type ArchiveSeasonReward,
} from './entities/archive.entity.js';
import {
  ARCHIVE_BRACKETS_COLLECTION,
  ARCHIVE_ENTRIES_COLLECTION,
  ARCHIVE_SEASONS_COLLECTION,
} from '../database/collections.js';

const BULK_CHUNK_SIZE = 1_000;
const DUPLICATE_KEY = 11000;

@Injectable()
export class ArchiveRepository {
  constructor(private readonly mongo: MongoService) {}

  private get entries() {
    return this.mongo.collection<ArchiveEntryDocument>(ARCHIVE_ENTRIES_COLLECTION);
  }

  private get seasons() {
    return this.mongo.collection<ArchiveSeasonDocument>(ARCHIVE_SEASONS_COLLECTION);
  }

  private get brackets() {
    return this.mongo.collection<ArchiveBracketDocument>(ARCHIVE_BRACKETS_COLLECTION);
  }

  /**
   * The season/region pairs with a marker, in one read, as two sets:
   *
   * - `settled`: those that need no further work — archived in full, or known
   *   to be unfetchable. Both are skipped, for different reasons.
   * - `marked`: every pair with a marker at all, whatever it says. The
   *   recovery probe is for seasons with no marker. A marker that names
   *   outstanding brackets is an explicit record of what failed, and
   *   re-deriving completeness from the data would overrule it — so the two
   *   paths are kept apart by asking this first.
   */
  async seasonMarkers(): Promise<{ settled: Set<string>; marked: Set<string> }> {
    const markers = await this.seasons
      .find(
        {},
        { projection: { _id: 0, seasonId: 1, region: 1, failedBrackets: 1, unarchivable: 1 } },
      )
      .toArray();

    const settled = new Set<string>();
    const marked = new Set<string>();
    for (const marker of markers) {
      const key = `${marker.seasonId}:${marker.region}`;
      marked.add(key);
      if (marker.failedBrackets?.length === 0 || marker.unarchivable === true) settled.add(key);
    }

    return { settled, marked };
  }

  /**
   * Records that one bracket was fetched, whatever it contained.
   *
   * Written per bracket rather than once per season, so a crash mid-archive
   * leaves an accurate partial record instead of nothing.
   */
  async recordBracketFetch(record: ArchiveBracketDocument): Promise<void> {
    const { seasonId, region, bracket, ...rest } = record;

    await this.brackets.updateOne(
      { seasonId, region, bracket },
      { $set: rest, $setOnInsert: { seasonId, region, bracket } },
      { upsert: true },
    );
  }

  /** Brackets known to have been fetched for a season, empty ones included. */
  async fetchedBrackets(seasonId: number, region: Region): Promise<Bracket[]> {
    return this.brackets.distinct('bracket', { seasonId, region });
  }

  /**
   * What is actually stored for a season, brackets named rather than counted.
   *
   * Only the rows. Completeness is judged from `fetchedBrackets` instead,
   * because a ladder nobody qualified for stores nothing and would otherwise be
   * indistinguishable from one that was never fetched.
   */
  async summariseStored(
    seasonId: number,
    region: Region,
  ): Promise<{ brackets: Bracket[]; entries: number }> {
    const [brackets, entries] = await Promise.all([
      this.entries.distinct('bracket', { seasonId, region }),
      this.entries.countDocuments({ seasonId, region }),
    ]);

    return { brackets, entries };
  }

  /**
   * Marks a season the API will never serve, so it stops holding up everything
   * behind it in the backlog. Seasons below 22 return 404 permanently.
   */
  async markUnarchivable(seasonId: number, region: Region, reason: string): Promise<void> {
    await this.seasons.updateOne(
      { seasonId, region },
      {
        $set: { unarchivable: true, lastError: reason, archivedAt: new Date() },
        $setOnInsert: {
          seasonId,
          region,
          startsAt: null,
          endsAt: null,
          brackets: 0,
          entries: 0,
          failedBrackets: [],
        },
      },
      { upsert: true },
    );
  }

  async insertEntries(entries: readonly ArchiveEntryDocument[]): Promise<number> {
    let written = 0;

    for (let offset = 0; offset < entries.length; offset += BULK_CHUNK_SIZE) {
      const chunk = entries.slice(offset, offset + BULK_CHUNK_SIZE);
      const operations = chunk.map<AnyBulkWriteOperation<ArchiveEntryDocument>>((entry) => ({
        updateOne: {
          filter: {
            seasonId: entry.seasonId,
            region: entry.region,
            bracket: entry.bracket,
            characterId: entry.characterId,
          },
          update: { $set: entry },
          upsert: true,
        },
      }));

      const result = await this.entries.bulkWrite(operations, { ordered: false });
      written += result.upsertedCount + result.modifiedCount;
    }

    return written;
  }

  async recordSeason(season: ArchiveSeasonDocument): Promise<void> {
    const { seasonId, region, ...rest } = season;

    await this.seasons.updateOne(
      { seasonId, region },
      { $set: rest, $setOnInsert: { seasonId, region } },
      { upsert: true },
    );
  }

  countEntries(seasonId: number, region: Region): Promise<number> {
    return this.entries.countDocuments({ seasonId, region });
  }

  /**
   * Archived seasons still without their rewards, newest first.
   *
   * Only seasons whose standings are archived in full. One Blizzard will not
   * serve is not in the archive at all, and one still missing brackets gets
   * its rewards once those land — asking for either would spend a request on a
   * season with nothing to attach the cutoffs to. A season whose rewards were
   * refused outright is not asked again. A season whose rewards were read
   * before achievements were kept is read once more, for its achievements.
   */
  async seasonsAwaitingRewards(
    regions: readonly Region[],
  ): Promise<{ seasonId: number; region: Region }[]> {
    return this.seasons
      .find(
        {
          region: { $in: [...regions] },
          failedBrackets: { $size: 0 },
          unarchivable: { $ne: true },
          rewardsFailed: { $exists: false },
          $or: [{ rewardsFetchedAt: { $exists: false } }, { achievements: { $exists: false } }],
        },
        { projection: { _id: 0, seasonId: 1, region: 1 } },
      )
      .sort({ seasonId: -1, region: 1 })
      .toArray();
  }

  /** Attaches fetched rewards to a season's marker. Never creates one. */
  async recordRewards(
    seasonId: number,
    region: Region,
    rewards: readonly ArchiveSeasonReward[],
    achievements: readonly SeasonAchievement[],
    fetchedAt: Date,
  ): Promise<void> {
    await this.seasons.updateOne(
      { seasonId, region },
      {
        $set: {
          rewards: [...rewards],
          achievements: [...achievements],
          achievementsSource: 'live',
          rewardsFetchedAt: fetchedAt,
        },
      },
    );
  }

  /**
   * Writes the achievements of seasons Blizzard does not cover, in every given
   * region, marked `static`. A season with no marker yet gets one that says
   * Blizzard will never serve it — which is true of every such season. A season
   * whose achievements Blizzard did serve is left alone. Returns how many
   * documents changed.
   */
  async recordStaticAchievements(
    seasons: readonly { seasonId: number; achievements: readonly SeasonAchievement[] }[],
    regions: readonly Region[],
  ): Promise<number> {
    const operations = seasons.flatMap((season) =>
      regions.map<AnyBulkWriteOperation<ArchiveSeasonDocument>>((region) => ({
        updateOne: {
          filter: {
            seasonId: season.seasonId,
            region,
            achievementsSource: { $ne: 'live' },
          },
          update: {
            $set: { achievements: [...season.achievements], achievementsSource: 'static' },
            $setOnInsert: {
              startsAt: null,
              endsAt: null,
              brackets: 0,
              entries: 0,
              failedBrackets: [],
              archivedAt: new Date(),
              unarchivable: true,
              lastError: 'Blizzard does not serve this season',
            },
          },
          upsert: true,
        },
      })),
    );
    if (operations.length === 0) return 0;

    try {
      const result = await this.seasons.bulkWrite(operations, { ordered: false });

      return result.upsertedCount + result.modifiedCount;
    } catch (error) {
      // A season Blizzard did serve fails the filter, so its upsert collides
      // with the marker it has: that is the "left alone" case, not a failure.
      if (!(error instanceof MongoBulkWriteError)) throw error;
      const errors = Array.isArray(error.writeErrors) ? error.writeErrors : [error.writeErrors];
      if (errors.some((writeError) => writeError.code !== DUPLICATE_KEY)) throw error;

      return error.result.upsertedCount + error.result.modifiedCount;
    }
  }

  /** Records that Blizzard refused a season's rewards, so it is not asked again. */
  async recordRewardsFailure(
    seasonId: number,
    region: Region,
    failure: { statusCode: number; reason: string; at: Date },
  ): Promise<void> {
    await this.seasons.updateOne({ seasonId, region }, { $set: { rewardsFailed: failure } });
  }
}
