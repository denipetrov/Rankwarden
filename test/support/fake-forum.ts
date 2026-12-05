import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeForumPost {
  id: number;
  topic_id: number;
  topic_title: string;
  topic_slug: string;
  url: string;
  posts_count: number;
  name: string | null;
  username: string;
  category_id: number;
  post_type: number;
  /** Fields the job must not keep, as the real feed carries. */
  excerpt: string;
  created_at: string;
}

/**
 * The forums' Blue Tracker feed, served over real HTTP so the real client is
 * what reads it: twenty posts a page, newest first, paged by `before_post_id`,
 * and `page` ignored, as the real feed does.
 */
export class FakeForum {
  /** Newest first. */
  posts: FakeForumPost[] = [];
  /** Every request's query string, in order. */
  readonly requests: URLSearchParams[] = [];
  /** A status to answer instead of a page, keyed by the `before_post_id` asked for ('' for the first page). */
  readonly faults = new Map<string, number>();
  private server: Server | null = null;

  /** `count` posts with ids counting down from `newestId`. */
  static seed(count: number, newestId = 50_000): FakeForum {
    const forum = new FakeForum();
    forum.posts = Array.from({ length: count }, (_, index) => FakeForum.post(newestId - index));

    return forum;
  }

  static post(id: number): FakeForumPost {
    const topicId = 9_000 + Math.floor(id / 3);

    return {
      id,
      topic_id: topicId,
      topic_title: `Topic ${topicId}`,
      topic_slug: `topic-${topicId}`,
      url: `/t/topic-${topicId}/${topicId}/${(id % 3) + 1}`,
      posts_count: (id % 3) + 1,
      // Every seventh author never set a display name.
      name: id % 7 === 0 ? null : `Blue ${id % 5}`,
      username: `blue${id % 5}`,
      category_id: 100 + (id % 4),
      post_type: 1,
      excerpt: `Post ${id}`,
      created_at: new Date(1_700_000_000_000 + id * 1000).toISOString(),
    };
  }

  async start(): Promise<string> {
    this.server = createServer((request, response) => {
      const query = new URL(request.url ?? '/', 'http://localhost').searchParams;
      this.requests.push(query);

      const before = query.get('before_post_id') ?? '';
      const fault = this.faults.get(before);
      if (fault) {
        response.writeHead(fault, { 'content-type': 'application/json' });
        response.end('{"errors":["refused"]}');
        return;
      }

      const cursor = before === '' ? Number.POSITIVE_INFINITY : Number(before);
      const page = this.posts.filter((post) => post.id < cursor).slice(0, 20);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ posts: page }));
    });

    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;

    return `http://127.0.0.1:${port}/groups/blizzard-tracker/posts.json`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
  }
}
