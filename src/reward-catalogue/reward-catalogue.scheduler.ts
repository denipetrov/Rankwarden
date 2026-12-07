import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import type { Subscription } from 'rxjs';
import { withRunId } from '@denipetrov/spirit-link/logging';

import { IngestionCoordinator } from '../common/ingestion-coordinator.service.js';
import { RunKind } from '../common/logging/run-kind.js';
import { PendingWork } from '../common/pending-work.js';
import { describeError, errorStack } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { RewardCatalogueService } from './reward-catalogue.service.js';

const INTERVAL_NAME = 'reward-catalogue';

/**
 * Loads the checked-in seed of the reward catalogue at every start, and — with
 * `REWARD_CATALOGUE_ENABLED`, on by default — builds every other season at
 * runtime, settling each once it has been over for the settle period.
 *
 * The load is awaited at boot: it is a few dozen small documents, and a reader
 * should never see the collections empty. The runtime pass needs to know which
 * seasons are current, so it waits for the first sweep and the first Mythic+
 * pass (`warmedUp$`, `mplusWarmedUp$`, ticking on both since they arrive in
 * either order), then runs every `REWARD_CATALOGUE_INTERVAL_MS`. It does not
 * wait for other jobs to be idle: with nothing missing it reads nothing, and
 * with something missing it is a handful of Blizzard requests, charged as
 * `other`.
 */
@Injectable()
export class RewardCatalogueScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RewardCatalogueScheduler.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly pending = new PendingWork();
  private readonly subscriptions: Subscription[] = [];

  constructor(
    config: ConfigService<Env, true>,
    private readonly catalogue: RewardCatalogueService,
    private readonly scheduler: SchedulerRegistry,
    private readonly coordinator: IngestionCoordinator,
  ) {
    this.enabled = config.get('REWARD_CATALOGUE_ENABLED', { infer: true });
    this.intervalMs = config.get('REWARD_CATALOGUE_INTERVAL_MS', { infer: true });
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.catalogue.loadCatalogue();

    if (!this.enabled) {
      this.logger.log('Reward catalogue: new seasons are not built at runtime (disabled)');
      return;
    }

    const interval = setInterval(() => this.pending.run(() => this.tick()), this.intervalMs);
    this.scheduler.addInterval(INTERVAL_NAME, interval);
    this.logger.log(
      'Reward catalogue: seasons the seed lacks will be built once the current ones are known, ' +
        `then checked every ${this.intervalMs}ms`,
    );

    for (const signal of [this.coordinator.warmedUp$, this.coordinator.mplusWarmedUp$]) {
      this.subscriptions.push(signal.subscribe(() => this.pending.run(() => this.tick())));
    }
  }

  onModuleDestroy(): void {
    for (const subscription of this.subscriptions) subscription.unsubscribe();

    if (this.scheduler.doesExist('interval', INTERVAL_NAME)) {
      this.scheduler.deleteInterval(INTERVAL_NAME);
    }
  }

  /** Test seam: the warm-up-driven pass is fire-and-forget in production. */
  whenSettled(): Promise<void> {
    return this.pending.whenSettled();
  }

  private async tick(): Promise<void> {
    if (!this.coordinator.isWarmedUp || !this.coordinator.isMplusWarmedUp) return;

    try {
      await withRunId(RunKind.RewardCatalogue, () => this.catalogue.refresh());
    } catch (error) {
      this.logger.error(`Reward catalogue pass failed: ${describeError(error)}`, errorStack(error));
    }
  }
}
