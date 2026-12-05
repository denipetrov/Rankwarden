import { Module } from '@nestjs/common';

import { RaidModule } from '../raid/raid.module.js';
import { ForumApi } from './forum.api.js';
import { NewsRepository } from './news.repository.js';
import { NewsScheduler } from './news.scheduler.js';
import { NewsService } from './news.service.js';

/**
 * News, from the Blue Tracker of Blizzard's forums: the latest Blizzard posts,
 * kept in `forum_posts` for a client's news section. Only a listing is kept;
 * a post's body is fetched from the forum by whoever opens it.
 */
@Module({
  // For the raid jobs' state: the news gives way to them, and they are not on
  // the ingestion coordinator.
  imports: [RaidModule],
  providers: [ForumApi, NewsRepository, NewsService, NewsScheduler],
  exports: [NewsService],
})
export class NewsModule {}
