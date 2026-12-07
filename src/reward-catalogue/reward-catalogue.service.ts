import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { Region } from '../blizzard/blizzard.constants.js';
import { GameDataApi } from '../blizzard/game-data.api.js';
import { PvpApi } from '../blizzard/pvp.api.js';
import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { MplusSeasonService } from '../mplus-season/mplus-season.service.js';
import type { RaiderIoRegion } from '../raiderio/raiderio.constants.js';
import { SeasonService } from '../season/season.service.js';
import mplusCatalogueFile from './data/mplus-season-rewards.json' with { type: 'json' };
import pvpCatalogueFile from './data/pvp-season-rewards.json' with { type: 'json' };
import { buildGameTables, GAME_TABLES, type GameTables } from './game-tables.js';
import {
  buildMplusSeasons,
  buildPvpSeason,
  identifyPvpSeason,
  isCompletePvpSeason,
  mayHaveMplusRewards,
  MPLUS_EXPANSIONS,
  type RewardSources,
} from './reward-catalogue.builder.js';
import {
  RewardCatalogueRepository,
  type RuntimeBuildState,
} from './reward-catalogue.repository.js';
import {
  mplusCatalogueFileSchema,
  pvpCatalogueFileSchema,
  withoutNotes,
  type MplusCatalogueFile,
  type MplusCatalogueSeason,
  type PvpCatalogueFile,
} from './reward-catalogue.schema.js';
import { WagoApi } from './wago.api.js';

/** What one runtime pass found and built. */
export interface RewardCatalogueRefresh {
  /** PvP seasons the checked-in catalogue lacks whose runtime build is not final yet. */
  pvpMissing: number[];
  /** Of those, the ones built and stored. */
  pvpBuilt: number[];
  /** PvP seasons built but still missing something; built again next pass. */
  pvpIncomplete: number[];
  /** PvP seasons whose build became final on this pass. */
  pvpSettled: number[];
  mplusMissing: string[];
  mplusBuilt: string[];
  mplusSettled: string[];
  /** Set when the pass stopped on an upstream failure. */
  error: string | null;
  finishedAt: Date;
}

interface PvpTarget {
  id: number;
  name?: string;
  running: boolean;
  state: RuntimeBuildState | undefined;
}

interface MplusTarget {
  slug: string;
  running: boolean;
  state: RuntimeBuildState | undefined;
}

/**
 * The season reward catalogue. Every season is filled in by the running
 * service, with no release and no one running anything:
 *
 * - The checked-in files (`data/`) seed the history the APIs no longer serve
 *   (PvP seasons before 22) and are loaded at every start. A season in them is
 *   never touched by a runtime build.
 * - Any other season the service can see — the current PvP season in any
 *   region and every PvP season id below it, and every Mythic+ season
 *   Raider.io lists — is built from the game's data tables (wago.tools) and
 *   Blizzard's static data, and stored with `source: 'runtime'`.
 * - A runtime build is rebuilt every pass while its season runs and for
 *   `REWARD_CATALOGUE_SETTLE_MS` after it ends, since mounts and sets are
 *   often added to the game data late. Then it is settled: final, and never
 *   read upstream again. A season that opened and closed while the service was
 *   down is found and settled the same way.
 *
 * A pass with nothing unsettled reads nothing upstream.
 */
@Injectable()
export class RewardCatalogueService {
  private readonly logger = new RunLogger(RewardCatalogueService.name);
  private readonly pvpRegions: Region[];
  private readonly mplusRegions: RaiderIoRegion[];
  private readonly settleMs: number;
  private readonly pvpFile: PvpCatalogueFile;
  private readonly mplusFile: MplusCatalogueFile;
  private running = false;
  private lastRun: RewardCatalogueRefresh | null = null;

  constructor(
    config: ConfigService<Env, true>,
    private readonly repository: RewardCatalogueRepository,
    private readonly gameData: GameDataApi,
    private readonly pvpApi: PvpApi,
    private readonly wago: WagoApi,
    private readonly pvpSeasons: SeasonService,
    private readonly mplusSeasons: MplusSeasonService,
  ) {
    this.pvpRegions = config.get('BLIZZARD_REGIONS', { infer: true });
    this.mplusRegions = config.get('RAIDERIO_REGIONS', { infer: true });
    this.settleMs = config.get('REWARD_CATALOGUE_SETTLE_MS', { infer: true });
    // Parsed once, here: a file that does not match fails the start.
    this.pvpFile = pvpCatalogueFileSchema.parse(pvpCatalogueFile);
    this.mplusFile = mplusCatalogueFileSchema.parse(mplusCatalogueFile);
  }

  get lastStatus(): { running: boolean; lastRun: RewardCatalogueRefresh | null } {
    return { running: this.running, lastRun: this.lastRun };
  }

  /** Writes the checked-in seasons. Only a season whose content changed is written. */
  async loadCatalogue(now = new Date()): Promise<{ pvp: number; mplus: number }> {
    const pvp = await this.repository.loadPvp(this.pvpFile.seasons.map(withoutNotes), now);
    const mplus = await this.repository.loadMplus(this.mplusFile.seasons.map(withoutNotes), now);

    this.logger.log(
      `Reward catalogue: ${this.pvpFile.seasons.length} PvP and ` +
        `${this.mplusFile.seasons.length} Mythic+ season(s) checked in; ` +
        `${pvp + mplus} new or changed`,
    );

    return { pvp, mplus };
  }

  /**
   * Builds every season the catalogue lacks and has not settled. A pass
   * already running is not doubled: the caller gets its result.
   */
  async refresh(now = new Date()): Promise<RewardCatalogueRefresh> {
    if (this.running) return this.lastRun ?? this.emptyRefresh(now);
    this.running = true;

    try {
      this.lastRun = await this.build(now);
      return this.lastRun;
    } finally {
      this.running = false;
    }
  }

  private async build(now: Date): Promise<RewardCatalogueRefresh> {
    const result = this.emptyRefresh(now);

    try {
      const pvpTargets = await this.pvpTargets();
      const mplusTargets = await this.mplusTargets(now);
      result.pvpMissing = pvpTargets.map((season) => season.id);
      result.mplusMissing = mplusTargets.map((season) => season.slug);

      if (pvpTargets.length === 0 && mplusTargets.length === 0) {
        this.logger.debug('Reward catalogue: every season is covered');
        return { ...result, finishedAt: new Date() };
      }

      const tables = await this.readTables();
      const sources = this.sources();

      for (const season of pvpTargets) {
        const name = season.name ?? (await this.pvpSeasonName(season.id));
        const identity = identifyPvpSeason(season.id, name, tables);
        if (!identity) {
          this.logger.warn(
            `PvP season ${season.id} ("${name ?? 'no name'}") is not in the game data ` +
              'yet; trying again next pass',
          );
          continue;
        }

        const built = await buildPvpSeason(identity, tables, sources);
        const state = this.stateAfter(season.running, season.state, now);
        if (!(await this.repository.savePvpBuild(withoutNotes(built), state, new Date()))) continue;

        result.pvpBuilt.push(season.id);
        if (!isCompletePvpSeason(built)) result.pvpIncomplete.push(season.id);
        if (state.settledAt) result.pvpSettled.push(season.id);
        this.logger.log(
          `PvP season ${season.id} (${built.name}, ${built.prefix}) built: ` +
            `Gladiator mount ${built.gladiatorMount?.name ?? 'not found'}, ` +
            `${built.viciousMounts.length} Vicious mount(s), ${built.sets.length} set(s)` +
            (state.settledAt ? '; settled' : '') +
            (built.notes.length > 0 ? `; to review: ${built.notes.join(' ')}` : ''),
        );
      }

      if (mplusTargets.length > 0) {
        const wanted = new Set(mplusTargets.map((season) => season.slug));
        const built = new Map(
          (await buildMplusSeasons(sources, tables, wanted)).map((season) => [season.slug, season]),
        );

        for (const target of mplusTargets) {
          const season = built.get(target.slug);
          // Nothing found for a running season: Blizzard may add its
          // achievements later. A finished one is stored empty, so it settles.
          if (!season && target.running) continue;

          const state = this.stateAfter(target.running, target.state, now);
          const document = season ? withoutNotes(season) : emptyMplusSeason(target.slug);
          if (!(await this.repository.saveMplusBuild(document, state, new Date()))) continue;

          result.mplusBuilt.push(target.slug);
          if (state.settledAt) result.mplusSettled.push(target.slug);
          this.logger.log(
            `Mythic+ season ${target.slug} built: ${document.rewards.length} reward(s)` +
              (state.settledAt ? '; settled' : '') +
              (season && season.notes.length > 0 ? `; to review: ${season.notes.join(' ')}` : ''),
          );
        }
      }
    } catch (error) {
      result.error = describeError(error);
      this.logger.warn(`Reward catalogue pass stopped: ${result.error}; trying again next pass`);
    }

    return { ...result, finishedAt: new Date() };
  }

  /**
   * Where a build stands after this pass. Rebuilt while the season runs and
   * for the settle period after it is first seen over; final after that.
   */
  private stateAfter(
    running: boolean,
    previous: RuntimeBuildState | undefined,
    now: Date,
  ): RuntimeBuildState {
    if (running) return { endedSeenAt: null, settledAt: null };

    const endedSeenAt = previous?.endedSeenAt ?? now;
    const settled = now.getTime() - endedSeenAt.getTime() >= this.settleMs;

    return { endedSeenAt, settledAt: settled ? now : null };
  }

  /**
   * Every PvP season up to the newest one current in a configured region that
   * the checked-in catalogue lacks and whose build has not settled: the
   * running one, and any that opened and closed while the service was not
   * looking.
   */
  private async pvpTargets(): Promise<PvpTarget[]> {
    const observed = this.pvpRegions.flatMap((region) => {
      const season = this.pvpSeasons.getObserved(region);
      return season ? [{ region, season }] : [];
    });
    if (observed.length === 0) return [];

    const inFile = new Set(this.pvpFile.seasons.map((season) => season.seasonId));
    const states = await this.repository.pvpRuntimeStates();
    const newest = Math.max(...observed.map(({ season }) => season.id));
    const targets: PvpTarget[] = [];

    for (let id = 1; id <= newest; id++) {
      const state = states.get(id);
      if (inFile.has(id) || state?.settledAt) continue;

      const current = observed.filter(({ season }) => season.id === id);
      targets.push({
        id,
        name: current.find(({ season }) => season.name)?.season.name,
        running: current.some(({ region }) => !this.pvpSeasons.hasEnded(region, id)),
        state,
      });
    }

    return targets;
  }

  /** A season's name from Blizzard ("Player vs. Player (Midnight Season 3)"), for one no region is on. */
  private async pvpSeasonName(seasonId: number): Promise<string | undefined> {
    for (const region of this.pvpRegions) {
      const season = await this.pvpApi.getSeason(region, seasonId).catch(() => undefined);
      if (season?.name) return season.name;
    }
    return undefined;
  }

  /**
   * Every Mythic+ season Raider.io lists (and any current one it is still
   * catching up on) that can have rewards, is not checked in, and whose build
   * has not settled.
   */
  private async mplusTargets(now: Date): Promise<MplusTarget[]> {
    const inFile = new Set(this.mplusFile.seasons.map((season) => season.slug));
    const states = await this.repository.mplusRuntimeStates();
    const ends = new Map(
      (await this.repository.listedMplusSeasons()).map((season) => [season.slug, season.ends]),
    );
    for (const region of this.mplusRegions) {
      const season = this.mplusSeasons.getObserved(region);
      if (season && !season.ended && !ends.has(season.season)) ends.set(season.season, []);
    }

    return [...ends.entries()]
      .filter(
        ([slug]) => mayHaveMplusRewards(slug) && !inFile.has(slug) && !states.get(slug)?.settledAt,
      )
      .map(([slug, seasonEnds]) => ({
        slug,
        // No end date yet, or one still ahead in some region (a running
        // season carries a placeholder far in the future).
        running: seasonEnds.length === 0 || seasonEnds.some((end) => end > now),
        state: states.get(slug),
      }))
      .sort((a, b) => a.slug.localeCompare(b.slug));
  }

  private async readTables(): Promise<GameTables> {
    const raw = {} as Parameters<typeof buildGameTables>[0];
    for (const name of GAME_TABLES) raw[name] = await this.wago.table(name);

    return buildGameTables(raw);
  }

  private sources(): RewardSources {
    return {
      mount: (id) => this.gameData.getMount(id),
      creatureDisplayImage: (id) => this.gameData.getCreatureDisplayImage(id),
      achievementCategory: (id) => this.gameData.getAchievementCategory(id),
      achievement: (id) => this.gameData.getAchievement(id),
    };
  }

  private emptyRefresh(now: Date): RewardCatalogueRefresh {
    return {
      pvpMissing: [],
      pvpBuilt: [],
      pvpIncomplete: [],
      pvpSettled: [],
      mplusMissing: [],
      mplusBuilt: [],
      mplusSettled: [],
      error: null,
      finishedAt: now,
    };
  }
}

/** A finished Mythic+ season with no rewards found, named from its slug. */
function emptyMplusSeason(slug: string): MplusCatalogueSeason {
  const match = /^season-([a-z]+)-(\d+)$/.exec(slug);
  const code = match?.[1] ?? slug;
  const expansion = MPLUS_EXPANSIONS[code] ?? code.toUpperCase();
  const expansionSeason = Number(match?.[2] ?? 1);

  return {
    slug,
    expansion,
    expansionSeason,
    name: `${expansion} Season ${expansionSeason}`,
    rewards: [],
  };
}
