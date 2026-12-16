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
import { RaidRewardsService } from './raid-rewards.service.js';

const INTERVAL_NAME = 'raid-rewards-refresh';

/**
 * Reads what each raid awards from Blizzard once a day (`RAID_REWARDS_INTERVAL_MS`).
 * The first run comes once the first sweep and enrichment pass are done
 * (`warmedUp$`), so its catch-up (about a thousand requests, once) never
 * competes with them at boot; later runs read only the raids still running.
 */
@Injectable()
export class RaidRewardsScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RaidRewardsScheduler.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly pending = new PendingWork();
  private subscription?: Subscription;

  constructor(
    config: ConfigService<Env, true>,
    private readonly rewards: RaidRewardsService,
    private readonly scheduler: SchedulerRegistry,
    private readonly coordinator: IngestionCoordinator,
  ) {
    this.enabled = config.get('RAID_REWARDS_ENABLED', { infer: true });
    this.intervalMs = config.get('RAID_REWARDS_INTERVAL_MS', { infer: true });
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      this.logger.log('Raid rewards disabled');
      return;
    }

    const interval = setInterval(() => this.pending.run(() => this.tick()), this.intervalMs);
    this.scheduler.addInterval(INTERVAL_NAME, interval);
    this.subscription = this.coordinator.warmedUp$.subscribe(() =>
      this.pending.run(() => this.tick()),
    );
    this.logger.log(
      `Raid rewards will be read once the first sweep and enrichment are done, then every ${this.intervalMs}ms`,
    );
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
    if (this.scheduler.doesExist('interval', INTERVAL_NAME)) {
      this.scheduler.deleteInterval(INTERVAL_NAME);
    }
  }

  /** Test seam: the warm-up-driven first run is fire-and-forget in production. */
  whenSettled(): Promise<void> {
    return this.pending.whenSettled();
  }

  private async tick(): Promise<void> {
    if (!this.coordinator.isWarmedUp) return;

    try {
      await withRunId(RunKind.RaidRewards, () => this.rewards.refresh());
    } catch (error) {
      this.logger.error(
        `Could not read the raid rewards: ${describeError(error)}; retrying on the next tick`,
        errorStack(error),
      );
    }
  }
}
