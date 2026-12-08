import { Injectable } from '@nestjs/common';

import {
  ARCHIVE_SEASONS_COLLECTION,
  GEAR_COLLECTION,
  SEASON_STATE_COLLECTION,
} from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { SeasonAchievement } from '../rewards/season-achievement.entity.js';
import type { SeasonNames } from './gladiator-sets.js';
import type { GearDocument } from './gear.entity.js';

/** What a run needs of a stored set to work out its seasons again. */
export type StoredSet = Pick<GearDocument, 'id' | 'name' | 'description' | 'useText' | 'seasonIds'>;

/** Storage for `gear`, and the season achievements it is matched against. */
@Injectable()
export class GearRepository {
  constructor(private readonly mongo: MongoService) {}

  private get gear() {
    return this.mongo.collection<GearDocument>(GEAR_COLLECTION);
  }

  /** Every stored set, with what its seasons are read from. */
  sets(): Promise<StoredSet[]> {
    return this.gear
      .find(
        {},
        { projection: { _id: 0, id: 1, name: 1, description: 1, useText: 1, seasonIds: 1 } },
      )
      .toArray();
  }

  /** Stores new sets. One already stored is left as it is. Returns how many were new. */
  async insert(sets: readonly GearDocument[]): Promise<number> {
    if (sets.length === 0) return 0;

    const result = await this.gear.bulkWrite(
      sets.map((set) => ({
        updateOne: { filter: { id: set.id }, update: { $setOnInsert: set }, upsert: true },
      })),
      { ordered: false },
    );

    return result.upsertedCount;
  }

  /** Sets new seasons on stored sets. Returns how many changed. */
  async setSeasons(seasons: ReadonlyMap<number, number[]>): Promise<number> {
    if (seasons.size === 0) return 0;

    const result = await this.gear.bulkWrite(
      [...seasons].map(([id, seasonIds]) => ({
        updateOne: { filter: { id }, update: { $set: { seasonIds } } },
      })),
      { ordered: false },
    );

    return result.modifiedCount;
  }

  /**
   * Every season's achievement titles and names: finished seasons from
   * `archive_seasons` (live or shipped), the running one from `season_state`.
   * Every region holds the same season's, so they are merged.
   */
  async seasonNames(): Promise<SeasonNames[]> {
    const bySeason = new Map<number, { titles: Set<string>; names: Set<string> }>();
    const read = async (collection: string) => {
      const rows = await this.mongo
        .collection<{ seasonId: number; achievements?: SeasonAchievement[] }>(collection)
        .find(
          { achievements: { $exists: true } },
          {
            projection: {
              _id: 0,
              seasonId: 1,
              'achievements.title': 1,
              'achievements.name': 1,
            },
          },
        )
        .toArray();

      for (const row of rows) {
        const season = bySeason.get(row.seasonId) ?? { titles: new Set(), names: new Set() };
        for (const achievement of row.achievements ?? []) {
          if (achievement.title) season.titles.add(achievement.title);
          season.names.add(achievement.name);
        }
        bySeason.set(row.seasonId, season);
      }
    };

    await read(ARCHIVE_SEASONS_COLLECTION);
    await read(SEASON_STATE_COLLECTION);

    return [...bySeason].map(([seasonId, { titles, names }]) => ({
      seasonId,
      titles: [...titles],
      names: [...names],
    }));
  }
}
