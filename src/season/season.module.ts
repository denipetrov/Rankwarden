import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { MountsModule } from '../mounts/mounts.module.js';
import { RewardsModule } from '../rewards/rewards.module.js';
import { SeasonEvents } from './season-events.service.js';
import { SeasonExpansionsRepository } from './season-expansions.repository.js';
import { SeasonExpansionsService } from './season-expansions.service.js';
import { SeasonRewardsScheduler } from './season-rewards.scheduler.js';
import { SeasonScheduler } from './season.scheduler.js';
import { SeasonService } from './season.service.js';
import { SeasonStateRepository } from './season-state.repository.js';
import { SeasonTransitionScheduler } from './season-transition.scheduler.js';
import { SeasonTransitionService } from './season-transition.service.js';

@Module({
  imports: [BlizzardModule, RewardsModule, MountsModule],
  providers: [
    SeasonService,
    SeasonScheduler,
    SeasonRewardsScheduler,
    SeasonEvents,
    SeasonExpansionsRepository,
    SeasonExpansionsService,
    SeasonStateRepository,
    SeasonTransitionService,
    SeasonTransitionScheduler,
  ],
  exports: [
    SeasonService,
    SeasonEvents,
    SeasonExpansionsService,
    SeasonStateRepository,
    SeasonTransitionService,
  ],
})
export class SeasonModule {}
