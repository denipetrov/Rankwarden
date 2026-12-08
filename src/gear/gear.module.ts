import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { GearRepository } from './gear.repository.js';
import { GearScheduler } from './gear.scheduler.js';
import { GearService } from './gear.service.js';

/** The `gear` collection: PvP Gladiator and Elite sets, with their classes and seasons. */
@Module({
  imports: [BlizzardModule],
  providers: [GearRepository, GearService, GearScheduler],
  exports: [GearService, GearScheduler],
})
export class GearModule {}
