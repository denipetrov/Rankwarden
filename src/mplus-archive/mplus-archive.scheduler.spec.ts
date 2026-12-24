import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IngestionCoordinator } from '../common/ingestion-coordinator.service.js';
import { YIELDED_TO_HIGHER_PRIORITY, type MplusArchiveService } from './mplus-archive.service.js';
import { MplusArchiveScheduler } from './mplus-archive.scheduler.js';

/**
 * The scheduler's gates, asserted directly.
 *
 * The integration file shows the gates working in the order a real boot
 * produces, but that order also happens to protect the archive by itself: the
 * live pass subscribes first and is already active when the archive checks. So
 * the gates are pinned here, where nothing else can stand in for them.
 */
function schedulerWith(coordinator: IngestionCoordinator, waitForIdleMs?: number) {
  const archiveBacklog = vi.fn().mockResolvedValue(null);
  const archive = { isRunning: false, archiveBacklog } as unknown as MplusArchiveService;
  const registry = {
    addInterval: vi.fn(),
    doesExist: vi.fn().mockReturnValue(false),
    deleteInterval: vi.fn(),
  } as unknown as SchedulerRegistry;
  const env: Record<string, unknown> = {
    MPLUS_ARCHIVE_ENABLED: true,
    MPLUS_ARCHIVE_CHECK_INTERVAL_MS: 3_600_000,
    ARCHIVE_WAIT_FOR_IDLE_MS: waitForIdleMs,
  };
  const config = { get: (key: string) => env[key] } as unknown as ConfigService<never, true>;

  const scheduler = new MplusArchiveScheduler(config, archive, registry, coordinator);
  scheduler.onApplicationBootstrap();

  return { scheduler, archiveBacklog };
}

describe('MplusArchiveScheduler', () => {
  let active: MplusArchiveScheduler | undefined;

  afterEach(() => {
    active?.onModuleDestroy();
    active = undefined;
  });

  it('does not archive when live ingestion has warmed up but no Mythic+ pass has run', async () => {
    const coordinator = new IngestionCoordinator();
    const { scheduler, archiveBacklog } = schedulerWith(coordinator);
    active = scheduler;

    coordinator.markEnrichmentDisabled();
    await coordinator.duringSweep(async () => {});
    await scheduler.whenSettled();

    expect(archiveBacklog).not.toHaveBeenCalled();
  });

  it('archives once the first Mythic+ pass has also finished', async () => {
    const coordinator = new IngestionCoordinator();
    const { scheduler, archiveBacklog } = schedulerWith(coordinator);
    active = scheduler;

    coordinator.markEnrichmentDisabled();
    await coordinator.duringSweep(async () => {});
    await coordinator.duringMplus(async () => {});
    await scheduler.whenSettled();

    expect(archiveBacklog).toHaveBeenCalledTimes(1);
  });

  it('does not archive when Mythic+ has run but live ingestion has not warmed up', async () => {
    // The gates arrive in either order; whichever comes first must not start it.
    const coordinator = new IngestionCoordinator();
    const { scheduler, archiveBacklog } = schedulerWith(coordinator);
    active = scheduler;

    coordinator.markMplusDisabled();
    await scheduler.whenSettled();

    expect(archiveBacklog).not.toHaveBeenCalled();
  });

  it('does not start while another job is running, even with both gates open', async () => {
    const coordinator = new IngestionCoordinator();
    coordinator.markEnrichmentDisabled();
    coordinator.markMplusDisabled();

    await coordinator.duringArchive(async () => {
      const { scheduler, archiveBacklog } = schedulerWith(coordinator);
      active = scheduler;

      // Both gates are already open, so the ReplaySubjects deliver at once.
      await coordinator.duringSweep(async () => {});
      await scheduler.whenSettled();

      expect(archiveBacklog, 'the PvP archive is still running').not.toHaveBeenCalled();
    });
  });

  /** A tick's result, as the service returns it */
  const tickResult = (pending: number, stoppedEarly: string | null) =>
    ({ catalogue: null, seasons: [], pending, stoppedEarly }) as unknown as Awaited<
      ReturnType<MplusArchiveService['archiveBacklog']>
    >;

  it('waits out a job that starts as the tick begins, and archives in the same tick', async () => {
    // Production, 2026-12-22 to 24: the sweep's end starts the tick and enrichment's
    // after-sweep run at once; the tick found enrichment running and gave up every hour.
    const coordinator = new IngestionCoordinator();
    coordinator.markEnrichmentDisabled();
    const { scheduler, archiveBacklog } = schedulerWith(coordinator, 60_000);
    active = scheduler;

    let release!: () => void;
    archiveBacklog
      .mockImplementationOnce(async () => {
        void coordinator.duringEnrichment(() => new Promise<void>((done) => (release = done)));
        setTimeout(() => release(), 10);
        return tickResult(20, YIELDED_TO_HIGHER_PRIORITY[0]);
      })
      .mockResolvedValueOnce(tickResult(0, null));

    await coordinator.duringSweep(async () => {});
    await coordinator.duringMplus(async () => {});
    await scheduler.whenSettled();

    expect(archiveBacklog).toHaveBeenCalledTimes(2);
  });

  it('goes on after a season interrupted mid-way, once the job above it ends', async () => {
    const coordinator = new IngestionCoordinator();
    coordinator.markEnrichmentDisabled();
    const { scheduler, archiveBacklog } = schedulerWith(coordinator, 60_000);
    active = scheduler;

    archiveBacklog
      .mockResolvedValueOnce(tickResult(5, YIELDED_TO_HIGHER_PRIORITY[1]))
      .mockResolvedValueOnce(tickResult(0, null));

    await coordinator.duringSweep(async () => {});
    await coordinator.duringMplus(async () => {});
    await scheduler.whenSettled();

    expect(archiveBacklog).toHaveBeenCalledTimes(2);
  });

  it('ends its turn when the budget, not a job, stopped it', async () => {
    const coordinator = new IngestionCoordinator();
    coordinator.markEnrichmentDisabled();
    const { scheduler, archiveBacklog } = schedulerWith(coordinator, 60_000);
    active = scheduler;

    archiveBacklog.mockResolvedValue(
      tickResult(5, "the archive's share of the Raider.io budget is spent"),
    );

    await coordinator.duringSweep(async () => {});
    await coordinator.duringMplus(async () => {});
    await scheduler.whenSettled();

    expect(archiveBacklog).toHaveBeenCalledTimes(1);
  });
});
