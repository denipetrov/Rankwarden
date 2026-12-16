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
import { RaidCatalogueService } from '../raid/raid-catalogue.service.js';
import { RaidRankingsService } from '../raid/raid-rankings.service.js';
import { NewsService } from './news.service.js';

const INTERVAL_NAME = 'news-refresh';

/**
 * Reads the Blue Tracker in whatever time every other job leaves: the news is
 * the least critical data the service keeps, so it ranks below everything,
 * the raid rankings included.
 *
 * Nothing at boot. Gated, like the raid rankings, on `warmedUp$` (the first
 * sweep and enrichment pass) and `mplusWarmedUp$` (the first Mythic+ pass),
 * ticking on both since they arrive in either order; a job that is switched off
 * releases its gate at boot. After that, one run per `NEWS_INTERVAL_MS`.
 *
 * Every run first waits for the PvP, Mythic+ and raid jobs to be idle — the
 * raid jobs are not on the coordinator, so they are asked directly — for up to
 * `NEWS_WAIT_FOR_IDLE_MS`, and gives up until the next tick if they are not.
 * A run is some thirty seconds, so once started it does not pause.
 */
@Injectable()
export class NewsScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(NewsScheduler.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly waitForIdleMs: number;
  private readonly pending = new PendingWork();
  private readonly subscriptions: Subscription[] = [];
  /** A tick in progress, waiting included, so ticks never stack while one waits. */
  private running = false;

  constructor(
    config: ConfigService<Env, true>,
    private readonly news: NewsService,
    private readonly scheduler: SchedulerRegistry,
    private readonly coordinator: IngestionCoordinator,
    private readonly raidCatalogue: RaidCatalogueService,
    private readonly raidRankings: RaidRankingsService,
  ) {
    this.enabled = config.get('NEWS_ENABLED', { infer: true });
    this.intervalMs = config.get('NEWS_INTERVAL_MS', { infer: true });
    this.waitForIdleMs = config.get('NEWS_WAIT_FOR_IDLE_MS', { infer: true });
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      this.logger.log('Forum news disabled');
      return;
    }

    const interval = setInterval(() => this.pending.run(() => this.tick()), this.intervalMs);
    this.scheduler.addInterval(INTERVAL_NAME, interval);
    this.logger.log(
      'Forum news will be read once every other job has completed a first pass, ' +
        `then every ${this.intervalMs}ms`,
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

  /** Test seam: the warm-up-driven first run is fire-and-forget in production. */
  whenSettled(): Promise<void> {
    return this.pending.whenSettled();
  }

  /** Whether any job the news gives way to is running. */
  get isAboveNewsActive(): boolean {
    return (
      this.coordinator.isAboveRaidRankingsActive ||
      this.raidRankings.isRunning ||
      this.raidCatalogue.lastStatus.running
    );
  }

  private async tick(): Promise<void> {
    if (this.running) return;

    // Both gates, checked at every tick rather than trusted from whichever
    // signal fired: the two arrive in either order.
    if (!this.coordinator.isWarmedUp || !this.coordinator.isMplusWarmedUp) return;

    this.running = true;

    try {
      const clear = await this.coordinator.waitFor(
        () => !this.isAboveNewsActive,
        this.waitForIdleMs,
      );

      if (!clear) {
        this.logger.log('Another job is still running; the forum news waits for the next tick');
        return;
      }

      await withRunId(RunKind.News, () => this.news.refresh());
    } catch (error) {
      this.logger.error(
        `Could not read the forum news: ${describeError(error)}`,
        errorStack(error),
      );
    } finally {
      this.running = false;
    }
  }
}
