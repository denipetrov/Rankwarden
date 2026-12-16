import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { Region } from '../blizzard/blizzard.constants.js';
import { BlizzardApiError } from '../blizzard/http/blizzard-api.error.js';
import { PvpApi } from '../blizzard/pvp.api.js';
import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { isArchivedEverywhere } from '../mplus-archive/mplus-archive.mapper.js';
import type { RaiderIoRegion } from '../raiderio/raiderio.constants.js';
import { SeasonAchievementsService } from '../rewards/season-achievements.service.js';
import type { MplusSeasonRewards } from './entities/mplus-rewards.entity.js';
import type { MplusSeasonDocument } from './entities/mplus-season.entity.js';
import { MplusCatalogueRepository } from './mplus-catalogue.repository.js';

/** Final reads before a finished season's rewards are given up on, as for its cutoffs. */
const MAX_ATTEMPTS = 3;

/**
 * Reads the titles and mounts of Mythic+ seasons from Blizzard onto the season
 * catalogue (`mplus_seasons.rewards`).
 *
 * Blizzard's Mythic+ season record has an id and dates and nothing else, so
 * the season is matched by its start to the PvP season that opened with it —
 * the two start together, within `MPLUS_REWARDS_PVP_START_TOLERANCE_MS`. That
 * PvP season's title achievements carry the label ("Midnight Season 2") the
 * season's Keystone achievements carry as well (`SeasonAchievementsService`).
 *
 * The same split as the cutoffs: the live pass re-reads the current season
 * every pass, as Blizzard adds a season's achievements over its first weeks;
 * the archive reads a finished season once and settles it.
 */
@Injectable()
export class MplusRewardsService {
  private readonly logger = new RunLogger(MplusRewardsService.name);
  private readonly blizzardRegions: Region[];
  private readonly mplusRegions: RaiderIoRegion[];
  private readonly toleranceMs: number;
  /** PvP seasons Blizzard refuses to describe (403/404), not asked again in this process. */
  private readonly refused = new Set<string>();

  constructor(
    config: ConfigService<Env, true>,
    private readonly pvpApi: PvpApi,
    private readonly achievements: SeasonAchievementsService,
    private readonly repository: MplusCatalogueRepository,
  ) {
    this.blizzardRegions = config.get('BLIZZARD_REGIONS', { infer: true });
    this.mplusRegions = config.get('RAIDERIO_REGIONS', { infer: true });
    this.toleranceMs = config.get('MPLUS_REWARDS_PVP_START_TOLERANCE_MS', { infer: true });
  }

  /**
   * Re-reads the rewards of the seasons current in any region. Never settles
   * one. `catalogue` is the caller's read of the season catalogue.
   */
  async recordLive(
    current: ReadonlyMap<RaiderIoRegion, string>,
    catalogue: readonly MplusSeasonDocument[],
  ): Promise<number> {
    const bySlug = new Map(catalogue.map((season) => [season.slug, season]));
    let read = 0;

    for (const slug of new Set(current.values())) {
      const season = bySlug.get(slug);
      if (!season || isArchivedEverywhere(season, this.mplusRegions)) continue;
      if (this.isSettled(season.rewards)) continue;

      if (await this.record(season, false)) read += 1;
    }

    return read;
  }

  /** Reads a finished season's rewards once, as it is archived. */
  async recordSeason(season: MplusSeasonDocument): Promise<boolean> {
    if (this.isSettled(season.rewards)) return false;
    return this.record(season, true);
  }

  /** Reads what the finished seasons given still owe. Returns the seasons it touched. */
  async backfill(seasons: readonly MplusSeasonDocument[]): Promise<string[]> {
    const touched: string[] = [];

    for (const season of seasons) {
      if (this.isSettled(season.rewards)) continue;

      await this.record(season, true);
      touched.push(season.slug);
    }

    return touched;
  }

  private isSettled(rewards: MplusSeasonRewards | undefined): boolean {
    return rewards?.finalised === true && rewards.status !== 'failed';
  }

  /** One season. Returns whether it was read; a failure is recorded, never thrown. */
  private async record(season: MplusSeasonDocument, final: boolean): Promise<boolean> {
    const fetchedAt = new Date();
    const stored = season.rewards;

    try {
      const match = await this.pvpSeasonFor(season);
      const label = match ? await this.labelOf(match.region, match.seasonId) : null;
      const achievements =
        match && label ? await this.achievements.forMplusSeason(match.region, label) : [];

      await this.repository.recordRewards(season.slug, {
        status: label ? 'ok' : 'missing',
        pvpSeasonId: match?.seasonId ?? null,
        label,
        achievements,
        fetchedAt,
        finalised: final,
      });
      if (label) {
        this.logger.log(
          `Mythic+ ${season.slug} (${label}, PvP season ${match?.seasonId}): ` +
            `${achievements.length} achievement reward(s)`,
        );
      }

      return label !== null;
    } catch (error) {
      const reason = describeError(error);
      const attempts = (stored?.finalised === final ? (stored?.attempts ?? 0) : 0) + 1;
      const status = final && attempts >= MAX_ATTEMPTS ? 'unavailable' : 'failed';

      await this.repository.recordRewards(season.slug, {
        status,
        pvpSeasonId: stored?.pvpSeasonId ?? null,
        label: stored?.label ?? null,
        achievements: stored?.achievements ?? [],
        fetchedAt,
        finalised: final,
        attempts,
        lastError: reason,
      });
      this.logger.warn(
        `Could not read the rewards of Mythic+ ${season.slug} (attempt ${attempts}` +
          `${status === 'unavailable' ? ', giving up' : ''}): ${reason}`,
      );

      return false;
    }
  }

  /**
   * The PvP season whose start is nearest the Mythic+ season's, in the first
   * Blizzard region the season has a start for, if within the tolerance. Only
   * the seasons from the newest down to the first that starts before the
   * tolerance window are read.
   */
  private async pvpSeasonFor(
    season: MplusSeasonDocument,
  ): Promise<{ region: Region; seasonId: number } | null> {
    const region = this.blizzardRegions.find((candidate) => season.starts?.[candidate]);
    if (!region) return null;
    const start = new Date(season.starts[region]).getTime();

    const index = await this.pvpApi.getSeasonIndex(region);
    let best: { seasonId: number; distance: number } | null = null;
    // Newest first. Blizzard numbers its PvP seasons in the order they start,
    // so once one starts before the window every season older than it does
    // too, and the walk stops there: a current season costs a request or two,
    // not one per season Blizzard has ever run.
    const newestFirst = index.seasons.map(({ id }) => id).sort((a, b) => b - a);

    for (const id of newestFirst) {
      const key = `${region}:${id}`;
      if (this.refused.has(key)) continue;

      let startsAt: Date;
      try {
        ({ startsAt } = await this.pvpApi.getSeason(region, id));
      } catch (error) {
        if (error instanceof BlizzardApiError && [403, 404].includes(error.statusCode)) {
          this.refused.add(key);
          continue;
        }
        throw error;
      }

      if (startsAt.getTime() < start - this.toleranceMs) break;

      const distance = Math.abs(startsAt.getTime() - start);
      if (distance <= this.toleranceMs && (!best || distance < best.distance)) {
        best = { seasonId: id, distance };
      }
    }

    return best ? { region, seasonId: best.seasonId } : null;
  }

  /** The PvP season's label; null when Blizzard refuses its rewards. */
  private async labelOf(region: Region, seasonId: number): Promise<string | null> {
    try {
      return await this.achievements.pvpSeasonLabel(region, seasonId);
    } catch (error) {
      if (error instanceof BlizzardApiError && [403, 404].includes(error.statusCode)) {
        return null;
      }
      throw error;
    }
  }
}
