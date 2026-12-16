import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AchievementApi } from '../blizzard/achievement.api.js';
import type { Region } from '../blizzard/blizzard.constants.js';
import { PvpApi } from '../blizzard/pvp.api.js';
import type { AchievementRef } from '../blizzard/schemas/achievement.schema.js';
import { TtlCache } from '../common/utils/ttl-cache.js';
import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import type { SeasonAchievement, SeasonMount } from './season-achievement.entity.js';
import {
  distinctRewards,
  mplusSeasonCandidates,
  pvpSeasonAchievements,
  seasonLabelOf,
  toSeasonAchievement,
} from './season-achievements.js';

/**
 * Reading a season's achievements failed for a reason other than Blizzard not
 * knowing them. Its own type, so a caller deciding whether a season's *rewards*
 * were refused (a 403 or 404 on the reward index) cannot mistake this for that.
 */
export class AchievementLookupError extends Error {
  constructor(cause: unknown) {
    super(`could not read the season's achievements: ${describeError(cause)}`);
    this.name = 'AchievementLookupError';
  }
}

export type MountLook = Pick<SeasonMount, 'creatureDisplayId' | 'image'>;

/** A PvP season's label and the achievements that award something. */
export interface PvpSeasonAchievements {
  /** "Midnight Season 2", from the season's own title achievements; null when they carry none. */
  label: string | null;
  achievements: SeasonAchievement[];
}

/**
 * The titles and mounts a season awards, from Blizzard's achievements alone.
 *
 * A PvP season: its reward index names its title achievements; their category
 * holds the rest of the season's achievements (the Gladiator mount's among
 * them), picked out by the season label the titles carry. A Mythic+ season: the
 * same label (the caller finds it through the PvP season that opened with it)
 * picks its Keystone achievements out of Blizzard's achievement index.
 *
 * Each achievement is read for its reward; a reward item is a mount when
 * Blizzard's mount index lists it by that name. Results are kept per season for
 * `BLIZZARD_REFERENCE_CACHE_TTL_MS`, so the hourly current-season refresh in
 * four regions reads them once. Static data, so the first configured region
 * serves for all.
 */
@Injectable()
export class SeasonAchievementsService {
  private readonly pvp: TtlCache<number, PvpSeasonAchievements>;
  /** PvP season labels read from the reward index alone; null is an answer too. */
  private readonly labels: TtlCache<number, string | null>;
  private readonly mplus: TtlCache<string, SeasonAchievement[]>;
  private readonly looks: TtlCache<number, MountLook>;

  constructor(
    config: ConfigService<Env, true>,
    private readonly achievements: AchievementApi,
    private readonly pvpApi: PvpApi,
  ) {
    const ttlMs = config.get('BLIZZARD_REFERENCE_CACHE_TTL_MS', { infer: true });
    this.pvp = new TtlCache(ttlMs);
    this.labels = new TtlCache(ttlMs);
    this.mplus = new TtlCache(ttlMs);
    this.looks = new TtlCache(ttlMs);
  }

  /**
   * A PvP season's achievements, given its title achievements as the reward
   * index lists them. Failures other than a 404 (which reads as "none") are
   * thrown as `AchievementLookupError`.
   */
  async forPvpSeason(
    region: Region,
    seasonId: number,
    titles: readonly AchievementRef[],
    beforeRequest: () => Promise<void> = async () => {},
  ): Promise<PvpSeasonAchievements> {
    const cached = this.pvp.get(seasonId);
    if (cached) return cached;

    try {
      const result = await this.readPvpSeason(region, titles, beforeRequest);
      this.pvp.set(seasonId, result);
      this.labels.set(seasonId, result.label);
      return result;
    } catch (error) {
      throw new AchievementLookupError(error);
    }
  }

  /**
   * A PvP season's label, for a caller that has not read its reward index —
   * the Mythic+ side. Null when Blizzard serves no rewards for the season.
   * Kept like the season's achievements, null included, so each Mythic+ season
   * matched to it does not read the index again.
   */
  async pvpSeasonLabel(
    region: Region,
    seasonId: number,
    beforeRequest: () => Promise<void> = async () => {},
  ): Promise<string | null> {
    const cached = this.labels.get(seasonId);
    if (cached !== undefined) return cached;

    await beforeRequest();
    const rewards = await this.pvpApi.getSeasonRewards(region, seasonId);
    const label = seasonLabelOf(rewards.map((reward) => reward.achievement.name));
    this.labels.set(seasonId, label);

    return label;
  }

  /**
   * A Mythic+ season's achievements, by the label of the PvP season it opened
   * with. Empty when Blizzard lists none for it yet.
   */
  async forMplusSeason(
    region: Region,
    label: string,
    beforeRequest: () => Promise<void> = async () => {},
  ): Promise<SeasonAchievement[]> {
    const cached = this.mplus.get(label);
    if (cached) return cached;

    try {
      await beforeRequest();
      const index = await this.achievements.getAchievementIndex(region);
      const { keystone, labelled } = mplusSeasonCandidates(index, label);
      if (keystone.length === 0) return [];

      // The keystone achievements' own category keeps out other achievements
      // ending in the label — the PvP season's, above all.
      await beforeRequest();
      const first = await this.achievements.getAchievement(region, keystone[0].id);
      const categoryId = first?.category?.id;
      const category = categoryId
        ? await this.categoryIds(region, categoryId, beforeRequest)
        : new Set<number>();
      const selected = [...keystone, ...labelled.filter((entry) => category.has(entry.id))];

      const result = await this.describe(region, selected, beforeRequest);
      this.mplus.set(label, result);
      return result;
    } catch (error) {
      throw new AchievementLookupError(error);
    }
  }

  private async readPvpSeason(
    region: Region,
    titles: readonly AchievementRef[],
    beforeRequest: () => Promise<void>,
  ): Promise<PvpSeasonAchievements> {
    const label = seasonLabelOf(titles.map((title) => title.name));
    if (!label || titles.length === 0) {
      return { label, achievements: await this.describe(region, titles, beforeRequest) };
    }

    await beforeRequest();
    const title = await this.achievements.getAchievement(region, titles[0].id);
    const categoryId = title?.category?.id;
    let inCategory: AchievementRef[] = [];
    if (categoryId) {
      await beforeRequest();
      inCategory =
        (await this.achievements.getAchievementCategory(region, categoryId))?.achievements ?? [];
    }

    const selected = pvpSeasonAchievements(inCategory, label, titles);
    return { label, achievements: await this.describe(region, selected, beforeRequest) };
  }

  private async categoryIds(
    region: Region,
    categoryId: number,
    beforeRequest: () => Promise<void>,
  ): Promise<Set<number>> {
    await beforeRequest();
    const category = await this.achievements.getAchievementCategory(region, categoryId);
    return new Set((category?.achievements ?? []).map((entry) => entry.id));
  }

  /** Reads each achievement and keeps those that award something. */
  private async describe(
    region: Region,
    refs: readonly AchievementRef[],
    beforeRequest: () => Promise<void>,
  ): Promise<SeasonAchievement[]> {
    if (refs.length === 0) return [];

    await beforeRequest();
    const mounts = new Map(
      (await this.achievements.getMountIndex(region)).map((mount) => [mount.name, mount.id]),
    );
    const described: SeasonAchievement[] = [];

    for (const ref of refs) {
      await beforeRequest();
      const achievement = await this.achievements.getAchievement(region, ref.id);
      const entry = achievement ? toSeasonAchievement(achievement, mounts) : null;
      if (!entry) continue;
      if (entry.mount) {
        entry.mount = {
          ...entry.mount,
          ...(await this.mountLook(region, entry.mount.id, beforeRequest)),
        };
      }
      described.push(entry);
    }

    return distinctRewards(described);
  }

  /** A mount's model and its rendered image: two requests, then cached. Shared with the raid rewards. */
  async mountLook(
    region: Region,
    mountId: number,
    beforeRequest: () => Promise<void> = async () => {},
  ): Promise<MountLook> {
    const cached = this.looks.get(mountId);
    if (cached) return cached;

    await beforeRequest();
    const mount = await this.achievements.getMount(region, mountId);
    const creatureDisplayId = mount?.creature_displays[0]?.id ?? null;
    let image: string | null = null;
    if (creatureDisplayId !== null) {
      await beforeRequest();
      image = await this.achievements.getCreatureDisplayImage(region, creatureDisplayId);
    }

    const look = { creatureDisplayId, image };
    this.looks.set(mountId, look);

    return look;
  }
}
