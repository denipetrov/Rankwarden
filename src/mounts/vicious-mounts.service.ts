import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AchievementApi } from '../blizzard/achievement.api.js';
import type { Region } from '../blizzard/blizzard.constants.js';
import { ItemApi } from '../blizzard/item.api.js';
import type { Env } from '../config/env.schema.js';
import type { MountDocument, MountFaction } from './mount.entity.js';
import { MountsRepository } from './mounts.repository.js';
import { STATIC_VICIOUS_MOUNTS } from './static-vicious-mounts.js';
import {
  assignViciousMounts,
  isMountItemName,
  isViciousMount,
  pickMountItem,
  type MountItem,
} from './vicious-mounts.js';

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
 * does not hold is read (its side, model, image and the item that teaches it)
 * and given a season by `assignViciousMounts`. The index is cached for
 * `BLIZZARD_REFERENCE_CACHE_TTL_MS`, so this is one request every 12 hours,
 * plus three for each new mount (two more to read a same-named pair's items).
 * Static data, so the first region serves all.
 */
@Injectable()
export class ViciousMountsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ViciousMountsService.name);
  private readonly enabled: boolean;
  private readonly region: Region;

  constructor(
    config: ConfigService<Env, true>,
    private readonly achievements: AchievementApi,
    private readonly items: ItemApi,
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
    const taken = await this.repository.itemIds();
    for (const mount of await this.repository.withoutItemId()) {
      await this.repository.setItem(mount.id, await this.itemOf(mount.name, mount.faction, taken));
    }

    const stored = await this.repository.vicious();
    const known = new Set(stored.map((mount) => mount.id));
    const index = await this.achievements.getMountIndex(this.region);
    const fresh = index.filter((mount) => isViciousMount(mount.name) && !known.has(mount.id));
    if (fresh.length === 0) return { placed: [], waiting: 0 };

    const described = [];
    for (const mount of fresh) described.push(await this.describe(mount.id, mount.name, taken));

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

  /** A mount's side, model, image and item: three requests, more for a pair's items. */
  private async describe(
    id: number,
    name: string,
    taken: Set<number>,
  ): Promise<
    Pick<
      MountDocument,
      'id' | 'name' | 'itemId' | 'itemCandidateIds' | 'faction' | 'creatureDisplayId' | 'image'
    >
  > {
    const mount = await this.achievements.getMount(this.region, id);
    const faction = factionOf(mount?.faction?.type);
    const creatureDisplayId = mount?.creature_displays[0]?.id ?? null;
    const image =
      creatureDisplayId === null
        ? null
        : await this.achievements.getCreatureDisplayImage(this.region, creatureDisplayId);
    const item = await this.itemOf(name, faction, taken);

    return { id, name, ...item, faction, creatureDisplayId, image };
  }

  /**
   * The item that teaches a mount: `pickMountItem`'s among the items of the
   * mount's name. An item found is added to `taken`, so the other side's mount
   * of the same name is not given it too. When several are named for it, each
   * is read for the side it requires. When Blizzard serves nothing that tells
   * them apart, no item and the candidates, logged.
   */
  private async itemOf(
    name: string,
    faction: MountFaction | null,
    taken: Set<number>,
  ): Promise<MountItem> {
    const hits = (await this.items.searchByName(this.region, name)).filter(
      (hit) => isMountItemName(name, hit.name) && !taken.has(hit.id),
    );

    const candidates = [];
    for (const hit of hits) {
      const item = hits.length > 1 ? await this.items.getItem(this.region, hit.id) : null;
      candidates.push({
        id: hit.id,
        faction: item?.preview_item?.requirements?.faction?.value.type ?? null,
      });
    }

    const item = pickMountItem(faction, candidates);
    if (item.itemId !== null) taken.add(item.itemId);
    else if (item.itemCandidateIds.length > 0) {
      this.logger.warn(
        `Vicious mount "${name}" (${faction ?? 'no faction'}): its item is one of ${item.itemCandidateIds.join(', ')}; Blizzard serves nothing that tells them apart`,
      );
    }

    return item;
  }
}

function factionOf(type: string | undefined): MountFaction | null {
  return type === 'ALLIANCE' || type === 'HORDE' ? type : null;
}
