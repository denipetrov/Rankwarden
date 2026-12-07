import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { MplusSeasonModule } from '../mplus-season/mplus-season.module.js';
import { SeasonModule } from '../season/season.module.js';
import { RewardCatalogueRepository } from './reward-catalogue.repository.js';
import { RewardCatalogueScheduler } from './reward-catalogue.scheduler.js';
import { RewardCatalogueService } from './reward-catalogue.service.js';
import { WagoApi } from './wago.api.js';

/**
 * The season reward catalogue: the mounts and class sets each PvP season
 * awarded, and the titles and mounts of each Mythic+ season, in
 * `pvp_season_rewards` and `mplus_season_rewards`.
 *
 * Its own module, apart from `RewardsModule` (titles and cutoffs per region):
 * it needs to know the current PvP and Mythic+ seasons, and `SeasonModule`
 * already imports `RewardsModule`.
 */
@Module({
  imports: [BlizzardModule, SeasonModule, MplusSeasonModule],
  providers: [WagoApi, RewardCatalogueRepository, RewardCatalogueService, RewardCatalogueScheduler],
  exports: [RewardCatalogueService],
})
export class RewardCatalogueModule {}
