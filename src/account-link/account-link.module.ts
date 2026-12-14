import { Global, Module } from '@nestjs/common';

import { AccountLinkController } from './account-link.controller.js';
import { AccountLinkRegistry } from './account-link.registry.js';

/** Global: the repositories that write characters all consult it. */
@Global()
@Module({
  controllers: [AccountLinkController],
  providers: [AccountLinkRegistry],
  exports: [AccountLinkRegistry],
})
export class AccountLinkModule {}
