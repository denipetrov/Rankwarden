import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import got, { HTTPError, type Got } from 'got';
import { DependencyHealth } from '@denipetrov/spirit-link/health';

import { UpstreamProvider } from '../common/health/upstream-provider.js';
import type { Env } from '../config/env.schema.js';
import { forumPostsPageSchema, type ForumPost } from './schemas/forum-posts.schema.js';

/** Health is kept per region; the forum is one feed, so it has one. */
const FORUM_REGION = 'global';

/** A non-2xx answer from the forum, with the status preserved. */
export class ForumApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly url: string,
    options?: { cause?: unknown },
  ) {
    super(`Forum ${statusCode} for ${url}`, options);
    this.name = 'ForumApiError';
  }
}

/**
 * Reads the Blue Tracker feed from Blizzard's forums.
 *
 * A public Discourse endpoint: no key, no token, and no quota of ours to
 * charge, so it shares nothing with the Blizzard or Raider.io clients. The
 * forum rate-limits anonymous clients by address, which the job's pause
 * between pages respects; a 429 that still happens is retried after the
 * `Retry-After` it carries.
 */
@Injectable()
export class ForumApi {
  private readonly logger = new Logger(ForumApi.name);
  private readonly client: Got;
  private readonly url: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly health: DependencyHealth<UpstreamProvider>,
  ) {
    this.url = config.get('NEWS_FORUM_URL', { infer: true });
    const timeoutMs = config.get('NEWS_REQUEST_TIMEOUT_MS', { infer: true });

    this.client = got.extend({
      timeout: { request: timeoutMs },
      retry: {
        limit: 2,
        methods: ['GET'],
        statusCodes: [408, 429, 500, 502, 503, 504],
        maxRetryAfter: timeoutMs,
      },
      headers: { accept: 'application/json', 'user-agent': 'Rankwarden' },
      hooks: {
        beforeRetry: [
          (error, retryCount) => {
            this.logger.warn(`Retry ${retryCount} for ${this.url}: ${error.message}`);
          },
        ],
      },
    });
  }

  /**
   * One page of the feed, newest first: the twenty posts before
   * `beforePostId`, or the latest twenty without one. An empty list is the
   * end of the feed.
   */
  async page(beforePostId: number | null = null): Promise<ForumPost[]> {
    const startedAt = Date.now();

    try {
      const payload = await this.client
        .get(this.url, {
          searchParams: beforePostId === null ? {} : { before_post_id: beforePostId },
        })
        .json<unknown>();
      const { posts } = forumPostsPageSchema.parse(payload);

      this.health.recordSuccess(
        UpstreamProvider.BlizzardForum,
        FORUM_REGION,
        Date.now() - startedAt,
      );

      return posts;
    } catch (error) {
      if (error instanceof HTTPError) {
        const status = error.response.statusCode;
        this.health.recordFailure(
          UpstreamProvider.BlizzardForum,
          FORUM_REGION,
          `HTTP ${status} for ${this.url}`,
          status,
        );

        throw new ForumApiError(status, this.url, { cause: error });
      }

      const reason = error instanceof Error ? error.message : String(error);
      this.health.recordFailure(UpstreamProvider.BlizzardForum, FORUM_REGION, reason);

      throw error;
    }
  }
}
