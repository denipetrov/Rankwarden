import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { toForumPostDocument, type ForumPostDocument } from './entities/forum-post.entity.js';
import { ForumApi } from './forum.api.js';
import { NewsRepository } from './news.repository.js';

/** Posts the forum serves per page of the feed. */
export const FORUM_PAGE_SIZE = 20;

export interface NewsRefresh {
  /** Pages that came back, the empty one past the end of the feed included. */
  pages: number;
  posts: number;
  /** Posts new since the last read, or changed since — renamed, replied to. */
  written: number;
  removed: number;
  /** Whether every page was read, or the feed ended first. */
  complete: boolean;
  /** Why the read stopped short, when it did. */
  error: string | null;
}

/** What the health endpoint reports of the job, from memory. */
export interface NewsStatus {
  running: boolean;
  lastRun: (NewsRefresh & { finishedAt: string }) | null;
}

/**
 * Keeps `forum_posts` to the latest posts of the Blue Tracker: reads
 * `NEWS_PAGES` pages of the feed, newest first, writes them, and drops
 * whatever fell off the end.
 *
 * The feed pages with a cursor, not a page number: each page is the twenty
 * posts before the last one of the page before. So a page that fails ends the
 * read there — there is no cursor to carry on from — and what was read is kept.
 */
@Injectable()
export class NewsService {
  private readonly logger = new RunLogger(NewsService.name);
  private readonly pages: number;
  private readonly delayMs: number;
  private inFlight: Promise<NewsRefresh> | null = null;
  private last: NewsStatus['lastRun'] = null;

  constructor(
    config: ConfigService<Env, true>,
    private readonly api: ForumApi,
    private readonly repository: NewsRepository,
  ) {
    this.pages = config.get('NEWS_PAGES', { infer: true });
    this.delayMs = config.get('NEWS_REQUEST_DELAY_MS', { infer: true });
  }

  /** The most posts kept: as many as the pages read hold. */
  get maxPosts(): number {
    return this.pages * FORUM_PAGE_SIZE;
  }

  get lastStatus(): NewsStatus {
    return { running: this.inFlight !== null, lastRun: this.last };
  }

  /** Reads the feed now. A second call while one runs joins it. */
  refresh(): Promise<NewsRefresh> {
    this.inFlight ??= this.read().finally(() => {
      this.inFlight = null;
    });

    return this.inFlight;
  }

  private async read(): Promise<NewsRefresh> {
    const posts = new Map<number, ForumPostDocument>();
    let cursor: number | null = null;
    let pages = 0;
    let ended = false;
    let error: string | null = null;

    for (let page = 0; page < this.pages; page += 1) {
      if (page > 0 && this.delayMs > 0) await sleep(this.delayMs);

      try {
        const batch = await this.api.page(cursor);
        pages += 1;

        if (batch.length === 0) {
          ended = true;
          break;
        }

        for (const post of batch) posts.set(post.id, toForumPostDocument(post));

        const next = Math.min(...batch.map((post) => post.id));
        // A cursor that does not move would read the same page until the run's
        // page count ran out.
        if (cursor !== null && next >= cursor) {
          ended = true;
          break;
        }
        cursor = next;
      } catch (caught) {
        error = `page ${page + 1} of ${this.pages}: ${describeError(caught)}`;
        break;
      }
    }

    // Newest first, and no more than the ceiling: a post published between two
    // page reads moves the feed under the cursor, so a run can see one extra.
    const kept = [...posts.values()].sort((a, b) => b.id - a.id).slice(0, this.maxPosts);
    const complete = error === null;
    const written = await this.repository.upsertPosts(kept);
    // A complete read lists everything that should stay, so a post the forum
    // took down goes too. A partial one only knows the newest it reached.
    const removed = complete
      ? await this.repository.removeUnlisted(kept.map((post) => post.id))
      : await this.repository.trimTo(this.maxPosts);

    const result: NewsRefresh = { pages, posts: kept.length, written, removed, complete, error };
    this.last = { ...result, finishedAt: new Date().toISOString() };

    const summary =
      `Forum news: ${kept.length} post(s) over ${pages} page(s), ` +
      `${written} new or changed, ${removed} removed`;

    if (error) this.logger.warn(`${summary}; stopped early at ${error}`);
    else this.logger.log(ended ? `${summary}; the feed ended` : summary);

    return result;
  }
}
