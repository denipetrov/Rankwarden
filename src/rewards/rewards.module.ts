import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { SeasonAchievementsService } from './season-achievements.service.js';
import { SeasonRewardsService } from './season-rewards.service.js';

/**
 * Season titles and their rating cutoffs, and the titles and mounts each
 * season's achievements award, for the archive and the live season alike. One
 * provider each, so what they cache is shared by both.
 */
@Module({
  imports: [BlizzardModule],
  providers: [SeasonRewardsService, SeasonAchievementsService],
  exports: [SeasonRewardsService, SeasonAchievementsService],
})
export class RewardsModule {}
