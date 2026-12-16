import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { RewardsModule } from '../rewards/rewards.module.js';
import { SeasonModule } from '../season/season.module.js';
import { ArchiveRepository } from './archive.repository.js';
import { ArchiveScheduler } from './archive.scheduler.js';
import { ArchiveService } from './archive.service.js';
import { LegacyAchievementsSeeder } from './legacy-achievements.seeder.js';

@Module({
  imports: [BlizzardModule, SeasonModule, RewardsModule],
  providers: [ArchiveRepository, ArchiveService, ArchiveScheduler, LegacyAchievementsSeeder],
  exports: [ArchiveService],
})
export class ArchiveModule {}
