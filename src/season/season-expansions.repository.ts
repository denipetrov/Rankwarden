import { Injectable } from '@nestjs/common';
import type { AnyBulkWriteOperation, Document } from 'mongodb';

import {
  ARCHIVE_SEASONS_COLLECTION,
  MPLUS_SEASONS_COLLECTION,
  SEASON_STATE_COLLECTION,
} from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import { LEGACY_PVP_SEASONS } from '../rewards/legacy-pvp-seasons.js';
import { seasonLabelOf } from '../rewards/season-achievements.js';
import { labelOfSeasonName, type SeasonForExpansion } from './season-expansions.js';

/** The PvP season documents that carry `expansionId`: the finished seasons' and the running one's. */
const SEASON_COLLECTIONS = [ARCHIVE_SEASONS_COLLECTION, SEASON_STATE_COLLECTION] as const;

interface StoredSeason {
  seasonId: number;
  name?: string | null;
  achievements?: { name: string }[];
}

/** What `SeasonExpansionsService` reads and writes. */
@Injectable()
export class SeasonExpansionsRepository {
  constructor(private readonly mongo: MongoService) {}

  /**
   * Every PvP season stored, finished or running, with its label: the shipped
   * one for seasons 1–26, else the one its achievements carry, else the one in
   * Blizzard's season name ("Player vs. Player (Midnight Season 2)").
   */
  async seasons(): Promise<SeasonForExpansion[]> {
    const names = new Map<number, { achievements: string[]; season: string | null }>();
    for (const collection of SEASON_COLLECTIONS) {
      const rows = await this.mongo
        .collection<StoredSeason>(collection)
        .find({}, { projection: { _id: 0, seasonId: 1, name: 1, 'achievements.name': 1 } })
        .toArray();
      for (const row of rows) {
        const entry = names.get(row.seasonId) ?? { achievements: [], season: null };
        entry.achievements.push(...(row.achievements ?? []).map(({ name }) => name));
        entry.season ??= labelOfSeasonName(row.name);
        names.set(row.seasonId, entry);
      }
    }

    const shipped = new Map(LEGACY_PVP_SEASONS.map(({ seasonId, label }) => [seasonId, label]));
    return [...names].map(([seasonId, { achievements, season }]) => ({
      seasonId,
      label: shipped.get(seasonId) ?? seasonLabelOf(achievements) ?? season,
    }));
  }

  /**
   * The expansions known outright, by season: the shipped seasons' own, and
   * Raider.io's for each PvP season a Mythic+ season was matched to. The
   * shipped ones win.
   */
  async knownExpansions(): Promise<Map<number, number>> {
    const known = new Map<number, number>();
    const linked = await this.mongo
      .collection<{ expansionId: number; rewards?: { pvpSeasonId?: number | null } }>(
        MPLUS_SEASONS_COLLECTION,
      )
      .find(
        { 'rewards.pvpSeasonId': { $type: 'number' } },
        { projection: { _id: 0, expansionId: 1, 'rewards.pvpSeasonId': 1 } },
      )
      .toArray();
    for (const { expansionId, rewards } of linked) {
      if (rewards?.pvpSeasonId != null) known.set(rewards.pvpSeasonId, expansionId);
    }
    for (const { seasonId, expansionId } of LEGACY_PVP_SEASONS) known.set(seasonId, expansionId);

    return known;
  }

  /** Writes each season's expansion where it differs, in every region. Returns how many documents changed. */
  async record(expansions: ReadonlyMap<number, number | null>): Promise<number> {
    if (expansions.size === 0) return 0;

    let changed = 0;
    for (const collection of SEASON_COLLECTIONS) {
      const operations: AnyBulkWriteOperation<Document>[] = [...expansions].map(
        ([seasonId, expansionId]) => ({
          updateMany: {
            filter: { seasonId, expansionId: { $ne: expansionId } },
            update: { $set: { expansionId } },
          },
        }),
      );
      const result = await this.mongo
        .collection(collection)
        .bulkWrite(operations, { ordered: false });
      changed += result.modifiedCount;
    }

    return changed;
  }
}
