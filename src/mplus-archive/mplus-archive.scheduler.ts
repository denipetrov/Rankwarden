import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import type { Subscription } from 'rxjs';

import { IngestionCoordinator } from '../common/ingestion-coordinator.service.js';
import { RunKind } from '../common/logging/run-kind.js';
import { PendingWork } from '../common/pending-work.js';
import { errorStack } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { MplusArchiveService, YIELDED_TO_HIGHER_PRIORITY } from './mplus-archive.service.js';

const INTERVAL_NAME = RunKind.MplusArchive;

/**
 * Runs the Mythic+ archive in whatever time every other job leaves.
 *
 * Gated twice, on `warmedUp$` (the first sweep and enrichment pass) and on
 * `mplusWarmedUp$` (the first Mythic+ pass), and it ticks on both: whichever
 * arrives second is the one that finds both conditions met. When Mythic+ is
 * switched off the second gate is released at boot, so the archive is not held
 * forever by a job that never runs.
 *
 * Once the backlog is in, a tick costs one indexed read and, once a day, the
 * seven requests of a catalogue refresh.
 */
@Injectable()
export class MplusArchiveScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MplusArchiveScheduler.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly waitForIdleMs: number;
  private readonly pending = new PendingWork();
  /** A tick in progress, waiting included, so ticks never stack while one waits. */
  private running = false;
  private readonly subscriptions: Subscription[] = [];

  constructor(
    config: ConfigService<Env, true>,
    private readonly archive: MplusArchiveService,
    private readonly scheduler: SchedulerRegistry,
    private readonly coordinator: IngestionCoordinator,
  ) {
    this.enabled = config.get('MPLUS_ARCHIVE_ENABLED', { infer: true });
    this.intervalMs = config.get('MPLUS_ARCHIVE_CHECK_INTERVAL_MS', { infer: true });
    this.waitForIdleMs = config.get('ARCHIVE_WAIT_FOR_IDLE_MS', { infer: true }) ?? 0;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      this.logger.log('Mythic+ archiving disabled');
      return;
    }

    const interval = setInterval(() => this.pending.run(() => this.tick()), this.intervalMs);
    this.scheduler.addInterval(INTERVAL_NAME, interval);

    this.logger.log(
      'Mythic+ archiving will start once every other job has completed a first pass, ' +
        `then every ${this.intervalMs}ms`,
    );

    for (const signal of [this.coordinator.warmedUp$, this.coordinator.mplusWarmedUp$]) {
      this.subscriptions.push(signal.subscribe(() => this.pending.run(() => this.tick())));
    }
  }

  /** Test seam: the warm-up-driven first tick is fire-and-forget in production. */
  whenSettled(): Promise<void> {
    return this.pending.whenSettled();
  }

  onModuleDestroy(): void {
    for (const subscription of this.subscriptions) subscription.unsubscribe();

    if (this.scheduler.doesExist('interval', INTERVAL_NAME)) {
      this.scheduler.deleteInterval(INTERVAL_NAME);
    }
  }

  private async tick(): Promise<void> {
    if (this.running || this.archive.isRunning) return;

    // Both gates, checked at every tick rather than trusted from whichever
    // signal fired: the two arrive in either order.
    if (!this.coordinator.isWarmedUp || !this.coordinator.isMplusWarmedUp) return;

    this.running = true;

    try {
      // A tick ends by the next one at the latest, so ticks never stack.
      const deadline = Date.now() + this.intervalMs;

      for (;;) {
        // Waited for, not skipped: the hourly tick lands on the hourly sweep every
        // time, and the warm-up tick on the PvP archive's, so a tick that skipped
        // while anything above ran would never archive anything. Bounded, so a
        // job that never ends costs one tick.
        const idle = await this.coordinator.waitFor(
          () => !this.coordinator.isAboveMplusArchiveActive,
          Math.min(this.waitForIdleMs, Math.max(0, deadline - Date.now())),
        );
        if (!idle) {
          this.logger.debug(
            'Another job is still running; the Mythic+ archive waits for the next tick',
          );
          return;
        }

        const result = await this.archive.archiveBacklog();

        // Yielded to a higher-priority job: wait for it and go on, in this tick.
        // The sweep's end starts enrichment's after-sweep run in the same moment
        // as this tick, so a tick that gave up there gave up every hour: the
        // archive ran once in two days of production (2026-12-22 to 24), and
        // the finished seasons' titles, which are read when a season is
        // archived, never arrived.
        if (
          !result ||
          result.pending === 0 ||
          !(YIELDED_TO_HIGHER_PRIORITY as readonly (string | null)[]).includes(
            result.stoppedEarly,
          ) ||
          Date.now() >= deadline
        ) {
          return;
        }
      }
    } catch (error) {
      this.logger.error('Mythic+ archiving failed', errorStack(error));
    } finally {
      this.running = false;
    }
  }
}
