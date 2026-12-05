import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';

import { FORUM_POSTS_COLLECTION } from '../src/database/collections.js';
import { MongoService } from '../src/database/mongo.service.js';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service.js';
import type { ForumPostDocument } from '../src/news/entities/forum-post.entity.js';
import type { NewsRefresh } from '../src/news/news.service.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { FakeForum } from './support/fake-forum.js';
import { holdActive } from './support/hold.js';
import { getJson, postJson } from './support/http.js';
import { World } from './support/world.js';

/** Three pages of twenty, so the collection keeps sixty. */
const PAGES = 3;
const KEPT = PAGES * 20;

/**
 * Forum news: the latest Blue Tracker posts in `forum_posts`, read from a feed
 * served over real HTTP so the real client is what pages through it.
 *
 * The cases run in order against one feed and one collection, each changing
 * the feed the way the forum does between two reads.
 */
describe('Forum news', () => {
  let harness: TestApp;
  let db: Db;
  const forum = FakeForum.seed(KEPT + 15);

  const posts = () => db.collection<ForumPostDocument>(FORUM_POSTS_COLLECTION);
  const storedIds = async () =>
    (await posts().find().sort({ id: -1 }).toArray()).map((post) => post.id);
  const range = (from: number, to: number) =>
    Array.from({ length: from - to + 1 }, (_, index) => from - index);
  const read = async () => {
    const response = await postJson<NewsRefresh>(harness.url(), '/admin/news');
    expect(response.status).toBe(201);

    return response.body;
  };

  beforeAll(async () => {
    const url = await forum.start();
    harness = await bootTestApp(World.seed({ regions: ['us'], players: 5 }), {
      NEWS_ENABLED: 'true',
      NEWS_FORUM_URL: url,
      NEWS_PAGES: String(PAGES),
      // Long enough for the case that holds a job open to release it.
      NEWS_WAIT_FOR_IDLE_MS: '60000',
    });
    db = harness.app.get(MongoService).db;
    await harness.settle();
    await harness.listen();
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await harness?.close();
    await forum.stop();
  });

  it('reads nothing at boot, before the other jobs have had a first pass', async () => {
    expect(forum.requests).toEqual([]);
    expect(await posts().countDocuments()).toBe(0);
  });

  it('waits for a higher-priority job to finish before its first read', async () => {
    // Below the raid rankings, so a Mythic+ archive tick in progress holds it.
    const release = holdActive(harness.app, 'mplusArchive');

    // The first sweep warms the coordinator up (enrichment and Mythic+ are off,
    // so their gates are already open), which is what lets the news run.
    expect(await harness.app.get(LeaderboardService).sweep()).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(forum.requests, 'nothing read while the archive runs').toEqual([]);

    await release();
    await harness.settle();
    expect(forum.requests).toHaveLength(PAGES);
  });

  it('keeps the newest posts, paging by the last id of each page', async () => {
    expect(await storedIds()).toEqual(range(50_000, 50_000 - KEPT + 1));
    expect(forum.requests.map((query) => query.get('before_post_id'))).toEqual([
      null,
      '49981',
      '49961',
    ]);
  });

  it('stores only the listed fields, in the collection naming', async () => {
    const stored = await posts().findOne({ id: 50_000 }, { projection: { _id: 0 } });
    const served = FakeForum.post(50_000);

    expect(stored).toEqual({
      id: served.id,
      topicId: served.topic_id,
      topicTitle: served.topic_title,
      topicSlug: served.topic_slug,
      url: served.url,
      postsCount: served.posts_count,
      name: served.name,
      categoryId: served.category_id,
      postType: served.post_type,
      createdAt: new Date(served.created_at),
    });
  });

  it('names an author with no display name by their username', async () => {
    // 49,994 is a multiple of seven: its author never set a name.
    expect(FakeForum.post(49_994).name).toBeNull();
    expect((await posts().findOne({ id: 49_994 }))?.name).toBe(FakeForum.post(49_994).username);
  });

  it('declares its indexes', async () => {
    const names = (await posts().indexes()).map((index) => index.name);

    expect(names).toEqual(expect.arrayContaining(['forum_post_id', 'forum_post_category']));
    expect((await posts().indexes()).find((index) => index.name === 'forum_post_id')?.unique).toBe(
      true,
    );
  });

  it('takes new posts and edits, and drops what fell off the end or was taken down', async () => {
    forum.posts.unshift(FakeForum.post(50_002), FakeForum.post(50_001));
    forum.posts = forum.posts.filter((post) => post.id !== 49_990);
    const renamed = forum.posts.find((post) => post.id === 49_999)!;
    renamed.topic_title = 'Renamed';
    renamed.posts_count += 4;

    const result = await read();

    // Two new, one renamed; the one taken down and the one pushed past the end gone.
    expect(result).toMatchObject({ pages: PAGES, posts: KEPT, written: 3, removed: 2 });
    expect(result).toMatchObject({ complete: true, error: null });
    expect(await storedIds()).toEqual(
      [50_002, 50_001, ...range(50_000, 49_942)].filter((id) => id !== 49_990),
    );
    expect(await posts().findOne({ id: 49_999 })).toMatchObject({
      topicTitle: 'Renamed',
      postsCount: renamed.posts_count,
    });
  });

  it('keeps what it read when a page fails, and only trims to the ceiling', async () => {
    forum.posts.unshift(FakeForum.post(50_003));
    const firstPage = forum.posts.slice(0, 20);
    forum.faults.set(String(Math.min(...firstPage.map((post) => post.id))), 403);
    const before = await storedIds();

    const result = await read();
    forum.faults.clear();

    expect(result).toMatchObject({ pages: 1, posts: 20, written: 1, removed: 1, complete: false });
    expect(result.error).toMatch(/page 2 of 3: .*403/);
    // The new post in, the oldest out; nothing it did not reach is taken as removed.
    expect(await storedIds()).toEqual([50_003, ...before.slice(0, KEPT - 1)]);
  });

  it('stops at the end of a feed shorter than its pages', async () => {
    forum.posts = forum.posts.slice(0, 15);
    const requestsBefore = forum.requests.length;

    const result = await read();

    expect(result).toMatchObject({ pages: 2, posts: 15, removed: KEPT - 15, complete: true });
    expect(forum.requests.length - requestsBefore).toBe(2);
    expect(await storedIds()).toEqual(forum.posts.map((post) => post.id));
  });

  it('reports the job and the forum on readiness', async () => {
    const ready = await getJson<{
      dependencies: Record<string, { status: string }>;
      jobs: { news: { running: boolean; lastRun: NewsRefresh | null } };
    }>(harness.url(), '/health/ready');

    expect(ready.body.dependencies.blizzardForum?.status).toBe('ok');
    expect(ready.body.jobs.news).toMatchObject({
      running: false,
      lastRun: { posts: 15, complete: true, finishedAt: expect.any(String) },
    });
  });
});
