import { Injectable } from '@nestjs/common';

import { MOUNTS_COLLECTION } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { MountDocument } from './mount.entity.js';
import type { StaticViciousMount } from './static-vicious-mounts.js';
import type { ViciousMountRef } from './vicious-mounts.js';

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
            $set: { ...mount, type: 'vicious' as const, source: 'static' as const },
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
