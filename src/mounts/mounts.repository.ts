import { Injectable } from '@nestjs/common';

import { MOUNTS_COLLECTION } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { MountDocument } from './mount.entity.js';
import type { StaticViciousMount } from './static-vicious-mounts.js';
import type { MountItem, ViciousMountRef } from './vicious-mounts.js';

/** Storage for `mounts`. */
@Injectable()
export class MountsRepository {
  constructor(private readonly mongo: MongoService) {}

  private get mounts() {
    return this.mongo.collection<MountDocument>(MOUNTS_COLLECTION);
  }

  /**
   * Writes the shipped mounts, overwriting what an earlier start wrote for the
   * same ids, so a correction to the file reaches the database. Returns how
   * many documents were new or changed.
   */
  async recordStatic(mounts: readonly StaticViciousMount[], now = new Date()): Promise<number> {
    if (mounts.length === 0) return 0;

    const result = await this.mounts.bulkWrite(
      mounts.map((mount) => ({
        updateOne: {
          filter: { id: mount.id },
          update: {
            $set: {
              ...mount,
              itemCandidateIds: [],
              type: 'vicious' as const,
              source: 'static' as const,
            },
            $setOnInsert: { addedAt: now },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );

    return result.upsertedCount + result.modifiedCount;
  }

  /** Every stored Vicious mount, by id, side and season. */
  vicious(): Promise<ViciousMountRef[]> {
    return this.mounts
      .find({ type: 'vicious' }, { projection: { _id: 0, id: 1, faction: 1, seasonId: 1 } })
      .toArray();
  }

  /** The item ids stored against mounts: an item taken is no other mount's. */
  async itemIds(): Promise<Set<number>> {
    const ids = await this.mounts.distinct('itemId', { itemId: { $ne: null } });

    return new Set(ids.filter((id): id is number => typeof id === 'number'));
  }

  /** Mounts stored at runtime before `itemId` existed: their item is looked up once. */
  withoutItemId(): Promise<Pick<MountDocument, 'id' | 'name' | 'faction'>[]> {
    return this.mounts
      .find(
        { type: 'vicious', itemId: { $exists: false } },
        { projection: { _id: 0, id: 1, name: 1, faction: 1 } },
      )
      .toArray();
  }

  async setItem(id: number, item: MountItem): Promise<void> {
    await this.mounts.updateOne({ id }, { $set: item });
  }

  /**
   * Stores mounts placed at runtime. A mount already stored is left as it is:
   * a season, once given, is not taken back by a later run.
   */
  async recordLive(mounts: readonly Omit<MountDocument, 'source' | 'type'>[]): Promise<number> {
    if (mounts.length === 0) return 0;

    const result = await this.mounts.bulkWrite(
      mounts.map((mount) => ({
        updateOne: {
          filter: { id: mount.id },
          update: { $setOnInsert: { ...mount, type: 'vicious' as const, source: 'live' as const } },
          upsert: true,
        },
      })),
      { ordered: false },
    );

    return result.upsertedCount;
  }
}
