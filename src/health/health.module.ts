import { Module } from '@nestjs/common';

import { LeaderboardModule } from '../leaderboard/leaderboard.module.js';
import { MplusModule } from '../mplus/mplus.module.js';
import { MplusArchiveModule } from '../mplus-archive/mplus-archive.module.js';
import { MplusSeasonModule } from '../mplus-season/mplus-season.module.js';
import { NewsModule } from '../news/news.module.js';
import { RewardCatalogueModule } from '../reward-catalogue/reward-catalogue.module.js';
import { RaidModule } from '../raid/raid.module.js';
import { SeasonModule } from '../season/season.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [
    SeasonModule,
    LeaderboardModule,
    MplusModule,
    MplusSeasonModule,
    MplusArchiveModule,
    RaidModule,
    NewsModule,
    RewardCatalogueModule,
  ],
  controllers: [HealthController],
})
export class HealthModule {}
