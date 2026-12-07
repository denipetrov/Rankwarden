import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ZodType } from 'zod';

import { fillPath } from '../common/utils/path-template.js';
import type { Env } from '../config/env.schema.js';
import type { Region } from './blizzard.constants.js';
import { BlizzardApiError } from './http/blizzard-api.error.js';
import { BlizzardHttpService } from './http/blizzard-http.service.js';
import {
  achievementCategorySchema,
  achievementSchema,
  creatureDisplayMediaSchema,
  mountSchema,
  type GameDataAchievement,
  type GameDataAchievementCategory,
  type GameDataMount,
} from './schemas/game-data.schema.js';

/**
 * Static game data — mounts, their renders and achievements — for the season
 * reward catalogue. Every read is from the static namespace, and a 404 answers
 * null: an id Blizzard does not know is an answer, not a failure.
 *
 * Read in the first configured region (`BLIZZARD_REGIONS`): static data is the
 * same in every region, so there is no reason to spread it.
 */
@Injectable()
export class GameDataApi {
  private readonly region: Region;
  private readonly paths: {
    mount: string;
    creatureDisplayMedia: string;
    achievementCategory: string;
    achievement: string;
  };

  constructor(
    private readonly http: BlizzardHttpService,
    config: ConfigService<Env, true>,
  ) {
    this.region = config.get('BLIZZARD_REGIONS', { infer: true })[0];
    this.paths = {
      mount: config.get('BLIZZARD_PATH_MOUNT', { infer: true }),
      creatureDisplayMedia: config.get('BLIZZARD_PATH_CREATURE_DISPLAY_MEDIA', { infer: true }),
      achievementCategory: config.get('BLIZZARD_PATH_ACHIEVEMENT_CATEGORY', { infer: true }),
      achievement: config.get('BLIZZARD_PATH_ACHIEVEMENT', { infer: true }),
    };
  }

  getMount(mountId: number): Promise<GameDataMount | null> {
    return this.read(fillPath(this.paths.mount, { mountId }), mountSchema);
  }

  async getCreatureDisplayImage(displayId: number): Promise<string | null> {
    const media = await this.read(
      fillPath(this.paths.creatureDisplayMedia, { displayId }),
      creatureDisplayMediaSchema,
    );

    return media?.assets[0]?.value ?? null;
  }

  getAchievementCategory(categoryId: number): Promise<GameDataAchievementCategory | null> {
    return this.read(
      fillPath(this.paths.achievementCategory, { categoryId }),
      achievementCategorySchema,
    );
  }

  getAchievement(achievementId: number): Promise<GameDataAchievement | null> {
    return this.read(fillPath(this.paths.achievement, { achievementId }), achievementSchema);
  }

  private async read<T>(path: string, schema: ZodType<T>): Promise<T | null> {
    try {
      return schema.parse(await this.http.get(this.region, path, { namespace: 'static' }));
    } catch (error) {
      if (error instanceof BlizzardApiError && error.isNotFound) return null;
      throw error;
    }
  }
}
