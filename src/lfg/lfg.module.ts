import { Module } from '@nestjs/common';

import { LfgListingsController } from './lfg-listings.controller.js';
import { LfgListingsService } from './lfg-listings.service.js';

/** Looking for group listings: stored for Soulseeker, which reads them directly. */
@Module({
  controllers: [LfgListingsController],
  providers: [LfgListingsService],
})
export class LfgModule {}
