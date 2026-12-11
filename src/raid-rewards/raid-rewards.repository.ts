import { Injectable } from '@nestjs/common';

import { RAIDS_COLLECTION } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { RaidDocument } from '../raid/entities/raid.entity.js';
import type { RaidRewards } from './raid-rewards.entity.js';

/** What reading a raid's rewards needs of it. */
export type RaidForRewards = Pick<RaidDocument, 'id' | 'slug' | 'name' | 'encounters' | 'ends'>;

/** `raids.rewards`: the one field this job writes on the catalogue's documents. */
@Injectable()
export class RaidRewardsRepository {
  constructor(private readonly mongo: MongoService) {}

  private get raids() {
    return this.mongo.collection<RaidDocument>(RAIDS_COLLECTION);
  }

  /**
   * The listed raids whose rewards are not settled: never read, or read
   * while the raid was still running or matched nothing in Blizzard's data.
   */
  due(): Promise<RaidForRewards[]> {
    return this.raids
      .find<RaidForRewards>(
        { unlistedAt: { $exists: false }, 'rewards.finalised': { $ne: true } },
        { projection: { _id: 0, id: 1, slug: 1, name: 1, encounters: 1, ends: 1 } },
      )
      .sort({ expansionId: 1, id: 1 })
      .toArray();
  }

  async record(raidId: number, rewards: RaidRewards): Promise<void> {
    await this.raids.updateOne({ id: raidId }, { $set: { rewards } });
  }
}
