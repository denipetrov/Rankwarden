import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';

import { CommonModule } from './common/common.module.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { SchemaBootstrapModule } from './database/schema/schema.bootstrap.js';
import { HiddenModule } from './hidden/hidden.module.js';
import { AccountLinkModule } from './account-link/account-link.module.js';
import { BlizzardModule } from './blizzard/blizzard.module.js';
import { SeasonModule } from './season/season.module.js';
import { LeaderboardModule } from './leaderboard/leaderboard.module.js';
import { ProfileModule } from './profile/profile.module.js';
import { ArchiveModule } from './archive/archive.module.js';
import { MplusSeasonModule } from './mplus-season/mplus-season.module.js';
import { RaidModule } from './raid/raid.module.js';
import { NewsModule } from './news/news.module.js';
import { GearModule } from './gear/gear.module.js';
import { RaidRewardsModule } from './raid-rewards/raid-rewards.module.js';
import { MplusModule } from './mplus/mplus.module.js';
import { MplusArchiveModule } from './mplus-archive/mplus-archive.module.js';
import { RepresentationModule } from './representation/representation.module.js';
import { SyncModule } from './sync/sync.module.js';
import { LfgModule } from './lfg/lfg.module.js';
import { HealthModule } from './health/health.module.js';
import { AdminModule } from './admin/admin.module.js';

@Module({
  imports: [
    AppConfigModule,
    CommonModule,
    ScheduleModule.forRoot(),
    DatabaseModule,
    SchemaBootstrapModule,
    HiddenModule,
    AccountLinkModule,
    BlizzardModule,
    SeasonModule,
    LeaderboardModule,
    ProfileModule,
    RepresentationModule,
    ArchiveModule,
    MplusSeasonModule,
    MplusModule,
    MplusArchiveModule,
    RaidModule,
    NewsModule,
    GearModule,
    RaidRewardsModule,
    SyncModule,
    LfgModule,
    HealthModule,
    AdminModule,
  ],
})
export class AppModule {}
