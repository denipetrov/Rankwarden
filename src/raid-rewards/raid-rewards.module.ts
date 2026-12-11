import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { RewardsModule } from '../rewards/rewards.module.js';
import { RaidRewardsRepository } from './raid-rewards.repository.js';
import { RaidRewardsScheduler } from './raid-rewards.scheduler.js';
import { RaidRewardsService } from './raid-rewards.service.js';

/** `raids.rewards`: each raid's titles, achievement rewards, feats and boss mounts, from Blizzard. */
@Module({
  imports: [BlizzardModule, RewardsModule],
  providers: [RaidRewardsRepository, RaidRewardsService, RaidRewardsScheduler],
  exports: [RaidRewardsService],
})
export class RaidRewardsModule {}
