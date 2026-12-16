import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import { LEGACY_PVP_SEASONS } from '../rewards/legacy-pvp-seasons.js';
import { ArchiveRepository } from './archive.repository.js';

/**
 * Writes the titles and mounts of the PvP seasons Blizzard does not cover
 * (before 27) onto their `archive_seasons` documents at every start, marked
 * `achievementsSource: 'static'`. The data ships with the service and never
 * changes, so this costs no request; rewriting it each start is what puts a
 * correction to the shipped data into the database. Part of the archive, so it
 * is off with it (`ARCHIVE_ENABLED`): that switch writes nothing to the archive.
 */
@Injectable()
export class LegacyAchievementsSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger(LegacyAchievementsSeeder.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly archive: ArchiveRepository,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.get('ARCHIVE_ENABLED', { infer: true })) return;

    const regions = this.config.get('BLIZZARD_REGIONS', { infer: true });
    const changed = await this.archive.recordStaticAchievements(LEGACY_PVP_SEASONS, regions);

    if (changed > 0) {
      this.logger.log(
        `Static achievements of ${LEGACY_PVP_SEASONS.length} PvP seasons Blizzard does not ` +
          `cover: ${changed} season document(s) written`,
      );
    }
  }
}
