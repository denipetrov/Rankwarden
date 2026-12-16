import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger, withRunId } from '@denipetrov/spirit-link/logging';

import { IngestionCoordinator } from '../common/ingestion-coordinator.service.js';
import { RunKind } from '../common/logging/run-kind.js';
import {
  RaiderIoBudget,
  RaiderIoConsumer,
  type MplusOutlook,
} from '../common/quota/raiderio-budget.service.js';
import { mapWithConcurrency } from '../common/utils/concurrency.js';
import { describeError, errorStack } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { MythicPlusApi } from '../raiderio/mythic-plus.api.js';
import {
  ALL_DUNGEONS,
  byRegionPriority,
  type RaiderIoRegion,
} from '../raiderio/raiderio.constants.js';
import { RaiderIoApiError } from '../raiderio/http/raiderio-api.error.js';
import { MplusSpecRepresentationService } from '../mplus-representation/mplus-spec-representation.service.js';
import { MplusCutoffsService } from '../mplus-season/mplus-cutoffs.service.js';
import { MplusRewardsService } from '../mplus-season/mplus-rewards.service.js';
import {
  MplusSeasonService,
  type ResolvedMplusSeason,
} from '../mplus-season/mplus-season.service.js';
import type { MplusSeasonDocument } from '../mplus-season/entities/mplus-season.entity.js';
import type { MplusAffixDocument } from './entities/mplus-affix.entity.js';
import type { MplusRunDocument } from './entities/mplus-run.entity.js';
import { MplusCharacterAccumulator, toAffixDocument, toRunDocument } from './mplus.mapper.js';
import { MplusRepository } from './mplus.repository.js';

/** What one region's pass achieved. */
export interface MplusRegionResult {
  region: RaiderIoRegion;
  /** The season ingested for the region: the one current there when the pass began. */
  season: string;
  /**
   * The boards read: one per dungeon the season lists, or `['all']` when the
   * catalogue could not name them.
   */
  boards: string[];
  pagesPlanned: number;
  pagesFetched: number;
  pagesFailed: number;
  runs: number;
  characters: number;
  /**
   * Characters whose stored score survived a lower freshly computed one,
   * because a dungeon's best run has dropped out of the ingested window.
   *
   * Worth reporting rather than silently correct: a number that climbs pass
   * after pass says the leaderboard window is outrunning the ladder, and the
   * fix is more pages, not more merging.
   */
  mergedCharacters: number;
  prunedRuns: number;
  /**
   * Runs this pass did not see, marked rather than removed: the second clean
   * pass in a row to miss one prunes it (see `MplusRunDocument.missedSince`).
   */
  missedRuns: number;
  prunedCharacters: number;
  /** Null when the region finished cleanly; otherwise why it stopped early. */
  stoppedEarly: string | null;
}

export interface MplusSweepResult {
  /**
   * The season ingested per region. Usually one slug everywhere; on the day a
   * season rolls, regions that have opened the new one and regions still on
   * the old one appear side by side.
   */
  seasons: Record<string, string>;
  startedAt: string;
  durationMs: number;
  regions: MplusRegionResult[];
  runs: number;
  characters: number;
  requests: number;
  /**
   * Time the pass spent paused for live PvP ingestion. Part of `durationMs`:
   * a pass pauses for a sweep or enrichment rather than giving up on the
   * regions after it (`MPLUS_YIELD_WAIT_MS`).
   */
  pausedMs: number;
  stoppedEarly: string | null;
}

/**
 * Ingests the top Mythic+ runs for the current season, one region at a time,
 * in `RAIDERIO_REGION_PRIORITY` order (us, eu, cn, kr, tw).
 *
 * Each region is read **one dungeon board at a time**: `RAIDERIO_MAX_RUNS_PAGE
 * + 1` pages of each dungeon the season lists — 1,001 requests and up to
 * 20,020 runs per dungeon, 8,008 requests a region for an eight-dungeon
 * season. The single all-dungeons board held only ~2,000-3,500 runs of each
 * dungeon, so most characters were missing dungeons and `mythicScore` was a
 * partial sum; per dungeon, a character's best run in each is read to the same
 * depth. Pages are fetched with bounded concurrency and written as they go
 * rather than accumulated whole, so memory scales with the batch rather than
 * with the ladder.
 *
 * What is *not* streamed is the character fold. `mythicScore` is a character's
 * best run in each dungeon summed across the whole region, so it cannot be
 * written until the last page of that region has been read. The fold keeps only
 * about eight entries per distinct character, so its working set is bounded by
 * characters rather than by rows (see `MplusCharacterAccumulator`).
 */
@Injectable()
export class MplusService {
  private readonly logger = new RunLogger(MplusService.name);
  private readonly regions: RaiderIoRegion[];
  private readonly concurrency: number;
  private readonly pageBatch: number;
  private readonly maxPages: number;
  private readonly maxRunsPage: number;
  private readonly intervalMs: number;
  private readonly budgetWaitMs: number;
  private readonly yieldWaitMs: number;
  private running = false;
  /** Paused time in the pass in progress; reset at its start. */
  private pausedMs = 0;

  constructor(
    config: ConfigService<Env, true>,
    private readonly api: MythicPlusApi,
    private readonly seasons: MplusSeasonService,
    private readonly repository: MplusRepository,
    private readonly coordinator: IngestionCoordinator,
    private readonly budget: RaiderIoBudget,
    private readonly representation: MplusSpecRepresentationService,
    private readonly cutoffs: MplusCutoffsService,
    private readonly rewards: MplusRewardsService,
  ) {
    this.regions = byRegionPriority(config.get('RAIDERIO_REGIONS', { infer: true }));
    this.concurrency = config.get('RAIDERIO_CONCURRENCY', { infer: true });
    this.pageBatch = config.get('RAIDERIO_PAGE_BATCH', { infer: true });
    this.maxPages = config.get('RAIDERIO_MAX_PAGES', { infer: true });
    this.maxRunsPage = config.get('RAIDERIO_MAX_RUNS_PAGE', { infer: true });
    this.intervalMs = config.get('MPLUS_INTERVAL_MS', { infer: true });
    this.budgetWaitMs = config.get('RAIDERIO_BUDGET_WAIT_MS', { infer: true });
    this.yieldWaitMs = config.get('MPLUS_YIELD_WAIT_MS', { infer: true });
  }

  get isRunning(): boolean {
    return this.running;
  }

  /**
   * One full pass over every configured region.
   *
   * Returns null rather than queueing when a pass is already in flight, the way
   * `LeaderboardService.sweep` does: two passes over the same leaderboard would
   * race each other's writes for no gain.
   *
   * The run id is established here rather than in the scheduler, following
   * `LeaderboardService.sweep` and `ProfileEnrichmentService.run`. It is what
   * attributes every Raider.io request below to the M+ consumer, so a pass
   * driven from anywhere — the scheduler, the admin trigger, a test — is
   * charged to the budget the same way. Established in the scheduler instead,
   * a direct call would spend against the catch-all bucket and the job's own
   * spend would read as zero.
   */
  async sweep(): Promise<MplusSweepResult | null> {
    if (this.running) return null;

    this.running = true;
    const startedAt = new Date();

    try {
      return await withRunId(RunKind.Mplus, () => {
        const requestsBefore = this.budget.spent(RaiderIoConsumer.Mplus);

        return this.coordinator.duringMplus(() => this.runSweep(startedAt, requestsBefore));
      });
    } finally {
      this.running = false;
    }
  }

  /**
   * Pauses while live PvP ingestion runs, for at most `MPLUS_YIELD_WAIT_MS`.
   * Returns false when the wait ran out, which is the only thing that stops a
   * pass for live ingestion now.
   */
  private async yieldToLiveIngestion(where: string): Promise<boolean> {
    if (!this.coordinator.isLiveIngestionActive) return true;

    const pausedAt = Date.now();
    this.logger.log(`Live PvP ingestion in progress; pausing the Mythic+ pass ${where}`);
    const resumed = await this.coordinator.waitForLiveIngestion(this.yieldWaitMs);
    this.pausedMs += Date.now() - pausedAt;

    if (resumed) {
      this.logger.log(`Resuming the Mythic+ pass ${where} after ${Date.now() - pausedAt}ms`);
    }

    return resumed;
  }

  private async runSweep(startedAt: Date, requestsBefore: number): Promise<MplusSweepResult> {
    this.pausedMs = 0;

    // The catalogue before any runs request: the season each region is on is
    // read from it, and a pass that could not resolve one has nothing it could
    // correctly fetch. Usually already fresh — the season check reads it at
    // boot — in which case this is one indexed read.
    await this.seasons.ensureCatalogue(startedAt);

    // Observed, not just resolved, so a pass notices a season ending or rolling
    // over even when the season check is switched off.
    const resolution = await this.seasons.observe(startedAt);
    const regions = this.regions.filter((region) => resolution.has(region));
    const skipped = this.regions.filter((region) => !resolution.has(region));

    if (skipped.length > 0) {
      this.logger.log(
        `No catalogued Mythic+ season has opened in ${skipped.join(', ')}; ` +
          `skipping ${skipped.length} region(s)`,
      );
    }

    const results: MplusRegionResult[] = [];
    let stoppedEarly: string | null = null;

    for (const region of regions) {
      // Re-checked between regions rather than only at the start: the M+ pass
      // is minutes long, so a sweep or enrichment pass beginning in the middle
      // of it would otherwise be competing for Mongo until it finished. The
      // request budgets are independent — this is purely about the database and
      // the process. It pauses rather than stopping, so every region is read.
      if (!(await this.yieldToLiveIngestion(`before ${region}`))) {
        stoppedEarly = 'live PvP ingestion started';
        break;
      }

      const season = resolution.get(region)!;
      const result = await this.sweepRegion(season, region);
      results.push(result);

      if (result.stoppedEarly && !stoppedEarly) stoppedEarly = result.stoppedEarly;
    }

    // A superseded season is left where it is. `MplusSeasonTransitionService`
    // retires it per region once the archive holds it; deleting it the moment a
    // region rolled would discard a season before the archive had read it.

    const seasons = Object.fromEntries(results.map((result) => [result.region, result.season]));
    // Side by side: coverage writes the characters, the figures read the runs,
    // Raider.io and Blizzard. Neither throws, so neither is left running.
    await Promise.all([
      this.refreshCoverage(regions.map((region) => resolution.get(region)!)),
      this.recordFigures(new Map(results.map((result) => [result.region, result.season] as const))),
    ]);
    const durationMs = Date.now() - startedAt.getTime();
    const requests = this.budget.spent(RaiderIoConsumer.Mplus) - requestsBefore;
    const summary: MplusSweepResult = {
      seasons,
      startedAt: startedAt.toISOString(),
      durationMs,
      regions: results,
      runs: results.reduce((sum, result) => sum + result.runs, 0),
      characters: results.reduce((sum, result) => sum + result.characters, 0),
      requests: Math.max(0, requests),
      pausedMs: this.pausedMs,
      stoppedEarly,
    };

    this.budget.publishMplusOutlook(this.outlookOf(summary));
    this.logger.log(
      `Mythic+ pass for ${[...new Set(Object.values(seasons))].join(', ') || 'no season'} ` +
        `finished in ${Math.round(durationMs / 1000)}s: ` +
        `${summary.runs} runs, ${summary.characters} characters across ${results.length} region(s)`,
    );

    return summary;
  }

  /**
   * One region: each dungeon board in turn, pages in batches, writing each
   * batch, folding characters across every board of the region, then pruning
   * what fell off.
   */
  private async sweepRegion(
    season: ResolvedMplusSeason,
    region: RaiderIoRegion,
  ): Promise<MplusRegionResult> {
    const fetchedAt = new Date();
    const accumulator = new MplusCharacterAccumulator(
      season.slug,
      season.seasonId,
      region,
      season.dungeons,
    );
    const lastPage = Math.min(this.maxPages - 1, this.maxRunsPage);
    const boards = await this.boardsOf(season, region);
    const result: MplusRegionResult = {
      region,
      season: season.slug,
      boards,
      pagesPlanned: boards.length * (lastPage + 1),
      pagesFetched: 0,
      pagesFailed: 0,
      runs: 0,
      characters: 0,
      mergedCharacters: 0,
      prunedRuns: 0,
      missedRuns: 0,
      prunedCharacters: 0,
      stoppedEarly: null,
    };

    for (const board of boards) {
      await this.sweepBoard(season.slug, region, board, lastPage, fetchedAt, accumulator, result);
      if (result.stoppedEarly) break;
    }

    const characters = accumulator.drain();
    const { merged } = await this.repository.upsertCharacters(characters, season.dungeons);
    result.characters = characters.length;
    result.mergedCharacters = merged;

    // A region that answered with an empty board while runs are stored for it
    // is a read that went wrong, not a ladder every player left: an empty page
    // is also how the data ends, so nothing else would tell the two apart, and
    // the prune below would empty the region and strand its characters.
    if (
      !result.stoppedEarly &&
      result.runs === 0 &&
      result.pagesFailed === 0 &&
      (await this.repository.countRuns(season.slug, region)) > 0
    ) {
      result.stoppedEarly = 'the board came back empty';
      this.logger.warn(
        `Mythic+ ${region} answered an empty board for ${season.slug} while runs are stored ` +
          'for it; ' +
          'keeping them and skipping the prune',
      );
    }

    // Pruning only after a clean pass. A pass that stopped early — a spent
    // budget, a yielded coordinator, a run of failed pages — looks exactly like
    // a leaderboard that lost most of its runs, and pruning on that basis would
    // delete the region and refill it next pass, hourly, with a hole in the
    // board each time.
    if (!result.stoppedEarly && result.pagesFailed === 0 && result.pagesFetched > 0) {
      const pruned = await this.repository.pruneStale(season.slug, region, fetchedAt);
      result.prunedRuns = pruned.runs;
      result.missedRuns = pruned.missed;
      result.prunedCharacters = pruned.characters;
    } else if (result.pagesFailed > 0) {
      this.logger.warn(
        `${result.pagesFailed} page(s) failed for ${region}; skipping the prune so a partial ` +
          'pass cannot empty the board',
      );
    }

    this.logger.log(
      `Mythic+ ${region}: ${result.runs} runs over ${result.pagesFetched} page(s) ` +
        `of ${boards.length} board(s), ` +
        `${result.characters} characters` +
        (result.mergedCharacters > 0
          ? `, ${result.mergedCharacters} kept a dungeon that left the window`
          : '') +
        (result.prunedRuns || result.prunedCharacters
          ? `, pruned ${result.prunedRuns} run(s) and ${result.prunedCharacters} character(s)`
          : ''),
    );

    return result;
  }

  /**
   * The boards to read for a season: each dungeon it lists, or the single
   * all-dungeons board when the catalogue cannot name them all. Falling back
   * rather than skipping keeps a region on the board — its characters are
   * just less likely to be complete — where skipping would leave it unread.
   */
  private async boardsOf(season: ResolvedMplusSeason, region: RaiderIoRegion): Promise<string[]> {
    const slugs = await this.seasons.dungeonSlugs(season);
    if (slugs) return slugs;

    this.logger.warn(
      `The catalogue cannot name every dungeon of ${season.slug}; reading ${region} ` +
        'from the all-dungeons board instead',
    );

    return [ALL_DUNGEONS];
  }

  /**
   * One board of a region: its pages in batches, each batch written as it
   * arrives and folded into the region's characters.
   *
   * The board ends at a 400 (past the last page the endpoint serves) or an
   * empty page. Anything that stops the pass — a spent budget, a yield that
   * ran out — is recorded on `result.stoppedEarly` for the region.
   */
  private async sweepBoard(
    season: string,
    region: RaiderIoRegion,
    board: string,
    lastPage: number,
    fetchedAt: Date,
    accumulator: MplusCharacterAccumulator,
    result: MplusRegionResult,
  ): Promise<void> {
    let exhausted = false;

    for (let first = 0; first <= lastPage && !exhausted; first += this.pageBatch) {
      // The budget is a per-minute ceiling, so this is checked per batch rather
      // than per pass: a pass runs for minutes and the window rolls underneath
      // it. A short window is waited out rather than treated as the end: the
      // archive shares this window and may have spent in the seconds before the
      // pass began, and stopping on that would skip the prune and report the
      // pass degraded for a whole interval. Only a window that stays spent past
      // `RAIDERIO_BUDGET_WAIT_MS` — something genuinely over-spending — stops it.
      if (!(await this.budget.waitForAllowance(RaiderIoConsumer.Mplus, 1, this.budgetWaitMs))) {
        result.stoppedEarly = 'Raider.io budget spent';
        this.logger.warn(
          `Raider.io budget for the current minute is spent; stopping ${region} ` +
            `at ${board} page ${first}`,
        );
        return;
      }

      if (!(await this.yieldToLiveIngestion(`in ${region} at ${board} page ${first}`))) {
        result.stoppedEarly = 'live PvP ingestion started';
        return;
      }

      const pages = Array.from(
        { length: Math.min(this.pageBatch, lastPage - first + 1) },
        (_unused, offset) => first + offset,
      );

      const fetched = await mapWithConcurrency(pages, this.concurrency, async (page) => {
        try {
          return await this.api.getRunsPage(season, region, page, board);
        } catch (error) {
          // A 400 means the page is past the end of what the endpoint will
          // serve. It is the documented end of the data, not a failure, so it
          // ends the board rather than counting against it.
          if (error instanceof RaiderIoApiError && error.isBadRequest) return null;

          result.pagesFailed += 1;
          this.logger.warn(
            `Mythic+ ${board} page ${page} for ${region} failed: ${describeError(error)}`,
          );

          return undefined;
        }
      });

      const runs: MplusRunDocument[] = [];
      const affixes = new Map<number, MplusAffixDocument>();

      for (const page of fetched) {
        if (page === null) {
          exhausted = true;
          continue;
        }
        if (page === undefined) continue;

        result.pagesFetched += 1;
        // An empty page is the other way the data ends: the endpoint answers
        // 200 with `rankings: []` rather than 400 for a board with fewer runs
        // than the page cap.
        if (page.rankings.length === 0) exhausted = true;

        for (const ranking of page.rankings) {
          runs.push(toRunDocument(ranking, region, fetchedAt));
          accumulator.add(ranking, fetchedAt);

          for (const modifier of ranking.run.weekly_modifiers) {
            if (!affixes.has(modifier.id)) {
              affixes.set(modifier.id, toAffixDocument(modifier, fetchedAt));
            }
          }
        }
      }

      // Affixes before the runs that reference them, so a reader following an
      // id from a run always finds it.
      await this.repository.upsertAffixes([...affixes.values()]);
      await this.repository.upsertRuns(runs);
      result.runs += runs.length;
    }
  }

  /**
   * Brings `isFullyCovered` in line for the characters this pass did not write:
   * those it kept from earlier passes, and any written before the flag was.
   * Never fails the pass — the flag is re-derived on the next one.
   */
  private async refreshCoverage(seasons: readonly ResolvedMplusSeason[]): Promise<void> {
    const dungeonsBySeason = new Map(seasons.map((season) => [season.slug, season.dungeons]));

    for (const [season, dungeons] of dungeonsBySeason) {
      try {
        const corrected = await this.repository.refreshCoverage(season, dungeons);

        if (corrected > 0) {
          this.logger.log(`Re-derived isFullyCovered for ${corrected} ${season} character(s)`);
        }
      } catch (error) {
        this.logger.error(
          `Could not refresh Mythic+ coverage for ${season}: ${describeError(error)}`,
          errorStack(error),
        );
      }
    }
  }

  /**
   * The figures recorded beside the runs of the seasons this pass read: spec
   * representation, cutoffs and rewards. Each step fails on its own and never
   * fails the pass — the runs just ingested are correct either way, and the
   * next pass records again. Independent of each other (representation writes
   * its own collection; cutoffs and rewards set different fields of a season),
   * so they run side by side; none throws, so none outlives the pass.
   *
   * The catalogue is read once here, after the runs, and shared by all three:
   * each skips a season the archive holds everywhere, and a marker the archive
   * set while this pass ran must be seen, so the read taken when the pass began
   * is not reused.
   */
  private async recordFigures(current: Map<RaiderIoRegion, string>): Promise<void> {
    if (current.size === 0) return;

    let catalogue: MplusSeasonDocument[];
    try {
      catalogue = await this.seasons.allSeasons();
    } catch (error) {
      this.logger.error(
        `Could not read the Mythic+ catalogue for this pass's figures: ${describeError(error)}`,
        errorStack(error),
      );
      return;
    }

    await Promise.all([
      // After a pass that stopped early too: the figures describe what is
      // stored, and a partial pass leaves the stored board as it was plus what
      // was read.
      this.logFailure('record Mythic+ spec representation', () =>
        this.representation.recordLive([...current.values()], catalogue),
      ),
      // Title and percentile cutoffs: one request a region, of a ladder-wide
      // computation this service cannot make from the top of a board (§5.10).
      this.logFailure('read Mythic+ cutoffs', () => this.cutoffs.recordLive(current, catalogue)),
      // The season's titles and mounts, from Blizzard; re-read every pass, as
      // Blizzard adds a season's achievements over its first weeks.
      this.logFailure('read Mythic+ season rewards', () =>
        this.rewards.recordLive(current, catalogue),
      ),
    ]);
  }

  /** Runs one figures step, logging its failure instead of throwing it. */
  private async logFailure(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(`Could not ${what}: ${describeError(error)}`, errorStack(error));
    }
  }

  /** The verdict readiness reports, computed from the pass that just ran. */
  private outlookOf(summary: MplusSweepResult): MplusOutlook {
    const pagesPlanned = summary.regions.reduce((sum, result) => sum + result.pagesPlanned, 0);
    const capacityPerMinute = this.budget.usable;
    // Whether a full pass fits inside its own interval at the permitted rate.
    // If it does not, the cadence is a fiction: each pass would still be
    // running when the next was due.
    const minutesNeeded = capacityPerMinute > 0 ? pagesPlanned / capacityPerMinute : Infinity;

    return {
      computedAt: new Date().toISOString(),
      regions: summary.regions.length,
      regionsComplete: summary.regions.filter((result) => !result.stoppedEarly).length,
      pagesPlanned,
      pagesFetched: summary.regions.reduce((sum, result) => sum + result.pagesFetched, 0),
      pagesFailed: summary.regions.reduce((sum, result) => sum + result.pagesFailed, 0),
      runs: summary.runs,
      characters: summary.characters,
      durationMs: summary.durationMs,
      pausedMs: summary.pausedMs,
      requests: summary.requests,
      capacityPerMinute,
      feasible: minutesNeeded * 60_000 <= this.intervalMs,
      stoppedEarly: summary.stoppedEarly,
    };
  }
}
