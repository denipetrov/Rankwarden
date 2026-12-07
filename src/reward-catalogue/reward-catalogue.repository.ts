import { Injectable } from '@nestjs/common';
import type { Collection, Document, Filter } from 'mongodb';

import {
  MPLUS_SEASON_REWARDS_COLLECTION,
  MPLUS_SEASONS_COLLECTION,
  PVP_SEASON_REWARDS_COLLECTION,
} from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { MplusSeasonDocument } from '../mplus-season/entities/mplus-season.entity.js';
import type {
  MplusSeasonRewardsDocument,
  PvpSeasonRewardsDocument,
} from './reward-catalogue.entity.js';
import type { MplusCatalogueSeason, PvpCatalogueSeason } from './reward-catalogue.schema.js';

/** Where a runtime build stands: still changing, over, or final. */
export interface RuntimeBuildState {
  endedSeenAt: Date | null;
  settledAt: Date | null;
}

/** A Mythic+ season as the Raider.io catalogue lists it, with its region end dates. */
export interface ListedMplusSeason {
  slug: string;
  ends: Date[];
}

/**
 * Storage for `pvp_season_rewards` and `mplus_season_rewards`.
 *
 * A season from the checked-in catalogue always wins: loading the file
 * overwrites whatever the service built for the same season at runtime, and a
 * runtime build never overwrites a catalogue season. The file is optional for
 * any season the service can see: a runtime build is complete on its own.
 */
@Injectable()
export class RewardCatalogueRepository {
  constructor(private readonly mongo: MongoService) {}

  private get pvp() {
    return this.mongo.collection<PvpSeasonRewardsDocument>(PVP_SEASON_REWARDS_COLLECTION);
  }

  private get mplus() {
    return this.mongo.collection<MplusSeasonRewardsDocument>(MPLUS_SEASON_REWARDS_COLLECTION);
  }

  /** Writes the catalogue's PvP seasons. Returns how many were new or changed. */
  loadPvp(seasons: readonly PvpCatalogueSeason[], at: Date): Promise<number> {
    return load(this.pvp, seasons, (season) => ({ seasonId: season.seasonId }), at);
  }

  /** Writes the catalogue's Mythic+ seasons. Returns how many were new or changed. */
  loadMplus(seasons: readonly MplusCatalogueSeason[], at: Date): Promise<number> {
    return load(this.mplus, seasons, (season) => ({ slug: season.slug }), at);
  }

  /**
   * Stores a season built at runtime, unless the catalogue has it. Returns
   * false when it was not stored for that reason.
   */
  savePvpBuild(season: PvpCatalogueSeason, state: RuntimeBuildState, at: Date): Promise<boolean> {
    return saveBuild(this.pvp, { seasonId: season.seasonId }, { ...season, ...state }, at);
  }

  saveMplusBuild(
    season: MplusCatalogueSeason,
    state: RuntimeBuildState,
    at: Date,
  ): Promise<boolean> {
    return saveBuild(this.mplus, { slug: season.slug }, { ...season, ...state }, at);
  }

  /** Every PvP season built at runtime, with where its build stands. */
  async pvpRuntimeStates(): Promise<Map<number, RuntimeBuildState>> {
    const documents = await this.pvp
      .find(
        { source: 'runtime' },
        { projection: { _id: 0, seasonId: 1, endedSeenAt: 1, settledAt: 1 } },
      )
      .toArray();

    return new Map(documents.map((document) => [document.seasonId, stateOf(document)]));
  }

  /** Every Mythic+ season built at runtime, with where its build stands. */
  async mplusRuntimeStates(): Promise<Map<string, RuntimeBuildState>> {
    const documents = await this.mplus
      .find(
        { source: 'runtime' },
        { projection: { _id: 0, slug: 1, endedSeenAt: 1, settledAt: 1 } },
      )
      .toArray();

    return new Map(documents.map((document) => [document.slug, stateOf(document)]));
  }

  /** The Mythic+ seasons Raider.io lists, so a season that opened and closed unseen is still found. */
  async listedMplusSeasons(): Promise<ListedMplusSeason[]> {
    const documents = await this.mongo
      .collection<MplusSeasonDocument>(MPLUS_SEASONS_COLLECTION)
      .find({ unlistedAt: { $exists: false } }, { projection: { _id: 0, slug: 1, ends: 1 } })
      .toArray();

    return documents.map((document) => ({
      slug: document.slug,
      ends: Object.values(document.ends ?? {}),
    }));
  }
}

function stateOf(document: {
  endedSeenAt?: Date | null;
  settledAt?: Date | null;
}): RuntimeBuildState {
  return { endedSeenAt: document.endedSeenAt ?? null, settledAt: document.settledAt ?? null };
}

/**
 * Upserts each season as the catalogue has it, leaving a season whose stored
 * content already matches untouched — so `updatedAt` says when a season last
 * changed, not when the service last started.
 */
async function load<T extends { source: string; updatedAt: Date }, S extends object>(
  collection: Collection<T>,
  seasons: readonly S[],
  key: (season: S) => Filter<T>,
  at: Date,
): Promise<number> {
  if (seasons.length === 0) return 0;

  const stored = await collection
    .find({ $or: seasons.map(key) } as Filter<T>, { projection: { _id: 0, updatedAt: 0 } })
    .toArray();
  const same = new Set(stored.map((document) => comparable(document)));
  const changed = seasons.filter(
    (season) => !same.has(comparable({ ...season, source: 'catalogue' })),
  );
  if (changed.length === 0) return 0;

  await collection.bulkWrite(
    changed.map((season) => ({
      replaceOne: {
        filter: key(season),
        replacement: { ...season, source: 'catalogue', updatedAt: at } as unknown as T,
        upsert: true,
      },
    })),
    { ordered: false },
  );

  return changed.length;
}

async function saveBuild<T extends Document>(
  collection: Collection<T>,
  filter: Filter<T>,
  season: object,
  at: Date,
): Promise<boolean> {
  const result = await collection
    .replaceOne(
      { ...filter, source: { $ne: 'catalogue' } } as Filter<T>,
      { ...season, source: 'runtime', updatedAt: at } as unknown as T,
      { upsert: true },
    )
    .catch((error: unknown) => {
      // The unique key, hit by the upsert because a catalogue season holds it.
      if ((error as { code?: number }).code === 11000) return null;
      throw error;
    });

  return result !== null;
}

/** A document's content as a stable string: keys sorted, `_id` and `updatedAt` left out. */
function comparable(value: unknown): string {
  return JSON.stringify(value, (key, entry: unknown) => {
    if (key === '_id' || key === 'updatedAt') return undefined;
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      return Object.fromEntries(
        Object.entries(entry as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return entry;
  });
}
