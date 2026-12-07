import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ZodType } from 'zod';

import { fillPath } from '../common/utils/path-template.js';
import { TtlCache } from '../common/utils/ttl-cache.js';
import type { Env } from '../config/env.schema.js';
import type { Region } from './blizzard.constants.js';
import { BlizzardApiError } from './http/blizzard-api.error.js';
import { BlizzardHttpService } from './http/blizzard-http.service.js';
import {
  achievementCategorySchema,
  achievementIndexSchema,
  achievementSchema,
  creatureDisplayMediaSchema,
  mountIndexSchema,
  mountSchema,
  type Achievement,
  type AchievementCategory,
  type AchievementRef,
  type Mount,
} from './schemas/achievement.schema.js';

/**
 * Achievements and mounts from Blizzard's static game data: what a season's
 * achievements award, and which mount a reward item is.
 *
 * All static namespace. A 404 answers null — an id Blizzard does not know is
 * an answer, not a failure. The two indexes (every achievement, every mount)
 * and each category are reused for `BLIZZARD_REFERENCE_CACHE_TTL_MS`: they
 * change with a patch, not within a day.
 */
@Injectable()
export class AchievementApi {
  private readonly paths: {
    achievementIndex: string;
    achievement: string;
    achievementCategory: string;
    mountIndex: string;
    mount: string;
    creatureDisplayMedia: string;
  };
  private readonly indexes: TtlCache<string, AchievementRef[]>;
  private readonly categories: TtlCache<number, AchievementCategory | null>;

  constructor(
    private readonly http: BlizzardHttpService,
    config: ConfigService<Env, true>,
  ) {
    this.paths = {
      achievementIndex: config.get('BLIZZARD_PATH_ACHIEVEMENT_INDEX', { infer: true }),
      achievement: config.get('BLIZZARD_PATH_ACHIEVEMENT', { infer: true }),
      achievementCategory: config.get('BLIZZARD_PATH_ACHIEVEMENT_CATEGORY', { infer: true }),
      mountIndex: config.get('BLIZZARD_PATH_MOUNT_INDEX', { infer: true }),
      mount: config.get('BLIZZARD_PATH_MOUNT', { infer: true }),
      creatureDisplayMedia: config.get('BLIZZARD_PATH_CREATURE_DISPLAY_MEDIA', { infer: true }),
    };
    const ttlMs = config.get('BLIZZARD_REFERENCE_CACHE_TTL_MS', { infer: true });
    this.indexes = new TtlCache(ttlMs);
    this.categories = new TtlCache(ttlMs);
  }

  getAchievement(region: Region, achievementId: number): Promise<Achievement | null> {
    return this.read(
      region,
      fillPath(this.paths.achievement, { achievementId }),
      achievementSchema,
    );
  }

  async getAchievementCategory(
    region: Region,
    categoryId: number,
  ): Promise<AchievementCategory | null> {
    const cached = this.categories.get(categoryId);
    if (cached !== undefined) return cached;

    const category = await this.read(
      region,
      fillPath(this.paths.achievementCategory, { categoryId }),
      achievementCategorySchema,
    );
    this.categories.set(categoryId, category);

    return category;
  }

  /** Every achievement Blizzard lists, by id and name. */
  getAchievementIndex(region: Region): Promise<AchievementRef[]> {
    return this.index(region, 'achievements', async () => {
      const index = await this.read(
        region,
        fillPath(this.paths.achievementIndex),
        achievementIndexSchema,
      );
      return index?.achievements ?? [];
    });
  }

  /** One mount, with the models it is shown with. */
  getMount(region: Region, mountId: number): Promise<Mount | null> {
    return this.read(region, fillPath(this.paths.mount, { mountId }), mountSchema);
  }

  /**
   * The rendered image of a model: the `zoom` asset, else the first. Null when
   * Blizzard has none.
   */
  async getCreatureDisplayImage(region: Region, creatureDisplayId: number): Promise<string | null> {
    const media = await this.read(
      region,
      fillPath(this.paths.creatureDisplayMedia, { creatureDisplayId }),
      creatureDisplayMediaSchema,
    );
    const assets = media?.assets ?? [];

    return (assets.find((asset) => asset.key === 'zoom') ?? assets[0])?.value ?? null;
  }

  /** Every mount Blizzard lists, by id and name. */
  getMountIndex(region: Region): Promise<AchievementRef[]> {
    return this.index(region, 'mounts', async () => {
      const index = await this.read(region, fillPath(this.paths.mountIndex), mountIndexSchema);
      return index?.mounts ?? [];
    });
  }

  private async index(
    region: Region,
    name: string,
    load: () => Promise<AchievementRef[]>,
  ): Promise<AchievementRef[]> {
    const key = `${region}:${name}`;
    const cached = this.indexes.get(key);
    if (cached) return cached;

    const entries = await load();
    this.indexes.set(key, entries);

    return entries;
  }

  private async read<T>(region: Region, path: string, schema: ZodType<T>): Promise<T | null> {
    try {
      return schema.parse(await this.http.get(region, path, { namespace: 'static' }));
    } catch (error) {
      if (error instanceof BlizzardApiError && error.isNotFound) return null;
      throw error;
    }
  }
}
