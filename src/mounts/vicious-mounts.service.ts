import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AchievementApi } from '../blizzard/achievement.api.js';
import type { Region } from '../blizzard/blizzard.constants.js';
import type { Env } from '../config/env.schema.js';
import type { MountDocument, MountFaction } from './mount.entity.js';
import { MountsRepository } from './mounts.repository.js';
import { STATIC_VICIOUS_MOUNTS } from './static-vicious-mounts.js';
import { assignViciousMounts, isViciousMount } from './vicious-mounts.js';

/** What a run placed: mount ids by season, and how many are no season's. */
export interface ViciousMountsResult {
  placed: { id: number; name: string; seasonId: number | null }[];
  /** New Vicious mounts left for a later run (more than the next season takes). */
  waiting: number;
}

/**
 * Keeps `mounts` in step with Blizzard's Vicious mounts.
 *
 * At every start (with `SEASON_REWARDS_ENABLED`) the shipped seasons are
 * written, so the collection always knows every pair up to the last finished
 * season the file covers. After each sweep (from `SeasonRewardsScheduler`),
 * Blizzard's mount index is compared with the collection: a Vicious mount it
 * does not hold is read (its side, model and image) and given a season by
 * `assignViciousMounts`. The index is cached for
 * `BLIZZARD_REFERENCE_CACHE_TTL_MS`, so this is one request every 12 hours,
 * plus two for each new mount. Static data, so the first region serves all.
 */
@Injectable()
export class ViciousMountsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ViciousMountsService.name);
  private readonly enabled: boolean;
  private readonly region: Region;

  constructor(
    config: ConfigService<Env, true>,
    private readonly achievements: AchievementApi,
    private readonly repository: MountsRepository,
  ) {
    this.enabled = config.get('SEASON_REWARDS_ENABLED', { infer: true });
    this.region = config.get('BLIZZARD_REGIONS', { infer: true })[0];
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.enabled) return;

    const changed = await this.repository.recordStatic(STATIC_VICIOUS_MOUNTS);
    if (changed > 0) {
      this.logger.log(`Vicious mounts shipped with the service: ${changed} written`);
    }
  }

  /**
   * Places the Vicious mounts Blizzard lists and the collection does not hold,
   * given the current PvP season. Failures propagate; nothing is stored then,
   * and the next run tries again.
   */
  async refresh(currentSeasonId: number): Promise<ViciousMountsResult> {
    const stored = await this.repository.vicious();
    const known = new Set(stored.map((mount) => mount.id));
    const index = await this.achievements.getMountIndex(this.region);
    const fresh = index.filter((mount) => isViciousMount(mount.name) && !known.has(mount.id));
    if (fresh.length === 0) return { placed: [], waiting: 0 };

    const described = [];
    for (const mount of fresh) described.push(await this.describe(mount.id, mount.name));

    const seasons = assignViciousMounts(stored, described, currentSeasonId);
    const now = new Date();
    const placed = described.filter((mount) => seasons.has(mount.id));
    await this.repository.recordLive(
      placed.map((mount) => ({ ...mount, seasonId: seasons.get(mount.id)!, addedAt: now })),
    );

    const result = {
      placed: placed.map(({ id, name }) => ({ id, name, seasonId: seasons.get(id)! })),
      waiting: described.length - placed.length,
    };
    for (const mount of result.placed) {
      this.logger.log(
        mount.seasonId === null
          ? `New Vicious mount ${mount.id} "${mount.name}" is no season's pair (no faction)`
          : `New Vicious mount ${mount.id} "${mount.name}" placed in season ${mount.seasonId}`,
      );
    }
    if (result.waiting > 0) {
      this.logger.log(`${result.waiting} new Vicious mount(s) left for a later season`);
    }

    return result;
  }

  /** A mount's side, model and image: two requests. */
  private async describe(
    id: number,
    name: string,
  ): Promise<Pick<MountDocument, 'id' | 'name' | 'faction' | 'creatureDisplayId' | 'image'>> {
    const mount = await this.achievements.getMount(this.region, id);
    const creatureDisplayId = mount?.creature_displays[0]?.id ?? null;
    const image =
      creatureDisplayId === null
        ? null
        : await this.achievements.getCreatureDisplayImage(this.region, creatureDisplayId);

    return { id, name, faction: factionOf(mount?.faction?.type), creatureDisplayId, image };
  }
}

function factionOf(type: string | undefined): MountFaction | null {
  return type === 'ALLIANCE' || type === 'HORDE' ? type : null;
}
