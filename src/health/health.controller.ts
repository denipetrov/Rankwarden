import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DependencyHealth,
  hostOf,
  probeObservation,
  worstOf,
} from '@denipetrov/spirit-link/health';

import { UpstreamProvider } from '../common/health/upstream-provider.js';
import { SweepEvents } from '../common/events/sweep-events.service.js';
import { IngestionCoordinator } from '../common/ingestion-coordinator.service.js';
import { QuotaBudget, type EnrichmentOutlook } from '../common/quota/quota-budget.service.js';
import { RaiderIoBudget, type MplusOutlook } from '../common/quota/raiderio-budget.service.js';
import type { Env } from '../config/env.schema.js';
import { MongoService } from '../database/mongo.service.js';
import { LeaderboardService } from '../leaderboard/leaderboard.service.js';
import { MplusService } from '../mplus/mplus.service.js';
import { MplusArchiveService } from '../mplus-archive/mplus-archive.service.js';
import { MplusSeasonTransitionService } from '../mplus-season/mplus-season-transition.service.js';
import { MplusSeasonService } from '../mplus-season/mplus-season.service.js';
import { NewsService } from '../news/news.service.js';
import { RewardCatalogueService } from '../reward-catalogue/reward-catalogue.service.js';
import { RaidCatalogueService } from '../raid/raid-catalogue.service.js';
import { RaidRankingsService } from '../raid/raid-rankings.service.js';
import { SeasonService } from '../season/season.service.js';
import { SeasonTransitionService } from '../season/season-transition.service.js';

/**
 * Liveness, readiness and season detail, deliberately split.
 *
 * Mongo is a hard dependency and Blizzard is a soft one: without Mongo the
 * service can do nothing, so readiness fails and traffic should be withdrawn;
 * without Blizzard it still holds every row already ingested, so only ingestion
 * is degraded. Failing readiness on a Blizzard outage would have an
 * orchestrator restart-loop the service through an incident it cannot fix, so
 * that case stays 200. Liveness touches neither, so a slow dependency can never
 * get a healthy process killed.
 */
@Controller('health')
export class HealthController {
  private readonly mongoHost: string;
  private readonly sweepIntervalMs: number;

  constructor(
    config: ConfigService<Env, true>,
    private readonly seasons: SeasonService,
    private readonly leaderboards: LeaderboardService,
    private readonly coordinator: IngestionCoordinator,
    private readonly sweeps: SweepEvents,
    private readonly mongo: MongoService,
    private readonly dependencies: DependencyHealth<UpstreamProvider>,
    private readonly transitions: SeasonTransitionService,
    private readonly budget: QuotaBudget,
    private readonly raiderIo: RaiderIoBudget,
    private readonly mplus: MplusService,
    private readonly mplusArchive: MplusArchiveService,
    private readonly mplusSeasons: MplusSeasonService,
    private readonly mplusTransitions: MplusSeasonTransitionService,
    private readonly raidCatalogue: RaidCatalogueService,
    private readonly raidRankings: RaidRankingsService,
    private readonly news: NewsService,
    private readonly rewardCatalogue: RewardCatalogueService,
  ) {
    // The host, never the URI: a connection string carries its password in
    // userinfo and this endpoint is unauthenticated.
    this.mongoHost = hostOf(config.get('MONGODB_URI', { infer: true }));
    this.sweepIntervalMs = config.get('INGEST_INTERVAL_MS', { infer: true });
  }

  /**
   * Liveness. Process-local only: no database command, no upstream call, so it
   * answers under any dependency outage and cannot time out behind one.
   */
  @Get()
  status() {
    return {
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      sweepRunning: this.leaderboards.isRunning,
      seasons: this.seasons.describe(),
      mplusSeasons: this.mplusSeasons.describe(),
      jobs: this.jobs(),
    };
  }

  /** Readiness. Pings Mongo and reports what real traffic observed of Blizzard. */
  @Get('ready')
  async ready() {
    const ping = await this.mongo.ping();
    const blizzardRegions = this.dependencies.byRegion(UpstreamProvider.Blizzard);
    const blizzard = this.dependencies.statusFor(UpstreamProvider.Blizzard);
    const staleSweep = this.staleSweep();
    // From memory: the budget's own counters and the outlook enrichment
    // published on its last run. Readiness adds no database work for either.
    const { enrichment: outlook, ...quota } = this.budget.snapshot();
    const enrichment = enrichmentVerdict(outlook);
    // Raider.io is a second soft dependency with its own budget. Read from
    // memory exactly like Blizzard's, so a second upstream adds no I/O to a probe.
    const { mplus: mplusOutlook, ...raiderIoQuota } = this.raiderIo.snapshot();
    const mplus = mplusVerdict(mplusOutlook);
    const raiderIoStatus = this.dependencies.statusFor(UpstreamProvider.RaiderIo);

    // Redacted: driver errors routinely echo the connection string they failed on.
    const mongo = {
      host: this.mongoHost,
      ...probeObservation(ping, (value) => this.dependencies.redact(value)),
    };

    const overall = worstOf([
      ping.ok ? 'ok' : 'down',
      // Blizzard never fails readiness — it degrades it.
      blizzard === 'down' ? 'degraded' : blizzard,
      staleSweep ? 'degraded' : 'ok',
      // Enrichment falling behind degrades rather than fails: every stored row
      // is still served, only its freshness suffers — and restarting the
      // process would not make the arithmetic come out differently.
      enrichment.problems.length > 0 ? 'degraded' : 'ok',
      // Raider.io is soft for the same reason Blizzard is: without it the M+
      // boards go stale, but every row already ingested still serves.
      raiderIoStatus === 'down' ? 'degraded' : raiderIoStatus,
      mplus.problems.length > 0 ? 'degraded' : 'ok',
    ]);

    const payload = {
      status: overall,
      dependencies: {
        mongo,
        blizzard: {
          status: blizzard,
          failingRegions: this.dependencies.failingRegionsFor(UpstreamProvider.Blizzard),
          regions: blizzardRegions,
        },
        raiderio: {
          status: raiderIoStatus,
          failingRegions: this.dependencies.failingRegionsFor(UpstreamProvider.RaiderIo),
          regions: this.dependencies.byRegion(UpstreamProvider.RaiderIo),
        },
        // Reported, never judged: the ranking endpoint times out on its own on
        // some boards, the job reading it is the lowest priority there is, and
        // the boards it has already stored still serve.
        raiderioRankings: {
          status: this.dependencies.statusFor(UpstreamProvider.RaiderIoRankings),
          failingRegions: this.dependencies.failingRegionsFor(UpstreamProvider.RaiderIoRankings),
          regions: this.dependencies.byRegion(UpstreamProvider.RaiderIoRankings),
        },
        // Reported, never judged: the news feed is a side dish, and the posts
        // already stored still serve.
        blizzardForum: {
          status: this.dependencies.statusFor(UpstreamProvider.BlizzardForum),
          failingRegions: this.dependencies.failingRegionsFor(UpstreamProvider.BlizzardForum),
          regions: this.dependencies.byRegion(UpstreamProvider.BlizzardForum),
        },
        // Reported, never judged: read only while a season is missing from the
        // reward catalogue, and every season already in it still serves.
        wago: {
          status: this.dependencies.statusFor(UpstreamProvider.Wago),
          failingRegions: this.dependencies.failingRegionsFor(UpstreamProvider.Wago),
          regions: this.dependencies.byRegion(UpstreamProvider.Wago),
        },
      },
      jobs: this.jobs(),
      staleSweep,
      quota,
      enrichment,
      raiderIoQuota,
      mplus,
    };

    // Only a hard dependency withdraws traffic. The body is identical either
    // way, so a probe that reads it does not have to branch on the status.
    if (!ping.ok) throw new ServiceUnavailableException(payload);

    return payload;
  }

  /**
   * Per-season detail and the current transition plan. Kept off the readiness
   * path because both read the database.
   */
  @Get('seasons')
  async seasonDetail() {
    return {
      seasons: this.seasons.describe(),
      transition: await this.transitions.plan(),
      mplus: {
        seasons: this.mplusSeasons.describe(),
        transition: await this.mplusTransitions.plan(),
      },
    };
  }

  private jobs() {
    const last = this.sweeps.last;

    return {
      sweepRunning: this.coordinator.isSweepActive || this.leaderboards.isRunning,
      enrichmentRunning: this.coordinator.isEnrichmentActive,
      mplusRunning: this.coordinator.isMplusActive || this.mplus.isRunning,
      archiveRunning: this.coordinator.isArchiveActive,
      mplusArchiveRunning: this.coordinator.isMplusArchiveActive || this.mplusArchive.isRunning,
      // From memory, like every other job here. Reported, never judged: a
      // season still owed is history that has waited years already, and no
      // state of this job makes the service less able to serve.
      mplusArchive: this.mplusArchive.lastStatus,
      // Likewise from memory, and likewise reported rather than judged.
      raidCatalogue: this.raidCatalogue.lastStatus,
      raidRankingsRunning: this.raidRankings.isRunning,
      raidRankings: this.raidRankings.lastStatus.lastRun,
      // From memory, and reported rather than judged, like the raid jobs.
      news: this.news.lastStatus,
      // Likewise: a season it lacks still has its titles and cutoffs.
      rewardCatalogue: this.rewardCatalogue.lastStatus,
      warmedUp: this.coordinator.isWarmedUp,
      lastSweep: last
        ? {
            finishedAt: last.finishedAt.toISOString(),
            brackets: last.brackets,
            failed: last.failed,
            removedCharacters: last.removedCharacters,
          }
        : null,
    };
  }

  /**
   * The failure nobody notices: the process is alive, both dependencies answer,
   * and the data has quietly stopped moving. Two intervals of grace, so one
   * skipped tick is not an alarm.
   */
  private staleSweep(): { since: string; toleranceMs: number } | null {
    const last = this.sweeps.last;
    const toleranceMs = this.sweepIntervalMs * 2;

    if (!last) return null;
    if (Date.now() - last.finishedAt.getTime() <= toleranceMs) return null;

    return { since: last.finishedAt.toISOString(), toleranceMs };
  }
}

/**
 * Turns the published outlook into the two things an operator acts on.
 *
 * Kept separate from "busy". A first fill has a large backlog and is healthy;
 * what matters is whether the TTLs can be kept at all (`infeasible`), and
 * whether the stalest refresh says the queue has stopped keeping up (`behind`).
 */
function enrichmentVerdict(outlook: EnrichmentOutlook | null): {
  outlook: EnrichmentOutlook | null;
  problems: string[];
} {
  if (!outlook) return { outlook: null, problems: [] };

  const problems: string[] = [];

  if (!outlook.feasible) {
    problems.push(
      `${outlook.population} characters need ~${outlook.demandPerHour} requests an hour; ` +
        `capacity is ${outlook.capacityPerHour}, bound by the ${outlook.bindingConstraint}. ` +
        `Sustainable up to ${outlook.maxSustainablePopulation}.`,
    );
  }

  if (outlook.behind && outlook.oldestRefreshAgeMs !== null) {
    problems.push(
      `the stalest spec refresh is ${Math.round(outlook.oldestRefreshAgeMs / 3_600_000)}h old, ` +
        'more than twice its TTL',
    );
  }

  return { outlook, problems };
}

/**
 * Turns the Mythic+ outlook into what an operator acts on.
 *
 * Two distinct failures, deliberately not folded together. `feasible` is
 * arithmetic — a full pass cannot finish inside its own interval, so the
 * configured cadence is a fiction and no amount of waiting fixes it. The others
 * are a pass that did not complete: pages that failed, or a pass cut short.
 * Neither fails readiness, because the runs already stored still serve.
 */
function mplusVerdict(outlook: MplusOutlook | null): {
  outlook: MplusOutlook | null;
  problems: string[];
} {
  if (!outlook) return { outlook: null, problems: [] };

  const problems: string[] = [];

  if (!outlook.feasible) {
    problems.push(
      `a full pass is ${outlook.pagesPlanned} pages, more than the ` +
        `${outlook.capacityPerMinute} a minute the budget allows can deliver inside one interval`,
    );
  }

  if (outlook.pagesFailed > 0) {
    problems.push(
      `${outlook.pagesFailed} of ${outlook.pagesPlanned} pages failed on the last pass`,
    );
  }

  if (outlook.stoppedEarly) {
    problems.push(`the last pass stopped early: ${outlook.stoppedEarly}`);
  }

  return { outlook, problems };
}
