import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { MountsRepository } from './mounts.repository.js';
import { ViciousMountsService } from './vicious-mounts.service.js';

/** The `mounts` collection: PvP Vicious mounts and their seasons. */
@Module({
  imports: [BlizzardModule],
  providers: [MountsRepository, ViciousMountsService],
  exports: [ViciousMountsService],
})
export class MountsModule {}
