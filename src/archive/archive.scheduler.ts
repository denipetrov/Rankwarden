import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { withRunId } from '@denipetrov/spirit-link/logging';

import type { Region } from '../blizzard/blizzard.constants.js';
import type { PvpSeasonIndex } from '../blizzard/schemas/pvp-season.schema.js';
import { IngestionCoordinator } from '../common/ingestion-coordinator.service.js';
import { RunKind } from '../common/logging/run-kind.js';
import { QuotaBudget, QuotaConsumer } from '../common/quota/quota-budget.service.js';
import { PendingWork } from '../common/pending-work.js';
import { describeError, errorStack } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { isRefusedSeason } from '../blizzard/http/blizzard-api.error.js';
import { ArchiveService } from './archive.service.js';
import type { Subscription } from 'rxjs';

const INTERVAL_NAME = 'season-archive';

/**
 * Works through the archive backlog one season at a time.
 *
 * The backfill is one-off but large, so rather than a single long job this takes
 * a season per pass and comes straight back while work remains — pausing between
 * seasons, and stopping entirely while any live ingestion runs. Once history is
 * in, the interval only has to notice the current season ending.
 */
@Injectable()
export class ArchiveScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ArchiveScheduler.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly pauseMs: number;
  private readonly waitForIdleMs: number;
  private subscription?: Subscription;
  private readonly pending = new PendingWork();
  private running = false;

  constructor(
    config: ConfigService<Env, true>,
    private readonly archive: ArchiveService,
    private readonly scheduler: SchedulerRegistry,
    private readonly coordinator: IngestionCoordinator,
    private readonly budget: QuotaBudget,
  ) {
    this.enabled = config.get('ARCHIVE_ENABLED', { infer: true });
    this.intervalMs = config.get('ARCHIVE_CHECK_INTERVAL_MS', { infer: true });
    this.pauseMs = config.get('ARCHIVE_SEASON_PAUSE_MS', { infer: true });
    this.waitForIdleMs = config.get('ARCHIVE_WAIT_FOR_IDLE_MS', { infer: true }) ?? 0;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      this.logger.log('Season archiving disabled');
      return;
    }

    const interval = setInterval(() => this.pending.run(() => this.tick()), this.intervalMs);
    this.scheduler.addInterval(INTERVAL_NAME, interval);

    // Deliberately no tick here. The archive is the lowest priority work in the
    // service, so it waits for the first sweep and the first enrichment pass to
    // finish rather than competing with them for the quota while the live data
    // is still being filled in.
    this.logger.log(
      `Archiving will start once live ingestion has warmed up, then every ${this.intervalMs}ms`,
    );
    this.subscription = this.coordinator.warmedUp$.subscribe(() =>
      this.pending.run(() => this.tick()),
    );
  }

  /** Test seam: the warm-up-driven backfill is fire-and-forget in production. */
  whenSettled(): Promise<void> {
    return this.pending.whenSettled();
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();

    if (this.scheduler.doesExist('interval', INTERVAL_NAME)) {
      this.scheduler.deleteInterval(INTERVAL_NAME);
    }
  }

  private async tick(): Promise<void> {
    if (this.running) return;

    if (!this.coordinator.isWarmedUp) {
      this.logger.log('Live ingestion has not completed its first pass; archive waiting');
      return;
    }

    this.running = true;

    // Waited for, not skipped: the hourly tick lands on the hourly sweep every
    // time, so a tick that skipped while it ran would never archive anything
    // after warm-up. Bounded, so a job that never ends costs one tick.
    const idle = await this.coordinator.waitFor(
      () => !this.coordinator.isLiveIngestionActive && !this.coordinator.isMplusActive,
      this.waitForIdleMs,
    );
    if (!idle) {
      this.logger.log(
        'Higher-priority ingestion still running; the archive waits for the next tick',
      );
      this.running = false;
      return;
    }

    // Seasons that failed during this tick. Without it a season that throws is
    // handed straight back by `nextPending` on the next iteration, and every
    // season behind it in the ordering is unreachable for as long as it keeps
    // failing — which, for a season Blizzard no longer serves, is forever.
    const failedThisTick = new Set<string>();
    // Each region's season index, read once a tick rather than once per
    // season archived: it changes only at a rollover, which a tick that saw
    // the old index simply leaves to the next.
    const seasonIndexes = new Map<Region, PvpSeasonIndex>();

    try {
      // Every request below is charged to the archive's share of the quota.
      // Registered with the coordinator only so the Mythic+ archive, the one job
      // below this one, can yield to it; nothing above waits on it.
      await this.coordinator.duringArchive(() =>
        withRunId(RunKind.Archive, async () => {
          for (;;) {
            // Re-checked between seasons: a sweep or enrichment pass starting mid
            // backlog takes the quota back immediately. A Mythic+ pass takes no
            // Blizzard quota at all, but the archive still yields to it — it is
            // the lowest-priority job in the service, and a backfill writing
            // millions of rows next to a pass writing hundreds of thousands is
            // contention neither of them needs.
            if (this.coordinator.isLiveIngestionActive || this.coordinator.isMplusActive) {
              this.logger.log('Higher-priority ingestion in progress, pausing the archive');
              return;
            }

            // The archive gets only what the sweep and enrichment leave, so it
            // is the job that waits when the hour runs short. The interval
            // brings it back once the window has rolled.
            if (this.budget.allowance(QuotaConsumer.Archive) <= 0) {
              this.logger.log(
                'Archive share of the hourly quota is spent; pausing until the window rolls',
              );
              return;
            }

            const pending = await this.archive.nextPending(failedThisTick, seasonIndexes);
            if (!pending) break;

            const key = `${pending.seasonId}:${pending.region}`;

            try {
              const result = await this.archive.archiveSeason(pending.seasonId, pending.region);

              // Came back incomplete: a bracket could not be fetched. It stays
              // pending, but for the next tick rather than this one.
              // `nextPending` would hand the same season straight back, and a
              // failure that persists would be retried every pause until the
              // archive's share of the quota was gone.
              if (result.failedBrackets.length > 0) failedThisTick.add(key);
            } catch (error) {
              await this.recordFailure(pending.seasonId, pending.region, error);
              failedThisTick.add(key);
            }

            await new Promise((resolve) => setTimeout(resolve, this.pauseMs));
          }

          // Rewards come after the backlog, and only for what it archived: a
          // season finished in this tick gets its rewards in this tick too, and
          // one Blizzard will not serve never gets a marker to be asked about.
          await this.archive.archivePendingRewards();
        }),
      );
    } catch (error) {
      this.logger.error('Archiving failed', errorStack(error));
    } finally {
      this.running = false;
    }
  }

  /**
   * A 403 or 404 is permanent — Blizzard stops serving old seasons and never
   * resumes: seasons 22–26 answer 403, 20–21 answer 404 — so it is recorded and
   * never attempted again. Anything else could be transient, so it is only
   * skipped for the rest of this tick.
   */
  private async recordFailure(seasonId: number, region: Region, error: unknown): Promise<void> {
    const reason = describeError(error);

    if (isRefusedSeason(error)) {
      this.logger.warn(
        `Season ${seasonId} ${region} is no longer served by Blizzard (${reason}); ` +
          'marking it unarchivable and moving on',
      );
      await this.archive.markUnarchivable(seasonId, region, reason);
      return;
    }

    this.logger.error(
      `Could not archive season ${seasonId} ${region}: ${reason}; continuing with the backlog`,
      errorStack(error),
    );
  }
}
