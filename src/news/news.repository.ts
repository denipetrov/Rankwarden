import { Injectable } from '@nestjs/common';

import { FORUM_POSTS_COLLECTION } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { ForumPostDocument } from './entities/forum-post.entity.js';

/**
 * Storage for `forum_posts`.
 *
 * Deliberately not a capped collection, though the size is capped: a capped
 * collection refuses any update that changes a document's size, and a topic
 * that gets renamed or replied to changes exactly the fields kept here. It
 * would also evict by insertion order rather than by post id. So posts are
 * upserted by id, and the job trims to its ceiling itself.
 */
@Injectable()
export class NewsRepository {
  constructor(private readonly mongo: MongoService) {}

  private get posts() {
    return this.mongo.collection<ForumPostDocument>(FORUM_POSTS_COLLECTION);
  }

  /** Writes posts by id. Returns how many were new or changed. */
  async upsertPosts(posts: readonly ForumPostDocument[]): Promise<number> {
    if (posts.length === 0) return 0;

    const result = await this.posts.bulkWrite(
      posts.map((post) => ({
        updateOne: { filter: { id: post.id }, update: { $set: post }, upsert: true },
      })),
      { ordered: false },
    );

    return result.upsertedCount + result.modifiedCount;
  }

  /**
   * Removes every post a complete read did not list: ones pushed past the
   * last page, and ones the forum took down. Returns how many were removed.
   */
  async removeUnlisted(listed: readonly number[]): Promise<number> {
    const result = await this.posts.deleteMany({ id: { $nin: [...listed] } });

    return result.deletedCount;
  }

  /**
   * Keeps only the newest `max` posts. For a read that stopped short, which
   * cannot tell a post the forum removed from one it never reached.
   */
  async trimTo(max: number): Promise<number> {
    const [oldestKept] = await this.posts
      .find({}, { projection: { _id: 0, id: 1 } })
      .sort({ id: -1 })
      .skip(max - 1)
      .limit(1)
      .toArray();

    if (!oldestKept) return 0;

    const result = await this.posts.deleteMany({ id: { $lt: oldestKept.id } });

    return result.deletedCount;
  }
}
